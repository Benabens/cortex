import { q } from "@/db/q";
import { evidencePassages } from "@/lib/course-grounding";
import { EXAM_SOURCE_TYPES } from "@/lib/exam-format";
import { reportSourceFailure } from "@/lib/failure-report";
import { readColumns } from "@/lib/slide-columns";
import { courseMatter, excludedSourceIds, isFileNameTitle, materialLabel } from "@/lib/source-scope";

/**
 * MATIÈRE D'UN COURS INDEXÉ MAIS JAMAIS PRÉPARÉ — sans notions, l'examen cherchait ses passages par les titres des
 * supports. Après `cortex push`, ces titres sont des noms de fichiers (« Livre_exercices ») : écartés, ou répétés à
 * chaque question sans rien trouver (21/12/2026 : cinq questions sur le même extrait, le livre jamais lu).
 *
 * Ici, les emplacements de l'examen se répartissent sur les supports eux-mêmes, et chacun reçoit une fenêtre de texte
 * du sien. Aucun appel au modèle. Mêmes gardes que la recherche : ni annale, ni consigne d'examen, ni source exclue.
 */
export type CourseExtract = {
  /** Sujet interne (« Extrait 3 ») : dit au modèle quel extrait lire, jamais affiché comme une notion. */
  label: string;
  src: string;
  text: string;
};

/** En dessous, une page n'enseigne rien (un titre, un numéro). */
const MIN_CHARS = 40;
/** Un support court se partage en fenêtres d'au moins cette taille, plutôt que de servir deux fois la même. */
const MIN_WINDOW = 400;

/** Pas du nombre d'or : des tirages successifs tombent loin les uns des autres, et finissent par tout couvrir. */
const GOLDEN = 0.618;

type Item = { id: number; from: number; to: number };
type Support = { title: string; items: Item[]; length: number };
/** `start` : le début de la part du support ; `from` : où la lecture commence dans cette part. */
type Window = { support: Support; start: number; from: number; to: number };

/** Le cours courant a des notions. Une panne de lecture reste une erreur : elle ne dit pas « jamais préparé ». */
export async function hasNotions(): Promise<boolean> {
  await q.ensureTable("topics");
  return !!(await q.get(`SELECT id FROM topics LIMIT 1`));
}

/** Les supports de cours et leurs pages (longueurs seules : un livre n'est pas chargé en entier). */
async function courseSupports(): Promise<{ supports: Support[]; named: boolean }> {
  const excluded = await excludedSourceIds();
  const sources = (await q.all<{ id: number | string; title: string | null; path: string | null }>(
    `SELECT id, title, path FROM sources WHERE type NOT IN (${EXAM_SOURCE_TYPES.map(() => "?").join(",")}) ORDER BY recency_weight DESC, id`,
    ...EXAM_SOURCE_TYPES,
  )).filter((s) => !excluded.has(Number(s.id)));
  const bySource = new Map<number, Support>(sources.map((s) => [Number(s.id), { title: (s.title ?? "").trim(), items: [], length: 0 }]));
  for (const it of await q.all<{ id: number | string; sid: number | string; n: number | string | null }>(`SELECT id, source_id AS sid, length(text) AS n FROM items ORDER BY id`)) {
    const s = bySource.get(Number(it.sid));
    const n = Number(it.n ?? 0);
    if (!s || !n) continue;
    s.items.push({ id: Number(it.id), from: s.length, to: s.length + n });
    s.length += n;
  }
  return {
    supports: [...bySource.values()].filter((s) => s.length >= MIN_CHARS),
    named: sources.every((s) => !!materialLabel(s.title ?? "") && !isFileNameTitle(s.title ?? "", s.path ?? "")),
  };
}

/**
 * `n` fenêtres étalées sur les supports : un support sur k quand il y en a plus que de questions, sinon tour à tour, un
 * support donnant plusieurs fenêtres disjointes s'il est assez long. `shift` (0 à 1) déplace le tout d'un examen à l'autre.
 * L'ordre saute d'un bout à l'autre du cours : les premières fenêtres sont celles des questions, le reste leurs réserves.
 */
