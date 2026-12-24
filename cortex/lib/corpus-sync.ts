import { ensureFts } from "@/db/client";
import { q } from "@/db/q";
import { indexItemForSearch, unindexSource } from "@/lib/search";

/**
 * ÉCRITURE DU CORPUS À IDENTIFIANTS STABLES (chantier tentatives-ids, 23/12/2026).
 *
 * Le corpus d'un cours (`sources` = les supports, `items` = leurs passages) est reconstruit depuis les
 * fichiers à chaque ingestion. Avant ce module, l'ingestion vidait les deux tables puis réinsérait tout :
 * chaque support changeait d'identifiant, et ce qui y pointe — les tentatives, sauts et corrigés révélés
 * de l'étudiant (exercise_attempts / exercise_skips / exercise_done_before, par identifiant de feuille), les passages liés à ses
 * points faibles (weaknesses.related_item_ids), les `#N` qu'un assistant a notés, les jobs en attente —
 * tombait dans le vide à chaque préparation ou ajout de document (PHYS-114, 23/12).
 *
 * `syncCorpus` écrit le corpus voulu en gardant les identifiants :
 * - un support déjà là (même chemin et même titre ; ou seul support restant de son chemin, quand un fichier
 *   remplacé change de titre) est mis à jour en place ; ses passages aussi (même chemin, ancre et titre ;
 *   ou seul passage restant de cette ancre). Un passage peut changer de support (chapitres redécoupés) ;
 * - seuls les supports et passages qui ont vraiment disparu sont supprimés ;
 * - un nouveau support ou passage reprend l'identifiant qu'avait la même clé naturelle avant d'être retiré
 *   (table `corpus_keys`) : un fichier retiré puis remis retrouve ses tentatives ; sinon, un identifiant neuf.
 * Rien d'autre n'est effacé : une tentative déjà orpheline reste telle quelle.
 *
 * ORDRE. Un identifiant stable ne dit plus l'ordre d'arrivée (un support ajouté après coup a le plus grand) :
 * `syncCorpus` écrit dans `seq` la position de chaque support et passage dans le corpus voulu (l'ordre de
 * l'ingestion, celui que donnaient les identifiants quand tout était réinséré). Toute lecture qui veut l'ordre
 * du cours trie avec `corpusOrderBy()` (lib/corpus-order) ; un tri par identifiant ne sert qu'à l'identité (appariement, balayage).
 *
 * À appeler dans UNE transaction (q.tx) avec tout ce que l'ingestion écrit : une erreur en route laisse le
 * corpus d'avant intact. `ensureCorpusTables()` d'abord, hors transaction (DDL).
 */

/** Un passage à écrire. `images` / `tags` : listes (sérialisées en JSON en base). */
export type CorpusItem = {
  type: string;
  lectureId: string | null;
  title: string | null;
  text: string;
  html?: string | null;
  images?: string[] | null;
  tags?: string[] | null;
  anchor: string | null;
};

/** Un support à écrire, avec ses passages (ceux de moins de 3 caractères ne sont pas écrits). */
export type CorpusSource = {
  type: string;
  title: string;
  path: string;
  year: number | null;
  recencyWeight: number;
  items: CorpusItem[];
};

/** Un passage s'écrit s'il a au moins 3 caractères (règle historique de l'ingestion). */
export const isIndexable = (it: { text: string | null | undefined }) => !!it.text && it.text.length >= 3;

/** Les tables que syncCorpus lit et écrit, à créer hors transaction. */
export async function ensureCorpusTables(): Promise<void> {
  await q.ensureTable("sources");
  await q.ensureTable("items");
  await q.ensureTable("corpus_keys");
  await q.ensureColumns("sources", ["seq"]);
  await q.ensureColumns("items", ["seq"]);
  ensureFts();
}

type Keys = { exact: string; loose: string };

/**
 * Apparie chaque élément nouveau à un ancien : même clé exacte d'abord (dans l'ordre, une occurrence pour
 * une occurrence), puis même clé large quand il ne reste qu'UN ancien et UN nouveau sous cette clé (un
 * fichier remplacé dont le titre a changé). Rend, pour chaque nouveau, l'indice de l'ancien ou -1.
 */
export function pairUp(olds: readonly Keys[], news: readonly Keys[]): number[] {
  const out = news.map(() => -1);
  const taken = new Set<number>();
  const exact = new Map<string, number[]>();
  olds.forEach((o, i) => exact.set(o.exact, [...(exact.get(o.exact) ?? []), i]));
  news.forEach((n, j) => {
    const i = exact.get(n.exact)?.shift();
    if (i !== undefined) { out[j] = i; taken.add(i); }
  });
  const group = <T extends Keys>(xs: readonly T[], skip: (k: number) => boolean) => {
    const m = new Map<string, number[]>();
    xs.forEach((x, k) => { if (!skip(k)) m.set(x.loose, [...(m.get(x.loose) ?? []), k]); });
    return m;
  };
  const oldLeft = group(olds, (i) => taken.has(i));
  for (const [loose, js] of group(news, (j) => out[j] >= 0)) {
    const is = oldLeft.get(loose);
    if (js.length === 1 && is?.length === 1) out[js[0]] = is[0];
  }
  return out;
}

