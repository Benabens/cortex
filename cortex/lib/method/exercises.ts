import { q } from "@/db/q";
import { isSolutionName, isStudyAidName } from "@/lib/exam-names";
import { FIELD_LIMITS } from "@/lib/field-limits";
import { journalEntry } from "./error-log";
import { today } from "./note-format";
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

/** Types de documents qui sont des feuilles d'exercices (lib/import-folder, lib/program). */
export const SHEET_TYPES: ReadonlySet<string> = new Set(["serie", "exercise"]);

/**
 * Les mots qui ouvrent un corrigé, une seule liste pour tous les motifs ci-dessous (titres numérotés d'un
 * document de corrigé, solution intégrée à un énoncé, en tête ou en milieu de ligne).
 */
const SOLUTION_NAMES = String.raw`corrig[ée]e?s?|solutions?|corrections?|l(?:ö|oe?)sung(?:en)?|answers?|r[ée]ponses?|soluci[oó]n(?:es)?|soluzion[ei]|risposte?`;
/**
 * Un numéro de titre : « Exercice 3 », « Exercice 3. », pas « Exercise 1.3 » (numéro de chapitre) ni
 * « Exercises 1-30 » (plage). `\s*(?:\.\s*)?` et non `\s*\.?\s*` : deux `\s*` collés sont quadratiques
 * sur une longue suite de blancs.
 */
const HEADING_NUMBER = String.raw`\s*(?:\.\s*)?(\d{1,3})\b(?![.,]\d|[-–]\d)`;
/**
 * Les titres d'une famille (« Exercice n », « Solution n ») : en tête de ligne, ou n'importe où dans le texte pour
 * un PDF dont l'extraction a perdu les retours à la ligne (voir `headsOf`).
 */
type HeadingFamily = { line: RegExp; inline: RegExp };
const headingFamily = (names: string): HeadingFamily => ({
  line: new RegExp(String.raw`^[ \t>#*_-]*(${names})${HEADING_NUMBER}.*$`, "gimu"),
  inline: new RegExp(String.raw`(?<![\p{L}\p{N}])(${names})${HEADING_NUMBER}`, "giu"),
});
const EXERCISE_HEADING = headingFamily(String.raw`exercices?|exercises?|exerc[ií]cios?|ejercicios?|esercizi[oi]|aufgaben?|probl[eè]mes?|problems?`);
/** Dans un document de corrigé : « Solution 3 », « Corrigé 3 », « Lösung 3 »… */
const NUMBERED_SOLUTION = headingFamily(SOLUTION_NAMES);
/** « Question n » en milieu de ligne (PDF sans retours), en suite 1, 2, 3… (`headsOf`) ; pas « Q4 » seul, trop court. */
const QUESTION_FAMILY = headingFamily(String.raw`questions?`);
const QUESTION_HEADING = new RegExp(String.raw`^[ \t>#*_-]*(questions?|q)${HEADING_NUMBER}.*$`, "gimu");
/**
 * Une ligne qui ouvre une solution : « Solution : », « Corrigé », « Correction de l'exercice 2 »… en tête de
 * ligne, comme un titre (seul, suivi d'une ponctuation, ou de « de / of »), pas « Answer the questions ».
 */
const SOLUTION_LINE = new RegExp(String.raw`^[ \t>#*_-]*(?:${SOLUTION_NAMES}|[ée]l[ée]ments? de correction|l(?:ö|oe?)sungsvorschlag)(?:\s*(?:\d{1,3}\s*)?(?:[:.)–—-]|\*|$)|\s+(?:de|du|des|to|of|for|zu|der)\b)`, "imu");
/** Un titre d'exercice marqué comme corrigé : « Exercice 1 (corrigé) », « Problem 2 — Solution ». */
const SOLUTION_HEADING = new RegExp(String.raw`^[ \t>#*_-]*\p{L}+\s*(?:\.\s*)?\d{1,3}\b[^\n]{0,40}?(?:\(\s*(?:${SOLUTION_NAMES})\s*\)|[-–—:]\s*(?:${SOLUTION_NAMES})\s*$)`, "imu");
/**
 * La même ouverture en milieu de ligne (PDF dont l'extraction a perdu les retours à la ligne) : un mot de corrigé
 * capitalisé juste après une fin de phrase, suivi d'un numéro ou d'une ponctuation (« …P(A). Solution : »,
 * « …? Corrigé 3 ») ; « find the solution of » ou « Answer the question » ne coupent rien.
 */