function spreadWindows(supports: Support[], n: number, cap: number, shift: number): Window[] {
  const jump = (i: number) => (i * GOLDEN + shift) % 1;
  const picked = supports.map((s, i) => ({ s, at: jump(i) })).sort((a, b) => a.at - b.at).slice(0, n).map((x) => x.s);
  const share = picked.map(() => 0);
  for (let left = n, grew = true; left > 0 && grew;) {
    grew = false;
    for (const [i, s] of picked.entries()) {
      if (left > 0 && share[i] < Math.max(1, Math.floor(s.length / MIN_WINDOW))) { share[i]++; left--; grew = true; }
    }
  }
  const windows = picked.map((support, i) => Array.from({ length: share[i] }, (_, k): Window => {
    const [from, to] = [Math.floor((k * support.length) / share[i]), Math.floor(((k + 1) * support.length) / share[i])];
    return { support, start: from, from: from + Math.floor(shift * Math.max(0, to - from - cap)), to };
  }));
  // Un tour par support : les premières questions ne viennent pas toutes du même.
  return Array.from({ length: Math.max(0, ...share) }, (_, k) => windows.flatMap((w) => (w[k] ? [w[k]] : []))).flat();
}

/** Le texte d'une fenêtre : les pages courtes entières, chacune dans la part où elle commence ; une longue page, coupée sur des mots. */
async function windowText({ support, start: floor, from, to }: Window, cap: number): Promise<string> {
  let out = "";
  for (const it of support.items) {
    const whole = it.to - it.from <= to - floor;
    if (it.to <= from || it.from >= to || (whole && it.from < floor)) continue;
    if (out.length >= cap) break;
    const raw = (await q.get<{ text: string | null }>(`SELECT text FROM items WHERE id = ?`, it.id))?.text ?? "";
    // Les pages se lisent comme dans la recherche : sans le cadre du cours, colonnes dans l'ordre.
    const text = readColumns(courseMatter(raw)).replace(/\s+/g, " ").trim();
    const at = (pos: number) => Math.round(((pos - it.from) / (it.to - it.from)) * text.length);
    let start = from > it.from && !whole ? at(from) : 0;
    let end = Math.min(to < it.to && !whole ? at(to) : text.length, start + cap - out.length);
    if (start > 0) start = text.indexOf(" ", start) + 1 || text.length;
    if (end < text.length) end = text.lastIndexOf(" ", end);
    if (end > start) out += `${out ? " " : ""}${text.slice(start, end)}`;
  }
  return out;
}

/** Des titres lisibles sont des sujets, si la recherche retrouve de quoi écrire sur chacun. */
async function searchable(supports: Support[]): Promise<boolean> {
  for (const s of supports) if (!(await evidencePassages([s.title], { perQuery: 1, cap: 200, budget: 200 })).length) return false;
  return true;
}

/**
 * Jusqu'à `n` extraits d'au plus `cap` caractères pour un cours sans notions dont des supports ne portent que le nom de
 * leur fichier, ou des titres que la recherche ne retrouve pas. Vide sinon : un cours préparé, ou aux titres lisibles et
 * retrouvés, garde ses sujets et ses prompts.
 */
export async function courseExtracts(n: number, cap: number): Promise<CourseExtract[]> {
  if (n <= 0) return [];
  try {
    if (await hasNotions()) return [];
    const { supports, named } = await courseSupports();
    if (!supports.length || (named && await searchable(supports))) return [];
    const done = Number((await q.get<{ n: number | string }>(`SELECT COUNT(*) AS n FROM exams`).catch(() => null))?.n ?? 0);
    const out: CourseExtract[] = [];
    for (const w of spreadWindows(supports, n, cap, (0.5 + done * (1 - GOLDEN)) % 1)) {
      const text = await windowText(w, cap);
      if (text.length < MIN_CHARS) continue;
      const label = `Extrait ${out.length + 1}`;
      out.push({ label, src: `${label} · ${w.support.title}`, text });
    }
    return out;
  } catch (e) {
    reportSourceFailure("course_extracts", e);
    return [];
  }
}