const SEP = "\u001f"; // séparateur d'unités : Postgres refuse l'octet nul dans un texte
const sourceKeys = (s: { path: string; title: string }): Keys => ({ exact: `${s.path}${SEP}${s.title}`, loose: s.path });
const itemKeys = (path: string, it: { anchor: string | null; title: string | null }): Keys => ({
  exact: `${path}${SEP}${it.anchor ?? ""}${SEP}${it.title ?? ""}`,
  loose: `${path}${SEP}${it.anchor ?? ""}`,
});
/** Clé de mémoire : clé exacte + rang parmi les éléments de même clé (deux chapitres de même titre). */
function memoryKeys(kind: "s" | "i", keys: readonly Keys[]): string[] {
  const seen = new Map<string, number>();
  return keys.map((k) => {
    const n = seen.get(k.exact) ?? 0;
    seen.set(k.exact, n + 1);
    return `${kind}${SEP}${k.exact}${SEP}${n}`;
  });
}

const json = (xs: string[] | null | undefined) => (xs ? JSON.stringify(xs) : null);

async function deleteIds(table: "items" | "sources", ids: number[]): Promise<void> {
  for (let k = 0; k < ids.length; k += 500) {
    const chunk = ids.slice(k, k + 500);
    await q.run(`DELETE FROM ${table} WHERE id IN (${chunk.map(() => "?").join(",")})`, ...chunk);
  }
}

/**
 * Écrit `wanted` comme corpus du cours courant, identifiants gardés (voir l'en-tête). `scope` : "all" (le
 * corpus entier est remplacé : un support absent de `wanted` a disparu) ou les chemins remplacés (une annale
 * déposée seule) — les supports des autres chemins ne sont pas touchés. Rend le nombre de passages écrits.
 * Pas de DDL ici (elle se rejouerait dans la transaction) : `ensureCorpusTables()` avant, hors transaction.
 */
