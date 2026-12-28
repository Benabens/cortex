/**
 * ÉPREUVES D'UN COURS : une épreuve = une session d'examen, quel que soit le nombre de fichiers qui la
 * portent (27/12/2026, « ce qui tombe », lot 1). Module pur : aucune base, aucun modèle.
 *
 * Avant : `pickEnonces` gardait UN fichier par (genre, année, numéro). Deux examens différents de la même
 * année (« Final 2024 b » et « Final 2024 c ») n'en faisaient qu'un, un examen blanc de la même année
 * prenait la place du final, et deux versions d'un même examen n'étaient reconnues que si elles
 * tombaient par hasard dans la même case. Désormais, dans une même case (genre, blanc ou non, année,
 * numéro), deux énoncés sont la même épreuve quand leurs textes se recouvrent (versions, retranscriptions) ;
 * deux textes différents restent deux épreuves, même le même jour. Un corrigé rejoint son énoncé (même
 * radical de nom, sinon le texte), un fichier sans texte suit l'ancienne règle de la case.
 *
 * L'année est celle de la page de garde quand le code y lit une date (« Final 2021 » daté du 18.01.2022),
 * sinon celle du nom. Le prof d'une épreuve vient de la page de garde (lue par l'indexation, voir
 * lib/exam-index) ; ici, le repli sans modèle : un enseignant du cours nommé dans le nom de fichier ou sur
 * la page de garde d'une des versions. Jamais un nom deviné.
 */
import { examKind, examNumber, isSolutionName, stemOf } from "@/lib/exam-names";
import { tokenize } from "@/lib/text";

/** Une annale du corpus, avec le texte de ses pages (page 1 en tête). */
export type SessionSource = { path: string; title: string; year: number | null; kind?: string | null; pages: string[] };

export type ExamSession = {
  /** Clé stable : le chemin du fichier qui la représente. */
  key: string;
  kind: "final" | "midterm";
  /** Examen blanc (entraînement) : à part, hors comptes. */
  mock: boolean;
  /** Date lue par le code sur la page de garde (AAAA-MM-JJ), sinon null. */
  date: string | null;
  /** Année de la date de page de garde, sinon celle du nom. */
  year: number | null;
  /** Le fichier indexé : un énoncé (PDF d'abord, celui qui nomme un prof du cours d'abord), un corrigé s'il est seul. */
  rep: SessionSource;
  /** Tous les énoncés de l'épreuve (versions, retranscriptions), le représentant compris. */
  versions: SessionSource[];
  solutions: SessionSource[];
  /** Enseignants du cours nommés dans le nom ou sur la page de garde d'un des énoncés (corrigés exclus). */
  teachers: string[];
  /** Les mêmes, pour chaque énoncé (par chemin) : le repli du fichier indexé, et ce que disent les autres versions. */
  teachersByPath: Record<string, string[]>;
};

// ---------------- Blancs ----------------

/**
 * Examen blanc, d'entraînement, d'essai, en plusieurs langues : dans le nom, ou dans la zone de titre de la
 * page de garde. Le mot seul (« blanc », « practice ») ne suffit pas : « laisser la case en blanc ».
 */
const MOCK = /(?<![a-z])(?:(?:examens?|exams?|tests?|partiels?|bacs?|epreuves?|finals?|midterms?|devoirs?)[- ](?:blancs?|d-?entrainement|d-?essai|de-?pratique)|(?:mock|practice|sample|trial|dummy|specimen)[- ](?:exams?|examinations?|tests?|papers?|finals?|midterms?)|probe-?(?:klausur|prufung|pruefung)(?:en)?|esam[ei][- ]di[- ]prova|simulacr[oi][- ]d[ei][- ]exam\w*|proef-?(?:examen|tentamen)s?|simulations?[- ]d-?examens?)(?![a-z])/;

