import { q } from "@/db/q";
import { compareTexts, similarity, type Comparison } from "./compare";

/**
 * SÉRIE N / N−1 (B12, méthode) — compare un énoncé du cours COURANT à sa version d'une année
 * précédente, sur le texte extrait à l'ingestion (table `items`). Sans version désignée, la plus
 * proche parmi les documents du même type est prise (une plus ancienne d'abord quand les années
 * sont connues) ; en dessous de MIN_SIMILARITY, il n'y a pas de version précédente : « nouveau ».
 * Déterministe, sans modèle : le verdict et les différences viennent de lib/method/compare.
 */

export type SourceRef = { id: number; title: string; type: string; year: number | null };
export type PreviousComparison = Comparison & { item: SourceRef; previous: SourceRef | null; candidates_compared: number };

export const MIN_SIMILARITY = 0.2;
const MAX_CANDIDATES = 60;

export class CompareError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = "CompareError";
  }
}

async function allSources(): Promise<SourceRef[]> {
  await q.ensureTable("sources");
  const rows = await q.all<SourceRef & { path: string }>(`SELECT id, title, type, year, path FROM sources ORDER BY id`);
  return rows.map((r) => ({ id: Number(r.id), title: r.title || r.path.split("/").pop() || `#${r.id}`, type: r.type, year: r.year == null ? null : Number(r.year), path: r.path }));
}

async function sourceText(id: number): Promise<string> {
  await q.ensureTable("items");
  return (await q.all<{ text: string | null }>(`SELECT text FROM items WHERE source_id = ? ORDER BY id`, id)).map((r) => r.text ?? "").join("\n");
}

const fold = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
const listing = (xs: SourceRef[]) => xs.slice(0, 20).map((s) => `#${s.id} ${s.title}${s.year ? ` (${s.year})` : ""}`).join("; ");

/** Un document du cours par son numéro (« 12 », « #12 ») ou un morceau de son titre ou de son nom de fichier. */
function pick(ref: string, sources: Array<SourceRef & { path?: string }>): SourceRef {
  const r = ref.trim().replace(/^#/, "");
  if (/^\d+$/.test(r)) {
    const s = sources.find((x) => x.id === Number(r));
    if (s) return s;
  }
  const needle = fold(ref.trim());
  const hits = sources.filter((s) => fold(s.title).includes(needle) || fold(s.path ?? "").includes(needle));
  if (hits.length === 1) return hits[0];
  if (!hits.length) throw new CompareError(404, `No document of the course matches "${ref}". Documents: ${listing(sources) || "none"}.`);
  throw new CompareError(409, `"${ref}" matches several documents; give its number. Candidates: ${listing(hits)}.`);
}

export async function compareWithPrevious(itemRef: string, previousRef?: string): Promise<PreviousComparison> {
  const sources = await allSources();
  const item = pick(itemRef, sources);
  const text = await sourceText(item.id);
  if (!text.trim()) throw new CompareError(409, `#${item.id} ${item.title} has no extracted text yet (still being indexed, or a scan without text).`);
  let previous: SourceRef | null = null;
  let previousText = "";
  let compared = 0;
  if (previousRef) {
    previous = pick(previousRef, sources);
    if (previous.id === item.id) throw new CompareError(400, "previous must be another document than item.");
    previousText = await sourceText(previous.id);
    compared = 1;
  } else {
    const same = sources.filter((s) => s.id !== item.id && s.type === item.type);
    const older = item.year == null ? [] : same.filter((s) => s.year != null && s.year < item.year!);
    let best = -1;
    for (const s of (older.length ? older : same).slice(-MAX_CANDIDATES)) {
      const t = await sourceText(s.id);
      if (!t.trim()) continue;
      compared++;
      const sim = similarity(t, text);
      if (sim > best) [best, previous, previousText] = [sim, s, t];
    }
    if (best < MIN_SIMILARITY) [previous, previousText] = [null, ""];
  }
  const view = (s: SourceRef): SourceRef => ({ id: s.id, title: s.title, type: s.type, year: s.year });
  if (!previous) return { verdict: "new", similarity: 0, differences: [], differences_total: 0, item: view(item), previous: null, candidates_compared: compared };
  return { ...compareTexts(previousText, text), item: view(item), previous: view(previous), candidates_compared: compared };
}