const SOLUTION_INLINE = new RegExp(String.raw`[.?!)][^\S\n]+(${SOLUTION_NAMES})(?:\s*\d{1,3}\b|\s*[:–—-])`, "giu");
const STATEMENT_CHARS = 12_000;

type Head = { at: number; n: number; label: string };
const lineHeads = (text: string, re: RegExp): Head[] =>
  [...text.matchAll(re)].map((m) => ({ at: m.index!, n: Number(m[2]), label: m[0].replace(/^[ \t>#*_-]+/, "").replace(/[*_]+/g, "").trim().slice(0, 120) }));

/** Le mot d'un titre, sans casse ni pluriel : « Exercises » et « exercise » se valent. */
const headingWord = (w: string) => w.toLowerCase().replace(/s$/, "");
/**
 * Un titre trouvé en milieu de ligne en est un s'il ouvre la ligne, ou s'il est capitalisé juste après une fin de
 * phrase, un nombre ou une formule (« …66 characters? Exercise 2 », « Chapter 1 Exercise 1 »). Une référence suit
 * un mot (« as in Exercise 1 », « see Problem 3 », « l'exercice 4 ») ou une parenthèse (« (Exercice 4 de la série 2) ») :
 * elle ne coupe rien.
 */
function opensHeading(text: string, at: number, word: string): boolean {
  const from = Math.max(0, at - 16);
  const before = text.slice(from, at);
  const nl = before.lastIndexOf("\n");
  const lineStart = nl >= 0 ? before.slice(nl + 1) : from === 0 ? before : null;
  if (lineStart !== null && /^[ \t>#*_-]*$/.test(lineStart)) return true;
  return /^\p{Lu}/u.test(word) && /[.?!:;\d)\]}$][^\S\n]*$/u.test(before);
}

/**
 * Les titres d'une famille. En tête de ligne, ils font foi. En milieu de ligne (PDF sans retours), seuls comptent
 * ceux qui ouvrent un titre (`opensHeading`), d'un même mot, en suite 1, 2, 3… ; un numéro déjà vu ensuite (corrigé
 * recopié en fin de feuille) est gardé pour clore la partie en cours (`partsAt`). Cette suite ne remplace les titres
 * de ligne que si elle va plus loin qu'eux.
 */
function headsOf(text: string, family: HeadingFamily): Head[] {
  const lines = lineHeads(text, family.line);
  const inline: Head[] = [];
  let count = 0;
  let word = "";
  for (const m of text.matchAll(family.inline)) {
    const n = Number(m[2]);
    if ((word && headingWord(m[1]) !== word) || !opensHeading(text, m.index!, m[1])) continue;
    if (n !== count + 1 && n > count) continue;
    if (n === count + 1) {
      count = n;
      word = headingWord(m[1]);
    }
    inline.push({ at: m.index!, n, label: `${m[1]} ${n}` });
  }
  return count > new Set(lines.map((h) => h.n)).size ? inline : lines;
}

/**
 * Découpe une feuille en exercices numérotés : sur les titres « Exercice / Problème / Aufgabe n », sinon
 * sur « Question n ». Sans titre : un seul exercice.
 */
export function splitExercises(text: string): Part[] {
  const exercises = headsOf(text, EXERCISE_HEADING);
  const heads = exercises.length ? exercises : lineHeads(text, QUESTION_HEADING);
  if (!heads.length) return text.trim() ? [{ n: 1, label: "Exercise 1", text: text.trim() }] : [];
  return partsAt(text, heads);
}

/**
 * Découpe un document de corrigé, sur la famille de titres qui couvre le plus de numéros de la feuille
 * (`expected`) : titres de corrigé (« Solution n », « Corrigé n »), d'exercice, ou de question. Une famille dont
 * un numéro revient (« Réponse 1, Réponse 2 » repris sous chaque exercice : des sous-réponses) passe après une
 * autre qui couvre autant ; à égalité, les titres de corrigé l'emportent sur des énoncés recopiés. Un « Answer 2 »
 * isolé ne redécoupe donc pas un corrigé rangé par exercice. Sans titre utile : rien, pour que le corrigé entier
 * ne soit jamais apparié par numéro à un seul exercice (il livrerait ceux de tous les autres, D7).
 */
export function splitSolutions(text: string, expected?: readonly number[]): Part[] {
  const want = expected ? new Set(expected) : null;
  const rank = (heads: Head[]) => {
    const distinct = new Set(heads.map((h) => h.n));
    const covered = want ? [...distinct].filter((n) => want.has(n)).length : distinct.size;
    return covered - (distinct.size < heads.length ? 0.5 : 0);
  };
  const best = [headsOf(text, NUMBERED_SOLUTION), headsOf(text, EXERCISE_HEADING), lineHeads(text, QUESTION_HEADING)]
    .reduce((a, b) => (rank(b) > rank(a) ? b : a));
  return rank(best) > 0 ? partsAt(text, best) : [];
}

/**
 * Le texte de chaque titre jusqu'au suivant. Un numéro déjà vu (corrigé recopié en fin de feuille, rappel)
 * clôt la partie en cours et son texte n'appartient à aucune.
 */
function partsAt(text: string, heads: Head[]): Part[] {
  const seen = new Set<number>();
  const parts: Part[] = [];
  heads.forEach((h, i) => {
    if (seen.has(h.n)) return;
    seen.add(h.n);
    parts.push({ n: h.n, label: h.label, text: text.slice(h.at, heads[i + 1]?.at).trim() });
  });
  return parts;
}

/** Début d'une solution intégrée en milieu de ligne (mot de corrigé capitalisé, `SOLUTION_INLINE`). */
function inlineSolutionAt(text: string): number | undefined {
  for (const m of text.matchAll(SOLUTION_INLINE)) if (/^\p{Lu}/u.test(m[1])) return m.index! + m[0].search(/\p{L}/u);
  return undefined;
}

/** L'énoncé seul : coupé à la première ligne, ou fin de phrase, qui ouvre une solution. */
export function stripInlineSolution(text: string): string {
  const at = [SOLUTION_LINE.exec(text)?.index, SOLUTION_HEADING.exec(text)?.index, inlineSolutionAt(text)].filter((x): x is number => x !== undefined);
  return (at.length ? text.slice(0, Math.min(...at)) : text).trim();
}

// ── Garde D7 ─────────────────────────────────────────────────────────────────

const words = (s: string) => normalize(s).match(/[\p{L}\p{N}]+/gu) ?? [];
const NUMBER = /\d+(?:[.,]\d+)?/g;
const shingles = (ws: string[], k = 5) => new Set(ws.length < k ? [] : ws.slice(0, ws.length - k + 1).map((_, i) => ws.slice(i, i + k).join(" ")));
/** Nombres assez distinctifs pour signer un résultat partout où ils paraissent : deux chiffres ou plus, ou une décimale. */
const distinctiveNumbers = (s: string) => new Set((s.match(NUMBER) ?? []).map((x) => x.replace(",", ".")).filter((x) => x.replace(/\D/g, "").length >= 2 || x.includes(".")));
/** Formule ramenée à ses symboles : « n p (1 − p) », « $np(1-p)$ » et « n \cdot p \cdot (1-p) » se confondent. */
const formula = (s: string) => s.toLowerCase()
  .replace(/\\d?frac\{([^{}]*)\}\{([^{}]*)\}/g, "($1)/($2)")
  .replace(/\\(?:left|right|cdot|times|,|;|!|quad|displaystyle)/g, "")
  .replace(/[−–]/g, "-").replace(/[\s${}*\\]/g, "").replace(/(\d),(\d)/g, "$1.$2");
/** Ce qui suit un signe égal (ou ≈) jusqu'au prochain séparateur : les résultats posés par un texte. */
function results(text: string): string[] {
  const out: string[] = [];
  for (const line of text.replace(/(\d),(\d)/g, "$1.$2").split("\n")) {
    const segs = line.split(/=|≈|\\approx/);
    for (const seg of segs.slice(1)) {
      const v = seg.split(/[,;\n]|\.(?:\s|$)|\s(?:car|since|because|donc|so|et|and|où|where|soit|i\.e\.)\s/i)[0];
      const f = formula(v).replace(/[.:]+$/, "");
      if (f) out.push(f);
    }
  }
  return out;
}
/** Ce qui annonce une valeur : « = », « vaut », « égale à », « is », « gives »… (mots entiers, accents compris). */
const RESULT_CUE = String.raw`(?:=|≈|(?<!\p{L})(?:vaut|valent|[ée]ga(?:le?|ux|les)(?:\s+[àa])?|equals?|is|are|est|sont|donne|gives?|obtient|trouve|r[ée]sultat\s*:?|result\s*:?)(?!\p{L}))`;
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Retire d'un texte destiné à l'assistant toute ligne qui reprend le corrigé `solution` :
 * - une suite de 5 mots du corrigé absente de l'énoncé ;
 * - un nombre distinctif du corrigé (deux chiffres, une décimale) absent de l'énoncé ;
 * - un résultat posé par le corrigé (ce qui suit un « = » : « x = 3 », « P = 1/6 », « np(1-p) ») absent
 *   de l'énoncé, quand la ligne l'annonce (« = 3 », « vaut 3 », « is 1/6 ») ou, pour une formule, le contient.
 * Sans corrigé : texte inchangé. Rend aussi le nombre de lignes retirées.
 */
export function guardText(text: string, solution: string | null, statement: string): { text: string; removed: number } {
  if (!solution?.trim()) return { text, removed: 0 };
  const known = shingles(words(statement));
  const secret = [...shingles(words(solution))].filter((s) => !known.has(s));
  const statementNumbers = distinctiveNumbers(statement);
  const secretNumbers = [...distinctiveNumbers(solution)].filter((x) => !statementNumbers.has(x));
  const given = new Set(results(statement));
  const statementFormula = formula(statement);
  const posed = [...new Set(results(solution))].filter((v) => !given.has(v));
  const numeric = posed.filter((v) => /^-?\(?\d+(?:\.\d+)?\)?(?:\/\(?\d+(?:\.\d+)?\)?)?$/.test(v)).map((v) => v.replace(/[()]/g, ""));
  // Une formule : courte, avec un opérateur, sans mot (« np(1-p) », « 2^n-1 », pas une phrase recollée).
  const symbolic = posed.filter((v) => v.length >= 3 && v.length <= 40 && /\p{L}/u.test(v) && /[-+/^()\d]/.test(v) && !/\p{L}{6,}/u.test(v) && !statementFormula.includes(v));
  // Le nombre entier, pas le début d'un autre (« 3 » n'annonce pas « 3.5 », « 31 » ni « 3/4 ») ; un point final est permis.
  const announced = numeric.map((v) => new RegExp(`${RESULT_CUE}\\s*\\$?\\s*\\(?\\s*${v.split("/").map(escapeRe).join("\\s*/\\s*")}(?![\\d/]|[.,]\\d)`, "iu"));
  let removed = 0;
  const kept = text.split("\n").filter((line) => {
    const lineShingles = shingles(words(line));
    const lineNumbers = distinctiveNumbers(line);
    const plain = line.replace(/(\d),(\d)/g, "$1.$2").replace(/\\d?frac\{(\d+)\}\{(\d+)\}/g, "$1/$2");
    const leaks = secret.some((s) => lineShingles.has(s)) || secretNumbers.some((x) => lineNumbers.has(x))
      || announced.some((re) => re.test(plain)) || symbolic.some((v) => formula(line).includes(v));
    if (leaks) removed++;
    return !leaks;
  });
  return { text: kept.join("\n"), removed };
}

// ── Feuilles et corrigés ─────────────────────────────────────────────────────

async function sources(): Promise<Source[]> {
  await q.ensureTable("sources");
  const rows = await q.all<{ id: number; title: string | null; type: string; path: string }>(`SELECT id, title, type, path FROM sources ORDER BY id`);
  return rows.map((r) => ({ id: Number(r.id), title: r.title || r.path.split("/").pop() || `#${r.id}`, type: r.type, path: r.path }));
}

async function textOf(id: number): Promise<string> {
  await q.ensureTable("items");
  return (await q.all<{ text: string | null }>(`SELECT text FROM items WHERE source_id = ? ORDER BY id`, id)).map((r) => r.text ?? "").join("\n");
}

/** Corrigé : un mot de corrigé dans le nom (lib/exam-names), ou « sol » / « soln » isolé (« serie3_sol.pdf », « pnp_w_soln.pdf »). */
export const isSolution = (s: { title: string; path: string }) => isSolutionName(`${s.title} ${s.path}`) || /(?:^|[^\p{L}])sol(?:ns?|s)?(?:[^\p{L}]|$)/iu.test(`${s.title} ${s.path}`);

/**
 * Le corrigé d'une feuille d'exercices (D7) : il reste sur Cortex jusqu'à reveal_solution, donc hors de
 * tout ce que l'assistant lit directement (recherche dans le cours, extraits).
 */
export const isSheetSolution = (s: { type: string; title: string; path: string }) => SHEET_TYPES.has(s.type) && isSolution(s);

/** Le nom d'un document : son titre et son nom de fichier (pas ses dossiers : « fiches/serie3.pdf » reste une série). */
const nameOf = (s: { title: string; path: string }) => `${s.title} ${s.path.split("/").pop() ?? ""}`;

/** Nombre d'énoncés numérotés d'un texte : titres « Exercice n / Problem n / Aufgabe n », sinon « Question n ». */
export function statementCount(text: string): number {
  const distinct = (heads: Head[]) => new Set(heads.map((h) => h.n)).size;
  return Math.max(distinct(headsOf(text, EXERCISE_HEADING)), distinct(lineHeads(text, QUESTION_HEADING)), distinct(headsOf(text, QUESTION_FAMILY)));
}

/**
 * Une SÉRIE d'exercices (la notion de la méthode : point du semestre, préparateur) : un document d'énoncés
 * numérotés. Le type stocké n'y suffit pas : `exercise` est le type fourre-tout d'un document inconnu à
 * l'ingestion (il dit « matière à exercices » à la génération, qui le garde tel quel), et le motif de nom
 * « exercise » range en `serie` des pages comme « exercise-svm-boundary.html ». Donc :
 * - jamais un corrigé, ni un support d'étude d'après son nom (fiche, checklist, visualisation, résumé…) ;
 * - un document rangé comme série (dossier séries, catégorie déclarée par l'assistant) en PDF ou en texte en
 *   est une, même quand l'extraction a perdu ses titres ;
 * - un document de type inconnu, ou une page web (une page d'exercice interactive, un corrigé pas à pas), n'en
 *   est une qu'avec au moins deux énoncés numérotés.
 * Reclassement à la lecture : rien n'est réécrit en base, la règle s'applique aussi aux cours déjà ingérés.
 */
export function isExerciseSheet(s: { type: string; title: string; path: string }, text: string): boolean {
  if (!SHEET_TYPES.has(s.type) || isSolution(s) || isStudyAidName(nameOf(s))) return false;
  if (s.type === "serie" && !isWebPage(s)) return true;
  return statementCount(text) >= 2;
}

const isWebPage = (s: { path: string }) => /\.html?$/i.test(s.path);
/** Faut-il lire le texte pour trancher (`isExerciseSheet`) ? */
const needsText = (s: { type: string; title: string; path: string }) =>
  SHEET_TYPES.has(s.type) && !isSolution(s) && !isStudyAidName(nameOf(s)) && !(s.type === "serie" && !isWebPage(s));

const listing = (xs: SheetRef[]) => xs.slice(0, 20).map((s) => `#${s.id} ${s.title}`).join("; ");
/** Les mots d'un nom de fichier sans son extension (une extension commence par une lettre : « Serie 3.12 » garde son 12). */
const nameWords = (name: string) => words(name.replace(/\.[a-z][a-z0-9]{1,3}$/i, ""));
/** Nom d'une feuille sans extension, chemin ni mots de corrigé : « serie 3 2026 » pour « series/Serie3_2026_corrige.pdf ». */
const stem = (s: Source) => nameWords(s.title).filter((w) => !isSolutionName(w) && !/^sol(?:ns?|s)?$/.test(w)).join(" ");

/** La feuille (un énoncé) désignée par son numéro ou un morceau de son titre ou de son nom de fichier. */
function findSheet(ref: string | number, all: Source[]): Source {
  const r = String(ref).trim().replace(/^#/, "");
  const byId = /^\d+$/.test(r) ? all.find((x) => x.id === Number(r)) : undefined;
  const needle = normalize(String(ref).trim());
  // Par mots aussi : le titre donné par l'assistant (« Serie 1 thermo ») pour le fichier rangé (« Serie_1_thermo.md »).
  const asWords = (x: string) => ` ${nameWords(x).join(" ")} `;
  const wordNeedle = asWords(String(ref));
  const byWords = (x: string) => wordNeedle.trim() !== "" && asWords(x).includes(wordNeedle);
  const hits = byId ? [byId] : all.filter((s) => normalize(s.title).includes(needle) || normalize(s.path).includes(needle) || byWords(s.title) || byWords(s.path.split("/").pop() ?? ""));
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

/**
 * Un exercice pour le serveur. `solution` : son corrigé officiel apparié (même numéro ; tout le corrigé pour une
 * feuille d'un seul exercice), le seul qui puisse être révélé. `guardAgainst` : ce contre quoi filtrer les
 * sorties — le corrigé apparié, sinon le corrigé entier de la feuille (un corrigé sans titres d'exercices protège
 * quand même chaque exercice).
 */
export type ServerExercise = { n: number; label: string; statement: string; solution: string | null; guardAgainst: string | null };
type LoadedSheet = { sheet: Source; parts: ServerExercise[] };

/** LE chargement d'une feuille : énoncés découpés et coupés, corrigé apparié par exercice. */
async function loadSheet(sheetRef: string | number): Promise<LoadedSheet> {
  const all = await sources();
  const sheet = findSheet(sheetRef, all);
  const parts = splitExercises(await textOf(sheet.id));
  if (!parts.length) throw new ExerciseError(409, `#${sheet.id} ${sheet.title} has no extracted text yet (still being indexed, or a scan without text).`);
  const sol = solutionOf(sheet, all);
  const solText = sol ? await textOf(sol.id) : "";
  const whole = solText.trim() || null;
  const solParts = parts.length > 1 ? splitSolutions(solText, parts.map((p) => p.n)) : [];
  return {
    sheet,
    parts: parts.map((p) => {
      // Feuille d'un seul exercice : tout son corrigé, même sans titre ou découpé en « Solution 1 / Solution 2 » (ses parties).
      const solution = parts.length === 1 ? whole : (solParts.find((s) => s.n === p.n)?.text ?? null);
      return { n: p.n, label: p.label, statement: stripInlineSolution(p.text), solution, guardAgainst: solution ?? whole };
    }),
  };
}

async function loadExercise(sheetRef: string | number, n: number): Promise<{ sheet: Source; parts: ServerExercise[]; ex: ServerExercise }> {
  const l = await loadSheet(sheetRef);
  const ex = l.parts.find((p) => p.n === n);
  if (!ex) throw new ExerciseError(404, `#${l.sheet.id} has no exercise ${n}. Exercises: ${l.parts.map((p) => p.n).join(", ")}.`);
  return { ...l, ex };
}

const ref = (s: Source): SheetRef => ({ id: s.id, title: s.title, type: s.type });

/** L'énoncé de l'exercice n, sans corrigé (coupé avant toute solution intégrée ; un corrigé n'est jamais une feuille). */
export async function getExercise(sheetRef: string | number, n: number): Promise<ExerciseView> {
  const l = await loadExercise(sheetRef, n);
  return { sheet: ref(l.sheet), n, label: l.ex.label, statement: l.ex.statement.slice(0, STATEMENT_CHARS), exercises: l.parts.map((p) => p.n), has_solution: !!l.ex.solution };
}

/** Énoncé et corrigé d'un exercice, pour le serveur seulement (indices, correction, schémas) : jamais rendu tel quel. */
export async function exerciseForServer(sheetRef: string | number, n: number): Promise<{ sheet: SheetRef } & ServerExercise> {
  const l = await loadExercise(sheetRef, n);
  return { sheet: ref(l.sheet), ...l.ex };
}

/** Toute une feuille pour le serveur (préparateur, B16). */
export async function sheetForServer(sheetRef: string | number): Promise<{ sheet: SheetRef; parts: ServerExercise[] }> {
  const l = await loadSheet(sheetRef);
  return { sheet: ref(l.sheet), parts: l.parts };
}

/**
 * Une SÉRIE du cours et les numéros de ses exercices (sans texte), pour désigner une feuille entière
 * (prepare_series) : une fiche, une visualisation ou une checklist est refusée (`isExerciseSheet`).
 */
export async function sheetOf(sheetRef: string | number): Promise<{ sheet: SheetRef; exercises: number[] }> {
  const l = await loadSheet(sheetRef);
  if (!isExerciseSheet(l.sheet, await textOf(l.sheet.id))) {
    throw new ExerciseError(400, `#${l.sheet.id} ${l.sheet.title} is not an exercise sheet (numbered exercises to solve): notes, summaries, checklists and visualisations are not prepared. Sheets: ${listing(await listSheets()) || "none"}.`);
  }
  return { sheet: ref(l.sheet), exercises: l.parts.map((p) => p.n) };
}

/** Les séries d'exercices du cours (`isExerciseSheet`) ; le texte n'est lu, en une requête, que pour les documents qui en ont besoin. */
export async function listSheets(): Promise<SheetRef[]> {
  const all = await sources();
  const ids = all.filter(needsText).map((s) => s.id);
  const texts = new Map<number, string>();
  if (ids.length) {
    await q.ensureTable("items");
    const rows = await q.all<{ source_id: number; text: string | null }>(`SELECT source_id, text FROM items WHERE source_id IN (${ids.map(() => "?").join(",")}) ORDER BY id`, ...ids);
    for (const r of rows) texts.set(Number(r.source_id), `${texts.get(Number(r.source_id)) ?? ""}${r.text ?? ""}\n`);
  }
  return all.filter((s) => isExerciseSheet(s, texts.get(s.id) ?? "")).map(ref);
}

// ── Tentatives ───────────────────────────────────────────────────────────────

/** Une réponse se garde entière, à la longueur que check_answer accepte. */
const MAX_ANSWER_CHARS = FIELD_LIMITS.answer;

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
export async function revealSolution(sheetRef: string | number, n: number): Promise<{ sheet: SheetRef; n: number; statement: string; solution: string; last_attempt: string | null }> {
  const l = await loadExercise(sheetRef, n);
  const before = await attemptsOf(l.sheet.id, n);
  if (!before.some((a) => a.kind !== "revealed")) {
    throw new ExerciseError(409, `No attempt recorded yet for exercise ${n} of #${l.sheet.id}: the solution is shown only after the student has tried (send their work with get_hint's attempt, or grade it with check_answer).`);
  }
  if (!l.ex.solution) throw new ExerciseError(404, `Cortex has no official solution for exercise ${n} of #${l.sheet.id} ${l.sheet.title}: upload it (request_upload) to enable the solution.`);
  await recordAttempt(l.sheet.id, n, { kind: "revealed", verdict: "wrong" });
  const last = [...before].reverse().find((a) => a.answer)?.answer ?? null;
  return { sheet: ref(l.sheet), n, statement: l.ex.statement.slice(0, STATEMENT_CHARS), solution: l.ex.solution.slice(0, STATEMENT_CHARS), last_attempt: last };
}

type Graded = { verdict: string; feedback: string; correct_solution: string; criteria: Array<{ label: string; achieved: boolean; justification: string }> };

/**
 * Correction d'un exercice de feuille (check_answer avec `sheet`, worker lib/check-job) : la tentative
 * est notée, et tant que le corrigé n'est pas révélé la solution est retenue, feedback et critères filtrés
 * contre le corrigé officiel ET la solution que le correcteur a lui-même écrite (un corrigé mal apparié ne
 * laisse pas passer la vraie réponse). Une erreur jugée rend son entrée de journal.
 */
export async function judgedAttempt<R extends Graded>(ex: { sheet: SheetRef } & ServerExercise, answer: string, r: R): Promise<R & { solution_withheld: boolean; journal_entry: string | null }> {
  const revealed = (await attemptsOf(ex.sheet.id, ex.n)).some((a) => a.kind === "revealed");
  await recordAttempt(ex.sheet.id, ex.n, { kind: "check", verdict: r.verdict, answer });
  const against = [ex.guardAgainst, r.correct_solution].filter((s) => s?.trim()).join("\n") || null;
  const clean = (s: string) => (revealed ? s : guardText(s, against, ex.statement).text.trim());
  const criteria = r.criteria.map((c) => ({ ...c, label: clean(c.label) || "—", justification: clean(c.justification) || "—" }));
  const feedback = clean(r.feedback);
  const missed = criteria.filter((c) => !c.achieved).map((c) => c.label).join(" ; ");
  const journal_entry = r.verdict === "correct" ? null : journalEntry({
    day: today(), sheet: ex.sheet, n: ex.n, wrote: answer, expected: revealed ? r.correct_solution : null, rule: feedback || missed,
  });
  return { ...r, feedback, criteria, correct_solution: revealed ? r.correct_solution : "", solution_withheld: !revealed, journal_entry };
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
