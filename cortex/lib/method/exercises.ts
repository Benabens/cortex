import { q } from "@/db/q";
import { isSolutionName } from "@/lib/exam-names";
import { normalize } from "@/lib/text";

/**
 * LE TUTEUR SANS FUITE (B15, D7) — un exercice d'une feuille du cours COURANT, son corrigé officiel
 * gardé côté serveur, et les tentatives de l'étudiant.
 *
 * La garantie de D7 est technique, pas une consigne :
 * - l'énoncé vient d'un document d'énoncé (jamais d'un corrigé), coupé avant toute partie
 *   « Solution / Corrigé / Answer » qu'il contiendrait ;
 * - tout texte rendu à l'assistant avant une révélation passe par `guardText` : une ligne qui reprend
 *   le corrigé (une suite de 5 mots, ou un nombre, propres au corrigé et absents de l'énoncé) est retirée ;
 * - le corrigé ne sort que par `revealSolution`, après au moins une tentative enregistrée, et
 *   l'exercice compte alors comme raté.
 *
 * Feuille = un document ingéré (table `sources`) désigné par son numéro ou un morceau de son nom ;
 * exercices = découpage du texte extrait (`items`) sur les titres « Exercice 3 », « Problem 2 », « Q4 »…
 * Corrigé = le document dont le nom est celui de la feuille plus un mot de corrigé (lib/exam-names).
 */

export type SheetRef = { id: number; title: string; type: string };
export type ExerciseView = { sheet: SheetRef; n: number; label: string; statement: string; exercises: number[]; has_solution: boolean };
export type AttemptKind = "attempt" | "check" | "revealed";

export class ExerciseError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = "ExerciseError";
  }
}

type Source = SheetRef & { path: string };
type Part = { n: number; label: string; text: string };

