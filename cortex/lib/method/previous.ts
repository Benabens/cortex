import { q } from "@/db/q";
import { isSolutionName } from "@/lib/exam-names";
import { normalize } from "@/lib/text";
import { compareTexts, similarity, type Comparison } from "./compare";

/**
 * SÉRIE N / N−1 (B12, méthode) — compare un énoncé du cours COURANT à sa version d'une année
 * précédente, sur le texte extrait à l'ingestion (table `items`). Déterministe, sans modèle : le
 * verdict et les différences viennent de lib/method/compare.
 *
 * Énoncés seulement : un corrigé (nom reconnu par lib/exam-names) n'est ni comparé ni candidat, son
 * texte ne sort pas par ici (D7). Sans version désignée, la plus proche parmi les énoncés du même
 * type est prise, d'une année antérieure (colonne `year`, sinon l'année écrite dans le titre ou le
 * chemin), ou d'année inconnue ; jamais une plus récente. Sous MIN_SIMILARITY : « nouveau ».
 */

export type SourceRef = { id: number; title: string; type: string; year: number | null };
export type PreviousComparison = Comparison & { item: SourceRef; previous: SourceRef | null; candidates_compared: number };

const MIN_SIMILARITY = 0.2;
const MAX_CANDIDATES = 60;

export class CompareError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = "CompareError";
  }
}

type Source = SourceRef & { path: string };

/** Année d'un document : la colonne, sinon la dernière année (19xx/20xx) écrite dans son titre ou son chemin. */
function yearOf(s: { year: number | null; title: string; path: string }): number | null {
  if (s.year != null) return s.year;
  const years = [...`${s.title} ${s.path}`.matchAll(/(?:^|\D)((?:19|20)\d{2})(?=\D|$)/g)].map((m) => Number(m[1]));
  return years.length ? years[years.length - 1] : null;
}

const isSolution = (s: Source) => isSolutionName(`${s.title} ${s.path}`);

async function allSources(): Promise<Source[]> {
  await q.ensureTable("sources");
  const rows = await q.all<{ id: number; title: string | null; type: string; year: number | null; path: string }>(`SELECT id, title, type, year, path FROM sources ORDER BY id`);
  return rows.map((r) => {
    const base = { title: r.title || r.path.split("/").pop() || `#${r.id}`, path: r.path, year: r.year == null ? null : Number(r.year) };
    return { id: Number(r.id), type: r.type, ...base, year: yearOf(base) };
  });
}

/** Texte extrait de chaque source demandée, en une requête. */
async function sourceTexts(ids: number[]): Promise<Map<number, string>> {
  await q.ensureTable("items");
  const out = new Map<number, string>(ids.map((id) => [id, ""]));
  if (!ids.length) return out;
  const rows = await q.all<{ source_id: number; text: string | null }>(
    `SELECT source_id, text FROM items WHERE source_id IN (${ids.map(() => "?").join(",")}) ORDER BY id`, ...ids,
  );
  for (const r of rows) out.set(Number(r.source_id), `${out.get(Number(r.source_id))}${r.text ?? ""}\n`);
  return out;
}

const listing = (xs: SourceRef[]) => xs.slice(0, 20).map((s) => `#${s.id} ${s.title}${s.year ? ` (${s.year})` : ""}`).join("; ");

/** Un énoncé du cours par son numéro (« 12 », « #12 ») ou un morceau de son titre ou de son nom de fichier. */
function findStatement(ref: string, sources: Source[]): Source {
  const r = ref.trim().replace(/^#/, "");
  const byId = /^\d+$/.test(r) ? sources.find((x) => x.id === Number(r)) : undefined;
  const needle = normalize(ref.trim());
  const hits = byId ? [byId] : sources.filter((s) => normalize(s.title).includes(needle) || normalize(s.path).includes(needle));
  const statements = hits.filter((s) => !isSolution(s));
  if (statements.length === 1) return statements[0];
  if (hits.length && !statements.length) throw new CompareError(400, `"${ref}" is a solution: only statements are compared.`);
  const candidates = sources.filter((s) => !isSolution(s));
  if (!statements.length) throw new CompareError(404, `No document of the course matches "${ref}". Documents: ${listing(candidates) || "none"}.`);
  throw new CompareError(409, `"${ref}" matches several documents; give its number. Candidates: ${listing(statements)}.`);
}

export async function compareWithPrevious(itemRef: string, previousRef?: string): Promise<PreviousComparison> {
  const sources = await allSources();
  const item = findStatement(itemRef, sources);
  let previous: Source | null = null;
  let candidates: Source[];
  if (previousRef) {
    previous = findStatement(previousRef, sources);
    if (previous.id === item.id) throw new CompareError(400, "previous must be another document than item.");
    candidates = [previous];
  } else {
    const same = sources.filter((s) => s.id !== item.id && s.type === item.type && !isSolution(s));
    candidates = (item.year == null ? same : same.filter((s) => s.year == null || s.year < item.year!)).slice(-MAX_CANDIDATES);
  }
  const texts = await sourceTexts([item.id, ...candidates.map((s) => s.id)]);
  const text = texts.get(item.id) ?? "";
  if (!text.trim()) throw new CompareError(409, `#${item.id} ${item.title} has no extracted text yet (still being indexed, or a scan without text).`);
  const readable = candidates.filter((s) => texts.get(s.id)?.trim());
  if (!previousRef) {
    // La plus semblable ; à égalité, la plus récente des années antérieures.
    let best = -1;
    for (const s of readable) {
      const sim = similarity(texts.get(s.id)!, text);
      if (sim > best || (sim === best && (s.year ?? 0) > (previous?.year ?? 0))) [best, previous] = [sim, s];
    }
    if (best < MIN_SIMILARITY) previous = null;
  }
  const view = (s: Source): SourceRef => ({ id: s.id, title: s.title, type: s.type, year: s.year });
  if (!previous) {
    return { verdict: "new", similarity: 0, differences: [], differences_total: 0, truncated: false, item: view(item), previous: null, candidates_compared: readable.length };
  }
  return { ...compareTexts(texts.get(previous.id) ?? "", text), item: view(item), previous: view(previous), candidates_compared: readable.length };
}