const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[_'’‐-―−]/g, "-");

export function isMockName(s: string): boolean {
  return MOCK.test(fold(s).replace(/\s+/g, " "));
}

/** Les 5 premières lignes non vides de la page de garde, 400 caractères au plus. */
function titleZone(cover: string): string {
  return cover.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(0, 5).join(" ").slice(0, 400);
}

// ---------------- Date de page de garde ----------------

const MONTHS: Record<string, number> = {
  janvier: 1, fevrier: 2, mars: 3, avril: 4, mai: 5, juin: 6, juillet: 7, aout: 8, septembre: 9, octobre: 10, novembre: 11, decembre: 12,
  january: 1, february: 2, march: 3, april: 4, may: 5, june: 6, july: 7, august: 8, september: 9, october: 10, november: 11, december: 12,
  januar: 1, februar: 2, marz: 3, juni: 6, juli: 7, oktober: 10, dezember: 12,
  gennaio: 1, febbraio: 2, marzo: 3, aprile: 4, maggio: 5, giugno: 6, luglio: 7, agosto: 8, settembre: 9, ottobre: 10, dicembre: 12,
  enero: 1, febrero: 2, abril: 4, mayo: 5, junio: 6, julio: 7, septiembre: 9, octubre: 10, noviembre: 11, diciembre: 12,
};
/** Mois abrégés (« janv. », « Feb », « Sept. ») : les quatre premières lettres au plus, point facultatif. */
const ABBR: Record<string, number> = {
  janv: 1, jan: 1, fevr: 2, fev: 2, feb: 2, febr: 2, avr: 4, apr: 4, juil: 7, jul: 7, aug: 8, sept: 9, sep: 9, oct: 10, nov: 11, dec: 12, dez: 12, mrz: 3, mar: 3,
};
const monthOf = (w: string) => MONTHS[w] ?? ABBR[w];
const MONTH_RE = [...Object.keys(MONTHS), ...Object.keys(ABBR)].sort((a, b) => b.length - a.length).join("|");
/** Une date qui n'est pas celle de l'épreuve : version, impression, mise à jour du document. */
const NOT_EXAM_DATE = /(?<![a-z])(?:version|imprime|printed|print|revis|mis a jour|mise a jour|updated|update|last modified|stand|generated|genere|compiled)\W{0,12}(?:\w+\W{1,3}){0,2}$/;

function iso(y: number, m: number, d: number): string | null {
  if (y < 1990 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** Une date AAAA-MM-JJ valide, ou null (l'indexation la rend telle que le modèle l'a lue). */
export function validDate(x: unknown): string | null {
  const m = typeof x === "string" ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(x.trim()) : null;
  return m ? iso(+m[1], +m[2], +m[3]) : null;
}

/**
 * La date de l'épreuve sur sa page de garde (ses 1 200 premiers caractères) : « 18.01.2022 », « 18/01/2022 »,
 * « 2022-01-18 », « 18 janvier 2022 », « 18 janv. 2022 », « January 18, 2022 », « 18. Januar 2022 »… : la première
 * qui n'est pas une date de version, d'impression ou de mise à jour ; null sinon. Jour avant mois pour les dates
 * chiffrées (l'année, seule utilisée pour compter, ne dépend pas de cet ordre).
 */
export function coverDate(cover: string): string | null {
  const t = fold(cover.slice(0, 1200));
  const found: { at: number; date: string }[] = [];
  const add = (m: RegExpExecArray, d: string | null) => { if (d && !NOT_EXAM_DATE.test(t.slice(Math.max(0, m.index - 40), m.index))) found.push({ at: m.index, date: d }); };
  for (const m of t.matchAll(/(?<!\d)(\d{4})-(\d{1,2})-(\d{1,2})(?!\d)/g)) add(m, iso(+m[1], +m[2], +m[3]));
  for (const m of t.matchAll(/(?<!\d)(\d{1,2})[./](\d{1,2})[./](\d{4})(?!\d)/g)) {
    const [a, b, y] = [+m[1], +m[2], +m[3]];
    add(m, a > 12 ? iso(y, b, a) : b > 12 ? iso(y, a, b) : iso(y, b, a));
  }
  for (const m of t.matchAll(new RegExp(`(?<!\\d)(\\d{1,2})(?:er|st|nd|rd|th)?\\.?\\s+(${MONTH_RE})\\.?\\s+(\\d{4})(?!\\d)`, "g"))) add(m, iso(+m[3], monthOf(m[2]), +m[1]));
  for (const m of t.matchAll(new RegExp(`(?<![a-z])(${MONTH_RE})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})(?!\\d)`, "g"))) add(m, iso(+m[3], monthOf(m[1]), +m[2]));
  return found.sort((a, b) => a.at - b.at)[0]?.date ?? null;
}

/** Un tableau rangé en JSON (enseignants, fichiers d'une épreuve) ; [] si absent ou illisible. */
export function jsonArray(json: string | null | undefined): unknown[] {
  try { const v = JSON.parse(json ?? "[]"); return Array.isArray(v) ? v : []; } catch { return []; }
}

// ---------------- Enseignants ----------------

const TITLES = new Set(["prof", "professeur", "professeure", "professor", "pr", "dr", "docteur", "doctor", "mme", "mr", "mrs", "ms", "m", "madame", "monsieur", "herr", "frau", "enseignant", "enseignante", "teacher", "lecturer"]);

/** Les mots d'un nom, sans titre ni initiale : « Prof. C. Martin » → [martin]. */
function nameWords(name: string): string[] {
  return tokenize(name, 1).filter((w) => w.length > 1 && !TITLES.has(w) && !/^\d+$/.test(w));
}

/**
 * Même personne : sans accents, sans titre ni initiales, même nom de famille et prénoms compatibles
 * (« C. Martin » = « Claire Martin » ; « Martin Dupont » ≠ « Claire Martin »).
 */
export function sameTeacher(a: string, b: string): boolean {
  const x = nameWords(a), y = nameWords(b);
  if (!x.length || !y.length) return false;
  // Le nom de famille (dernier mot) doit être le même ; les prénoms écrits en entier des deux côtés aussi.
  // « Prof. Martin » ≠ « Martin Hairer » (Martin y est le prénom).
  if (x[x.length - 1] !== y[y.length - 1]) return false;
  const fx = x.slice(0, -1), fy = y.slice(0, -1);
  return !fx.length || !fy.length || fx.some((w) => fy.includes(w));
}

/** Une liste de noms sans doublon (même personne gardée une fois, sous sa première écriture). */
export function uniqueTeachers(names: string[]): string[] {
  const out: string[] = [];
  for (const n of names.map((s) => s.trim()).filter(Boolean)) if (!out.some((o) => sameTeacher(o, n))) out.push(n.slice(0, 80));
  return out;
}

/** Les enseignants du cours dont le nom de famille (dernier mot, 3 lettres au moins) est écrit dans `text`. */
export function courseTeachersIn(text: string, courseTeachers: string[]): string[] {
  const words = new Set(tokenize(text.replace(/([a-z])([A-Z])/g, "$1 $2"), 1));
  return courseTeachers.filter((t) => { const w = nameWords(t); const last = w[w.length - 1]; return !!last && last.length >= 3 && words.has(last); });
}

// ---------------- Recouvrement de textes ----------------

const SHINGLE = 5;
/** Au-dessous, un texte est trop court pour être comparé (page de garde seule, scan sans texte). */
const MIN_SHINGLES = 30;

/** Les suites de 5 mots normalisés d'un texte (minuscules, sans accents). */
export function shingles(text: string): Set<string> {
  const w = tokenize(text, 1);
  const out = new Set<string>();
  for (let i = 0; i + SHINGLE <= w.length; i++) out.add(w.slice(i, i + SHINGLE).join(" "));
  return out;
}

/** Part du plus court des deux textes qui se retrouve dans l'autre (0 si l'un est trop court). */
export function overlap(a: Set<string>, b: Set<string>): number {
  if (a.size < MIN_SHINGLES || b.size < MIN_SHINGLES) return 0;
  const [small, big] = a.size <= b.size ? [a, b] : [b, a];
  let n = 0;
  for (const s of small) if (big.has(s)) n++;
  return n / small.size;
}

/** Deux énoncés d'une même case sont la même épreuve au-delà de cette part commune (versions, retranscriptions). */
const SAME_EXAM = 0.5;
/** Un exercice est repris à l'identique au-delà de cette part commune. */
const SAME_EXERCISE = 0.8;

// ---------------- Regroupement ----------------

type Row = SessionSource & { sol: boolean; kindN: "final" | "midterm"; mock: boolean; date: string | null; yearN: number | null; sh: Set<string> };

/**
 * Les épreuves d'une liste d'annales (dédoublonnée par chemin), triées par année croissante (sans année
 * en dernier). `courseTeachers` : les enseignants du cours, pour le repli « nom de fichier » et pour
 * préférer, entre deux versions, celle de son propre prof.
 */
export function groupSessions(sources: SessionSource[], courseTeachers: string[] = []): ExamSession[] {
  const rows: Row[] = sources.map((s) => {
    const cover = s.pages[0] ?? "";
    const date = coverDate(cover);
    const kindN = s.kind === "final" || s.kind === "midterm" ? s.kind : examKind(`${s.path} ${s.title}`) ?? "final";
    return {
      ...s, sol: isSolutionName(s.path) || isSolutionName(s.title), kindN,
      mock: isMockName(s.path) || isMockName(s.title) || isMockName(titleZone(cover)),
      date, yearN: date ? +date.slice(0, 4) : s.year, sh: shingles(s.pages.join("\n")),
    };
  });
  // Case : l'année du NOM d'abord (deux fichiers d'un même examen la partagent, même si un seul porte la date de
  // garde), celle de la date sinon. L'année de l'épreuve, elle, vient de la date (plus bas).
  const caseYear = (r: Row) => r.year ?? r.yearN;
  const caseOf = (r: Row) => `${r.kindN}|${r.mock ? "mock" : ""}|${caseYear(r) ?? "?"}|${examNumber(caseYear(r), r.title, r.path) ?? ""}`;
  // Énoncés : par case, puis par recouvrement de texte.
  const cases = new Map<string, Row[]>();
  for (const r of rows.filter((x) => !x.sol)) { const k = caseOf(r); if (!cases.has(k)) cases.set(k, []); cases.get(k)!.push(r); }
  // Une épreuve sans numéro rejoint l'unique épreuve numérotée de sa case (même genre, même année).
  for (const k of [...cases.keys()]) {
    if (!k.endsWith("|") || k.includes("|?|")) continue;
    const numbered = [...cases.keys()].filter((o) => o !== k && o.startsWith(k));
    if (numbered.length !== 1) continue;
    cases.get(numbered[0])!.push(...cases.get(k)!);
    cases.delete(k);
  }
  const groups: { rows: Row[]; sols: Row[]; caseKey: string }[] = [];
  for (const [k, list] of cases) {
    const local: Row[][] = [];
    const textless: Row[] = [];
    for (const r of list) {
      if (r.sh.size < MIN_SHINGLES) { textless.push(r); continue; }
      const g = local.find((grp) => grp.some((o) => overlap(o.sh, r.sh) >= SAME_EXAM));
      if (g) g.push(r); else local.push([r]);
    }
    // Sans texte comparable : l'ancienne règle de la case (une épreuve par case), sauf sans année (chacun la sienne).
    if (k.includes("|?|")) for (const r of textless) local.push([r]);
    else if (textless.length) { if (local.length) local[0].push(...textless); else local.push(textless); }
    for (const g of local) groups.push({ rows: g, sols: [], caseKey: k });
  }
  // Corrigés : même radical qu'un énoncé ; sinon l'énoncé (même genre) dont il reprend le texte ; sinon le plus
  // long radical d'énoncé qui commence le sien (« final-2020 » pour « Final 2020 solutions par X ») ; sinon le
  // texte le plus proche dans sa case ; sinon seul (un corrigé sans énoncé porte les seules questions connues).
  for (const s of rows.filter((x) => x.sol)) {
    const stem = stemOf(s.path);
    let g = groups.find((grp) => grp.rows.some((r) => stemOf(r.path) === stem));
    if (!g) {
      const best = groups.filter((grp) => grp.rows.some((r) => r.kindN === s.kindN && r.mock === s.mock))
        .map((grp) => ({ grp, o: Math.max(0, ...grp.rows.map((r) => overlap(r.sh, s.sh))) })).sort((a, b) => b.o - a.o)[0];
      if (best && best.o >= SAME_EXAM) g = best.grp;
    }
    if (!g) {
      const prefixed = groups.flatMap((grp) => grp.rows.map((r) => ({ grp, st: stemOf(r.path) }))).filter((x) => x.st && stem.startsWith(`${x.st}-`)).sort((a, b) => b.st.length - a.st.length)[0];
      g = prefixed?.grp;
    }
    if (!g) {
      const inCase = groups.filter((grp) => grp.caseKey === caseOf(s));
      const scored = inCase.map((grp) => ({ grp, o: Math.max(...grp.rows.map((r) => overlap(r.sh, s.sh))) })).sort((a, b) => b.o - a.o);
      g = scored.length === 1 ? scored[0].grp : scored.find((x) => x.o > 0.2)?.grp;
    }
    if (g) g.sols.push(s); else groups.push({ rows: [], sols: [s], caseKey: caseOf(s) });
  }
  const mine = (r: Row) => courseTeachersIn(`${r.path} ${r.title}`, courseTeachers).length > 0;
  const score = (r: Row) => (/\.pdf$/i.test(r.path) ? 2 : 0) + (mine(r) ? 1 : 0);
  const strip = ({ path, title, year, kind, pages }: Row): SessionSource => ({ path, title, year, kind, pages });
  const out: ExamSession[] = groups.map(({ rows: versions, sols }) => {
    const pool = versions.length ? versions : sols;
    const rep = [...pool].sort((a, b) => score(b) - score(a))[0];
    const all = [...versions, ...sols];
    // Les énoncés seulement : un corrigé porte souvent le nom de son auteur (assistant), pas celui du prof.
    const teachers = uniqueTeachers(versions.flatMap((r) => courseTeachersIn(`${r.path} ${r.title} ${(r.pages[0] ?? "").slice(0, 1200)}`, courseTeachers)));
    const date = all.map((r) => r.date).find(Boolean) ?? null;
    return {
      key: `s:${rep.path}`, kind: rep.kindN, mock: all.some((r) => r.mock), date, year: date ? +date.slice(0, 4) : rep.yearN,
      rep: strip(rep), versions: versions.map(strip), solutions: sols.map(strip), teachers,
      teachersByPath: Object.fromEntries(versions.map((r) => [r.path, courseTeachersIn(`${r.path} ${r.title} ${(r.pages[0] ?? "").slice(0, 1200)}`, courseTeachers)])),
    };
  });
  return out.sort((a, b) => (a.year == null ? 1 : 0) - (b.year == null ? 1 : 0) || (a.year ?? 0) - (b.year ?? 0) || a.rep.title.localeCompare(b.rep.title));
}

// ---------------- Exercices repris ----------------

/** Un morceau d'épreuve comparable : le texte d'un exercice (ses pages), avec son épreuve et sa page. */
export type ExerciseUnit = { session: string; page: number | null; text: string };

/**
 * Les exercices repris à l'identique d'une épreuve à l'autre (blancs compris), par le texte normalisé seul :
 * des groupes d'au moins deux morceaux d'épreuves DIFFÉRENTES dont le texte se recouvre à 80 % au moins.
 * Un morceau trop court (page de garde, consigne d'une ligne) n'est jamais comparé.
 */
export function findRepeats<U extends ExerciseUnit>(units: U[]): U[][] {
  const sh = units.map((u) => shingles(u.text));
  const parent = units.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  for (let i = 0; i < units.length; i++) {
    for (let j = i + 1; j < units.length; j++) {
      if (units[i].session === units[j].session) continue;
      if (overlap(sh[i], sh[j]) >= SAME_EXERCISE) parent[find(j)] = find(i);
    }
  }
  const groups = new Map<number, U[]>();
  units.forEach((u, i) => { const r = find(i); if (!groups.has(r)) groups.set(r, []); groups.get(r)!.push(u); });
  return [...groups.values()].filter((g) => new Set(g.map((u) => u.session)).size > 1);
}