const HEADING = /^[ \t>#*_-]*(exercices?|exercises?|exerc[ií]cios?|ejercicios?|esercizi[oi]|aufgaben?|probl[eè]mes?|problems?|questions?|q)\s*\.?\s*(\d{1,3})\b.*$/gimu;
const SOLUTION_LINE = /^[ \t>#*_-]*(solutions?|corrig[ée]s?|l(?:ö|oe?)sung(?:en|svorschlag)?|answers?|r[ée]ponses?|soluci[oó]n(?:es)?|soluzion[ei]|risposte?)\b/imu;
const STATEMENT_CHARS = 12_000;

/** Découpe une feuille en exercices numérotés (premier titre de chaque numéro) ; sans titre : un seul exercice. */
export function splitExercises(text: string): Part[] {
  const heads = [...text.matchAll(HEADING)].map((m) => ({ at: m.index!, n: Number(m[2]), label: m[0].replace(/^[ \t>#*_-]+/, "").replace(/[*_]+/g, "").trim().slice(0, 120) }));
  const seen = new Set<number>();
  const firsts = heads.filter((h) => !seen.has(h.n) && seen.add(h.n));
  if (!firsts.length) return text.trim() ? [{ n: 1, label: "Exercise 1", text: text.trim() }] : [];
  return firsts.map((h, i) => ({ n: h.n, label: h.label, text: text.slice(h.at, i + 1 < firsts.length ? firsts[i + 1].at : undefined).trim() }));
}

/** L'énoncé seul : coupé à la première ligne qui ouvre une solution. */
export function stripInlineSolution(text: string): string {
  const m = SOLUTION_LINE.exec(text);
  return (m ? text.slice(0, m.index) : text).trim();
}

const words = (s: string) => normalize(s).match(/[\p{L}\p{N}]+/gu) ?? [];
const NUMBER = /\d+(?:[.,]\d+)?/g;
const shingles = (ws: string[], k = 5) => new Set(ws.length < k ? [] : ws.slice(0, ws.length - k + 1).map((_, i) => ws.slice(i, i + k).join(" ")));
/** Nombres assez distinctifs pour signer un résultat : deux chiffres ou plus, ou une décimale. */
const distinctiveNumbers = (s: string) => new Set((s.match(NUMBER) ?? []).map((x) => x.replace(",", ".")).filter((x) => x.replace(/\D/g, "").length >= 2 || x.includes(".")));

/**
 * Retire d'un texte destiné à l'assistant toute ligne qui reprend le corrigé : une suite de 5 mots du
 * corrigé absente de l'énoncé, ou un nombre distinctif du corrigé absent de l'énoncé. Sans corrigé :
 * texte inchangé. Rend aussi le nombre de lignes retirées.
 */
export function guardText(text: string, solution: string | null, statement: string): { text: string; removed: number } {
  if (!solution?.trim()) return { text, removed: 0 };
  const known = shingles(words(statement));
  const secret = [...shingles(words(solution))].filter((s) => !known.has(s));
  const statementNumbers = distinctiveNumbers(statement);
  const secretNumbers = [...distinctiveNumbers(solution)].filter((x) => !statementNumbers.has(x));
  let removed = 0;
  const kept = text.split("\n").filter((line) => {
    const lineShingles = shingles(words(line));
    const lineNumbers = distinctiveNumbers(line);
    const leaks = secret.some((s) => lineShingles.has(s)) || secretNumbers.some((x) => lineNumbers.has(x));
    if (leaks) removed++;
    return !leaks;
  });
  return { text: kept.join("\n"), removed };
}

async function sources(): Promise<Source[]> {
  await q.ensureTable("sources");
  const rows = await q.all<{ id: number; title: string | null; type: string; path: string }>(`SELECT id, title, type, path FROM sources ORDER BY id`);
  return rows.map((r) => ({ id: Number(r.id), title: r.title || r.path.split("/").pop() || `#${r.id}`, type: r.type, path: r.path }));
}

async function textOf(id: number): Promise<string> {
  await q.ensureTable("items");
  return (await q.all<{ text: string | null }>(`SELECT text FROM items WHERE source_id = ? ORDER BY id`, id)).map((r) => r.text ?? "").join("\n");
}

const isSolution = (s: Source) => isSolutionName(`${s.title} ${s.path}`);
const listing = (xs: SheetRef[]) => xs.slice(0, 20).map((s) => `#${s.id} ${s.title}`).join("; ");
/** Nom d'une feuille sans extension, chemin ni mots de corrigé : « serie 3 2026 » pour « series/Serie3_2026_corrige.pdf ». */
const stem = (s: Source) => words(`${s.title}`.replace(/\.[a-z0-9]{2,4}$/i, "")).filter((w) => !isSolutionName(w)).join(" ");

/** La feuille (un énoncé) désignée par son numéro ou un morceau de son titre ou de son nom de fichier. */
function findSheet(ref: string, all: Source[]): Source {
  const r = ref.trim().replace(/^#/, "");
  const byId = /^\d+$/.test(r) ? all.find((x) => x.id === Number(r)) : undefined;
  const needle = normalize(ref.trim());
  const hits = byId ? [byId] : all.filter((s) => normalize(s.title).includes(needle) || normalize(s.path).includes(needle));
  const sheets = hits.filter((s) => !isSolution(s));
  if (sheets.length === 1) return sheets[0];
  if (hits.length && !sheets.length) throw new ExerciseError(400, `"${ref}" is a solution document; give the exercise sheet instead.`);
  if (!sheets.length) throw new ExerciseError(404, `No exercise sheet of the course matches "${ref}". Documents: ${listing(all.filter((s) => !isSolution(s))) || "none"}.`);
  throw new ExerciseError(409, `"${ref}" matches several documents; give its number. Candidates: ${listing(sheets)}.`);
}

/** Le corrigé officiel de la feuille : même nom (mêmes numéros) plus un mot de corrigé. */
function solutionOf(sheet: Source, all: Source[]): Source | null {
  const target = stem(sheet);
  const nums = (s: string) => (s.match(/\d+/g) ?? []).join(" ");
  const candidates = all.filter((s) => s.id !== sheet.id && isSolution(s) && nums(stem(s)) === nums(target));
  const score = (s: Source) => {
    const a = new Set(stem(s).split(" ")), b = new Set(target.split(" "));
    return [...a].filter((w) => b.has(w)).length / Math.max(1, new Set([...a, ...b]).size);
  };
  const best = candidates.map((s) => ({ s, k: score(s) })).sort((x, y) => y.k - x.k)[0];
  return best && best.k >= 0.5 ? best.s : null;
}

type Loaded = { sheet: Source; parts: Part[]; part: Part; statement: string; solution: string | null };

async function load(sheetRef: string, n: number): Promise<Loaded> {
  const all = await sources();
  const sheet = findSheet(sheetRef, all);
  const parts = splitExercises(await textOf(sheet.id));
  if (!parts.length) throw new ExerciseError(409, `#${sheet.id} ${sheet.title} has no extracted text yet (still being indexed, or a scan without text).`);
  const part = parts.find((p) => p.n === n);
  if (!part) throw new ExerciseError(404, `#${sheet.id} has no exercise ${n}. Exercises: ${parts.map((p) => p.n).join(", ")}.`);
  const sol = solutionOf(sheet, all);
  const solParts = sol ? splitExercises(await textOf(sol.id)) : [];
  const solution = sol ? (solParts.find((p) => p.n === n)?.text ?? (solParts.length <= 1 ? solParts[0]?.text ?? null : null)) : null;
  return { sheet, parts, part, statement: stripInlineSolution(part.text), solution };
}

const ref = (s: Source): SheetRef => ({ id: s.id, title: s.title, type: s.type });

/** L'énoncé de l'exercice n, sans corrigé (coupé, puis filtré contre le corrigé officiel). */
export async function getExercise(sheetRef: string, n: number): Promise<ExerciseView> {
  const l = await load(sheetRef, n);
  return { sheet: ref(l.sheet), n, label: l.part.label, statement: l.statement.slice(0, STATEMENT_CHARS), exercises: l.parts.map((p) => p.n), has_solution: !!l.solution };
}

/** Énoncé et corrigé d'un exercice, pour le serveur seulement (indices, correction) : jamais rendu tel quel. */
export async function exerciseForServer(sheetRef: string, n: number): Promise<{ sheet: SheetRef; n: number; statement: string; solution: string | null }> {
  const l = await load(sheetRef, n);
  return { sheet: ref(l.sheet), n, statement: l.statement, solution: l.solution };
}

// ── Tentatives ───────────────────────────────────────────────────────────────

const MAX_ANSWER_CHARS = 4000;

async function attemptsReady(): Promise<void> {
  await q.ensureTable("exercise_attempts");
}

export async function recordAttempt(sheetId: number, n: number, a: { kind: AttemptKind; verdict?: string | null; answer?: string | null }): Promise<void> {
  await attemptsReady();
  await q.run(`INSERT INTO exercise_attempts (sheet_id, n, kind, verdict, answer) VALUES (?,?,?,?,?)`,
    sheetId, n, a.kind, a.verdict ?? null, a.answer ? a.answer.slice(0, MAX_ANSWER_CHARS) : null);
}

export async function attemptsOf(sheetId: number, n: number): Promise<Array<{ kind: AttemptKind; verdict: string | null; answer: string | null; created_at: string }>> {
  await attemptsReady();
  return q.all(`SELECT kind, verdict, answer, created_at FROM exercise_attempts WHERE sheet_id = ? AND n = ? ORDER BY id`, sheetId, n);
}

/**
 * Le corrigé officiel de l'exercice, seulement après au moins une tentative enregistrée ; l'exercice
 * compte alors comme raté (tentative « revealed »).
 */
export async function revealSolution(sheetRef: string, n: number): Promise<{ sheet: SheetRef; n: number; statement: string; solution: string; last_attempt: string | null }> {
  const l = await load(sheetRef, n);
  const before = await attemptsOf(l.sheet.id, n);
  if (!before.some((a) => a.kind !== "revealed")) {
    throw new ExerciseError(409, `No attempt recorded yet for exercise ${n} of #${l.sheet.id}: the solution is shown only after the student has tried (send their work with get_hint's attempt, or grade it with check_answer).`);
  }
  if (!l.solution) throw new ExerciseError(404, `Cortex has no official solution for #${l.sheet.id} ${l.sheet.title}: upload it (request_upload) to enable hints and the solution.`);
  await recordAttempt(l.sheet.id, n, { kind: "revealed", verdict: "wrong" });
  const last = [...before].reverse().find((a) => a.answer)?.answer ?? null;
  return { sheet: ref(l.sheet), n, statement: l.statement.slice(0, STATEMENT_CHARS), solution: l.solution.slice(0, STATEMENT_CHARS), last_attempt: last };
}

/**
 * Correction d'un exercice de feuille (check_answer avec `sheet`, worker lib/check-job) : la tentative
 * est notée, et tant que le corrigé n'est pas révélé il est retenu, feedback et critères filtrés contre
 * lui. Une erreur jugée rend son entrée de journal (✗ écrit · ✓ attendu · règle).
 */
export async function judgedAttempt<R extends { verdict: string; feedback: string; correct_solution: string; criteria: Array<{ label: string; achieved: boolean; justification: string }> }>(
  ex: { sheet: SheetRef; n: number; statement: string; solution: string | null },
  answer: string,
  r: R,
): Promise<R & { solution_withheld: boolean; journal_entry: string | null }> {
  const revealed = (await attemptsOf(ex.sheet.id, ex.n)).some((a) => a.kind === "revealed");
  await recordAttempt(ex.sheet.id, ex.n, { kind: "check", verdict: r.verdict, answer });
  const clean = (s: string) => (revealed ? s : guardText(s, ex.solution, ex.statement).text.trim());
  const criteria = r.criteria.map((c) => ({ ...c, label: clean(c.label) || "—", justification: clean(c.justification) || "—" }));
  const feedback = clean(r.feedback);
  const missed = criteria.filter((c) => !c.achieved).map((c) => c.label).join(" ; ");
  const { journalEntry } = await import("./tutor");
  const journal_entry = r.verdict === "correct" ? null : journalEntry({
    day: new Date().toISOString().slice(0, 10), sheet: ex.sheet, n: ex.n,
    wrote: missed || feedback, expected: revealed ? r.correct_solution : null, rule: feedback,
  });
  return { ...r, feedback, criteria, correct_solution: revealed ? r.correct_solution : "", solution_withheld: !revealed, journal_entry };
}

/** Toute une feuille pour le serveur (préparateur, B16) : chaque exercice avec son corrigé officiel apparié, s'il existe. */
export async function sheetForServer(sheetRef: string): Promise<{ sheet: SheetRef; parts: Array<{ n: number; label: string; statement: string; solution: string | null }> }> {
  const all = await sources();
  const sheet = findSheet(sheetRef, all);
  const parts = splitExercises(await textOf(sheet.id));
  if (!parts.length) throw new ExerciseError(409, `#${sheet.id} ${sheet.title} has no extracted text yet (still being indexed, or a scan without text).`);
  const sol = solutionOf(sheet, all);
  const solParts = sol ? splitExercises(await textOf(sol.id)) : [];
  return {
    sheet: ref(sheet),
    parts: parts.map((p) => ({
      n: p.n, label: p.label, statement: stripInlineSolution(p.text),
      solution: solParts.find((s) => s.n === p.n)?.text ?? (parts.length === 1 && solParts.length === 1 ? solParts[0].text : null),
    })),
  };
}

/** Une feuille du cours et les numéros de ses exercices (sans texte), pour désigner une feuille entière. */
export async function sheetOf(sheetRef: string): Promise<{ sheet: SheetRef; exercises: number[] }> {
  const sheet = findSheet(sheetRef, await sources());
  const parts = splitExercises(await textOf(sheet.id));
  if (!parts.length) throw new ExerciseError(409, `#${sheet.id} ${sheet.title} has no extracted text yet (still being indexed, or a scan without text).`);
  return { sheet: ref(sheet), exercises: parts.map((p) => p.n) };
}

/** Les feuilles d'exercices du cours (documents « serie » qui ne sont pas des corrigés). */
export async function listSheets(): Promise<SheetRef[]> {
  return (await sources()).filter((s) => s.type === "serie" && !isSolution(s)).map(ref);
}

/** Résumé des tentatives du cours : feuilles travaillées, exercices ratés (corrigé révélé), dernier travail. */
export async function attemptsSummary(): Promise<{ workedSheets: Set<number>; missed: number; last: { sheet_id: number; n: number; at: string } | null }> {
  await attemptsReady();
  const rows = await q.all<{ sheet_id: number; n: number; kind: string; created_at: string }>(`SELECT sheet_id, n, kind, created_at FROM exercise_attempts ORDER BY id`);
  const last = rows.at(-1);
  return {
    workedSheets: new Set(rows.map((r) => Number(r.sheet_id))),
    missed: new Set(rows.filter((r) => r.kind === "revealed").map((r) => `${r.sheet_id}:${r.n}`)).size,
    last: last ? { sheet_id: Number(last.sheet_id), n: Number(last.n), at: String(last.created_at) } : null,
  };
}
