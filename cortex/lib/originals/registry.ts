import { nowStr, q } from "@/db/q";

/**
 * REGISTRE DES ORIGINAUX D'UN COMPTE GRATUIT, par cours (table `local_originals`).
 *
 * Une ligne par fichier dont l'original n'est pas gardé dans le cloud (lib/originals/policy) :
 *  - `transit` : il est encore sur le disque du serveur (jamais dans le seau), le temps de son
 *    indexation ; lib/originals/intake le supprime ensuite ;
 *  - `local`   : il n'est plus que sur l'ordinateur de l'étudiant ; Cortex garde son index.
 * `path` est le chemin dans le cours, celui de `sources.path` (« refs/final-2024.pdf »,
 * « lectures/cours-1.pdf ») ; `name` et `rel` le nom et le chemin d'origine sur l'ordinateur,
 * `sha256` et `size` l'empreinte qui permet de le retrouver (aperçu local, renvoi au cloud).
 * Origine : `upload` (déposé depuis l'app), `url` (lu par le serveur : `url` garde l'adresse
 * publique), `text` (texte collé via l'assistant), `purge` (original retiré du cloud à la fin
 * du Premium, lib/originals/retention).
 * `stale` : le fichier a été remplacé (`cortex push`) et l'index vient encore de l'ancienne version.
 * Tant que c'est le cas, « ce chemin est indexé » ne suffit pas pour retirer l'original, et un
 * original absent du serveur manque : il faut le renvoyer.
 */

export type OriginalOrigin = "upload" | "url" | "text" | "purge";
export type OriginalState = "transit" | "local";

export type LocalOriginal = {
  path: string;
  name: string;
  rel: string | null;
  sha256: string;
  size: number;
  origin: OriginalOrigin;
  url: string | null;
  state: OriginalState;
  arrivedAt: string;
  purgedAt: string | null;
  stale: boolean;
};

/** Ce qu'on relève d'un original à son arrivée : de quoi le retrouver sur l'ordinateur. */
export type OriginalFacts = { path: string; name: string; rel?: string | null; sha256: string; size: number; origin: OriginalOrigin; url?: string | null };

type Row = { path: string; name: string; rel: string | null; sha256: string; size: number | string; origin: string; url: string | null; state: string; arrived_at: string | null; purged_at: string | null; stale: number | string | null };

const fromRow = (r: Row): LocalOriginal => ({
  path: r.path, name: r.name, rel: r.rel, sha256: r.sha256, size: Number(r.size) || 0,
  origin: r.origin as OriginalOrigin, url: r.url, state: r.state as OriginalState,
  arrivedAt: r.arrived_at ?? "", purgedAt: r.purged_at, stale: Number(r.stale ?? 0) === 1,
});

export async function ensureOriginalsSchema(): Promise<void> {
  await q.ensureTable("local_originals");
  await q.ensureColumns("local_originals", ["stale"]);
}

/** Le corpus du cours courant a-t-il une source à ce chemin (texte extrait, découpage) ? */
export async function isIndexed(coursePath: string): Promise<boolean> {
  await q.ensureTable("sources");
  return !!(await q.get(`SELECT 1 AS one FROM sources WHERE path = ? LIMIT 1`, coursePath));
}

/**
 * Un original vient d'arriver en transit (ou revient : renvoyé depuis l'ordinateur). `replaces` : il prend
 * la place d'une version qui n'était pas au registre (gardée dans le cloud au temps du Premium).
 */
export async function recordTransit(o: OriginalFacts, replaces = false): Promise<void> {
  await ensureOriginalsSchema();
  await q.run(
    `INSERT INTO local_originals (path, name, rel, sha256, size, origin, url, state, arrived_at, purged_at, stale) VALUES (?,?,?,?,?,?,?,'transit',?,NULL,?)
     ON CONFLICT(path) DO UPDATE SET name = excluded.name, rel = excluded.rel, sha256 = excluded.sha256, size = excluded.size,
       origin = excluded.origin, url = excluded.url, state = 'transit', arrived_at = excluded.arrived_at, purged_at = NULL,
       stale = CASE WHEN local_originals.sha256 = excluded.sha256 THEN COALESCE(local_originals.stale, 0) ELSE 1 END`,
    o.path, o.name, o.rel ?? null, o.sha256, Math.round(o.size), o.origin, o.url ?? null, nowStr(), replaces ? 1 : 0,
  );
}

/** Original retiré du serveur : il ne reste que sur l'ordinateur (et son index chez Cortex). */
export async function recordLocal(o: OriginalFacts): Promise<void> {
  await ensureOriginalsSchema();
  const now = nowStr();
  await q.run(
    `INSERT INTO local_originals (path, name, rel, sha256, size, origin, url, state, arrived_at, purged_at) VALUES (?,?,?,?,?,?,?,'local',?,?)
     ON CONFLICT(path) DO UPDATE SET state = 'local', purged_at = excluded.purged_at`,
    o.path, o.name, o.rel ?? null, o.sha256, Math.round(o.size), o.origin, o.url ?? null, now, now,
  );
}

export async function markLocal(path: string): Promise<void> {
  await ensureOriginalsSchema();
  await q.run(`UPDATE local_originals SET state = 'local', purged_at = ? WHERE path = ?`, nowStr(), path);
}

/** L'index du cours vient désormais de la version au registre. */
export async function markCurrent(path: string): Promise<void> {
  await ensureOriginalsSchema();
  await q.run(`UPDATE local_originals SET stale = 0 WHERE path = ?`, path);
}

export async function localOriginal(path: string): Promise<LocalOriginal | null> {
  await ensureOriginalsSchema();
  const r = await q.get<Row>(`SELECT * FROM local_originals WHERE path = ?`, path);
  return r ? fromRow(r) : null;
}

export async function localOriginals(state?: OriginalState): Promise<LocalOriginal[]> {
  await ensureOriginalsSchema();
  const rows = state
    ? await q.all<Row>(`SELECT * FROM local_originals WHERE state = ? ORDER BY path`, state)
    : await q.all<Row>(`SELECT * FROM local_originals ORDER BY path`);
  return rows.map(fromRow);
}

/** Le fichier n'est plus concerné : source retirée, ou original rendu au cloud (Premium). */
export async function forgetOriginal(path: string): Promise<void> {
  await ensureOriginalsSchema();
  await q.run(`DELETE FROM local_originals WHERE path = ?`, path);
}

/**
 * Lien vers un aperçu dont le fichier n'est plus sur le serveur : la page qui l'ouvre depuis
 * l'ordinateur (app/sources/locale), ou null si ce n'est pas un original resté en local. Un lien
 * ancien au préfixe périmé (`slides/` pour `lectures/`) est retrouvé par son nom, comme /csrc.
 */
export async function localPreviewUrl(course: string, coursePath: string): Promise<string | null> {
  let row = await localOriginal(coursePath);
  if (!row) {
    const base = coursePath.split("/").pop()?.toLowerCase();
    row = (await localOriginals("local")).find((o) => o.path.split("/").pop()?.toLowerCase() === base) ?? null;
  }
  if (!row || row.state !== "local") return null;
  return `/sources/locale?course=${encodeURIComponent(course)}&p=${encodeURIComponent(row.path)}`;
}