export async function syncCorpus(wanted: readonly CorpusSource[], scope: "all" | ReadonlySet<string> = "all"): Promise<number> {
  const inScope = (p: string) => scope === "all" || scope.has(p);
  const stray = wanted.find((s) => !inScope(s.path));
  if (stray) throw new Error(`syncCorpus : ${stray.path} hors du périmètre remplacé`);

  const allSources = (await q.all<{ id: number; title: string; path: string }>(`SELECT id, title, path FROM sources ORDER BY id`))
    .map((s) => ({ ...s, id: Number(s.id) }));
  const oldSources = allSources.filter((s) => inScope(s.path));
  const pathOf = new Map(oldSources.map((s) => [s.id, s.path]));
  const allItems = (await q.all<{ id: number; source_id: number | null; anchor: string | null; title: string | null }>(`SELECT id, source_id, anchor, title FROM items ORDER BY id`))
    .map((it) => ({ ...it, id: Number(it.id), source_id: it.source_id == null ? null : Number(it.source_id) }));
  const oldItems = allItems.filter((it) => it.source_id != null && pathOf.has(it.source_id));
  const memory = new Map((await q.all<{ natural_key: string; id: number }>(`SELECT natural_key, id FROM corpus_keys`)).map((r) => [r.natural_key, Number(r.id)]));
  const takenSourceIds = new Set(allSources.map((s) => s.id));
  const takenItemIds = new Set(allItems.map((it) => it.id));

  // Appariement des supports, puis des passages (par chemin : un passage peut changer de support).
  const sourcePairs = pairUp(oldSources.map(sourceKeys), wanted.map(sourceKeys));
  const sourceMemory = memoryKeys("s", wanted.map(sourceKeys));
  const newItems = wanted.flatMap((s, si) => s.items.filter(isIndexable).map((it) => ({ si, it, keys: itemKeys(s.path, it) })));
  const itemPairs = pairUp(oldItems.map((it) => itemKeys(pathOf.get(it.source_id!)!, it)), newItems.map((n) => n.keys));
  const itemMemory = memoryKeys("i", newItems.map((n) => n.keys));

  /** Identifiant d'un élément sans ancien apparié : celui de sa clé quand il était là avant, s'il est libre. */
  const remembered = (key: string, taken: Set<number>): number | null => {
    const id = memory.get(key);
    if (id === undefined || taken.has(id)) return null;
    taken.add(id);
    return id;
  };
  const remember: Array<[string, number]> = [];

  // Positions (voir l'en-tête). Corpus entier : 0, 1, 2… Périmètre partiel : après tout le reste, comme
  // l'ancienne réinsertion (un support mis à jour en place repasse donc en fin de cours, comme quand il était
  // supprimé puis réinséré) ; une base d'avant la colonne prend d'abord l'ordre de ses identifiants.
  let sourceSeq = 0;
  let itemSeq = 0;
  if (scope !== "all") {
    await q.run(`UPDATE sources SET seq = id WHERE seq IS NULL`);
    await q.run(`UPDATE items SET seq = id WHERE seq IS NULL`);
    sourceSeq = Number((await q.get<{ m: number | null }>(`SELECT max(seq) AS m FROM sources`))?.m ?? -1) + 1;
    itemSeq = Number((await q.get<{ m: number | null }>(`SELECT max(seq) AS m FROM items`))?.m ?? -1) + 1;
  }

  // Désindexation (SQLite : table FTS à part ; Postgres : l'ombre text_norm est réécrite avec la ligne).
  if (q.dialect === "sqlite") {
    if (scope === "all") await q.exec("DELETE FROM fts_items;");
    else for (const s of oldSources) await unindexSource(s.id);
  }

  // Supports : mis à jour en place, sinon insérés (identifiant d'avant s'il est connu et libre).
  const sourceIds: number[] = [];
  for (const [j, s] of wanted.entries()) {
    const old = sourcePairs[j] >= 0 ? oldSources[sourcePairs[j]] : null;
    let id: number;
    if (old) {
      id = old.id;
      await q.run(`UPDATE sources SET type = ?, title = ?, path = ?, year = ?, recency_weight = ?, seq = ? WHERE id = ?`, s.type, s.title, s.path, s.year, s.recencyWeight, sourceSeq + j, id);
    } else {
      const back = remembered(sourceMemory[j], takenSourceIds);
      const cols = [s.type, s.title, s.path, s.year, s.recencyWeight, sourceSeq + j] as const;
      id = back !== null
        ? (await q.run(`INSERT INTO sources (id, type, title, path, year, recency_weight, seq) VALUES (?,?,?,?,?,?,?)`, back, ...cols), back)
        : await q.insert(`INSERT INTO sources (type, title, path, year, recency_weight, seq) VALUES (?,?,?,?,?,?)`, ...cols);
    }
    sourceIds.push(id);
    if (memory.get(sourceMemory[j]) !== id) remember.push([sourceMemory[j], id]);
  }

  // Passages : même règle ; un passage apparié suit son nouveau support.
  for (const [k, { si, it }] of newItems.entries()) {
    const sid = sourceIds[si];
    const old = itemPairs[k] >= 0 ? oldItems[itemPairs[k]] : null;
    const cols = [it.type, it.lectureId, it.title, it.text, it.html ?? null, json(it.images), json(it.tags), it.anchor, itemSeq + k] as const;
    let id: number;
    if (old) {
      id = old.id;
      await q.run(`UPDATE items SET source_id = ?, type = ?, lecture_id = ?, title = ?, text = ?, html = ?, images = ?, tags = ?, anchor = ?, seq = ? WHERE id = ?`, sid, ...cols, id);
    } else {
      const back = remembered(itemMemory[k], takenItemIds);
      id = back !== null
        ? (await q.run(`INSERT INTO items (id, source_id, type, lecture_id, title, text, html, images, tags, anchor, seq) VALUES (?,?,?,?,?,?,?,?,?,?,?)`, back, sid, ...cols), back)
        : await q.insert(`INSERT INTO items (source_id, type, lecture_id, title, text, html, images, tags, anchor, seq) VALUES (?,?,?,?,?,?,?,?,?,?)`, sid, ...cols);
    }
    await indexItemForSearch(id, sid, it.title ?? "", it.text, it.lectureId ?? "");
    if (memory.get(itemMemory[k]) !== id) remember.push([itemMemory[k], id]);
  }

  // Ce qui a vraiment disparu : les passages d'abord (clé étrangère items → sources).
  const keptItems = new Set(itemPairs.filter((i) => i >= 0));
  await deleteIds("items", oldItems.filter((_, i) => !keptItems.has(i)).map((it) => it.id));
  const keptSources = new Set(sourcePairs.filter((i) => i >= 0));
  await deleteIds("sources", oldSources.filter((_, i) => !keptSources.has(i)).map((s) => s.id));

  for (const [key, id] of remember) {
    await q.run(`INSERT INTO corpus_keys (natural_key, id) VALUES (?, ?) ON CONFLICT (natural_key) DO UPDATE SET id = excluded.id`, key, id);
  }
  return newItems.length;
}
