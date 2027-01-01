/**
 * NOMS D'ANNALES : un seul classifieur, multilingue, pour l'import de dossier (lib/import-folder),
 * l'ingestion des annales (lib/sources) et l'index des examens (lib/exam-index). Avant : trois
 * motifs FR/EN qui se contredisaient (« partiel » midterm au classement, final à l'ingestion), et
 * « Klausur_WS2023 », « Parcial_2023 », « exam1 » ou « Exams/2022.pdf » n'étaient pas des annales
 * (audit ingestion du 16/11/2026). Module pur, sans dépendance serveur.
 */

/**
 * Limite de mots en casse chameau, posée AVANT la mise en minuscules : minuscule puis majuscule
 * (« OrgaMachinesMidterm »), sigle puis mot (« CSMidterm »), chiffre puis mot (« 2024FinalExam »).
 * Elle sépare comme « - » : « OrgaMachinesMidterm2024 » → « orga-machines-midterm2024 ». Un nom tout en
 * majuscules ou tout en minuscules n'a aucune limite de ce genre et reste tel quel.
 */
const camelSplit = (s: string) => s.replace(/(\p{Ll})(\p{Lu})/gu, "$1-$2").replace(/(\p{Lu}+)(\p{Lu}\p{Ll})/gu, "$1-$2").replace(/(\d)(\p{Lu}\p{Ll})/gu, "$1-$2");

/**
 * Minuscules sans accents ; « _ », tirets typographiques (« – », « — », « − ») et limites de mots en casse
 * chameau comme séparateurs : « Prüfung_WS23 » → « prufung-ws23 », « MidTerm–2024 » → « mid-term-2024 ».
 */
const norm = (s: string) =>
  camelSplit(s.normalize("NFD").replace(/\p{M}/gu, "")).toLowerCase().replace(/[\u2010-\u2015\u2212]/g, "-").replace(/_/g, "-");

/** Un mot entier, mais collé à un chiffre accepté (« exam1 », « Final2023 »). */
const word = (alternatives: string) => new RegExp(`(?<![a-z])(?:${alternatives})(?![a-z])`);

// « Prelim » : le partiel de Cornell et d'autres universités américaines (audit 3, P1-9 : il était pris pour un final).
// Pas « preliminary » : des notes ou des résultats préliminaires ne sont pas une annale.
// Épreuve de milieu de semestre, dans les langues déjà gérées plus bas : « mi-semestre » (FR, + « mi-parcours »,
// « contrôle continu », « examen intermédiaire »), « intra » (Québec), « mid-semester » (EN), « Zwischenklausur » (DE),
// « esonero / prova intermedia / compitino » (IT), « tussentoets » (NL). Pas « semestre » seul ni « demi-semestre ».
// « intra » n'est un partiel qu'en fin de nom, collé à une année ou suivi d'un mot de saison / de corrigé : « intranet »,
// « intra-day », « intra-cellulaire » n'en sont pas.
const INTRA = "intras?(?=$|[.\\d]|[- ](?:\\d|ete|hiver|automne|[aeh]\\d{2}|solutions?|corrig|enonce|exam|sujet))";
// Mots qui disent « partiel » à eux seuls.
const MIDTERM_PLAIN = "mid[- ]?terms?|partiels?|parcial(?:es)?|quiz+e?s?|prelims?";
const MIDTERM_PLAIN_FOLDER = "mid[- ]?terms?|partiels?|prelims?";
const MIDSEM_STRONG = "mi[- ]?semestres?|examens?[- ]intermediaires?|zwischenklausur(?:en)?|zwischenpr(?:u|ue)fung(?:en)?|esoner[oi]|prov[ae][- ]intermedi[ae]|compitin[oi]|tussentoets(?:en)?";
// Mots ambigus (un rapport « de mi-parcours », le « contrôle continu » d'un règlement, « intra » dans un titre,
// « mid-sem-break ») : un partiel seulement avec une année ou un mot d'épreuve dans le nom.
const MIDSEM_WEAK = `mi[- ]?parcours|mi[- ]?sessions?|controles?[- ]continus?|${INTRA}|mid[- ]?sem(?:esters?)?`;
const MIDTERM_WORDS = `${MIDTERM_PLAIN}|${MIDSEM_STRONG}|${MIDSEM_WEAK}`;
const MIDTERM_PLAIN_RE = word(MIDTERM_PLAIN);
const MIDTERM_PLAIN_FOLDER_RE = word(MIDTERM_PLAIN_FOLDER);
const MIDSEM_STRONG_RE = word(MIDSEM_STRONG);
const MIDSEM_WEAK_RE = word(MIDSEM_WEAK);
/** Mot d'épreuve qui confirme un mot ambigu : « Mid Semester Exam », « examen-mi-session », « intra solutions ». */
const EXAM_WORD = word("exams?|examens?|examinations?|tests?|epreuves?|pr(?:u|ue)fung(?:en)?|klausur(?:en)?|enonces?|sujets?|corrige?s?|solutions?");
/** Document sur le semestre, pas une épreuve : « Rapport de mi-parcours 2024 », « Planning mi-semestre », « Règlement contrôle continu ». */
const MIDSEM_DOCUMENT = word("rapports?|reports?|bilans?|plannings?|modalites?|reglements?|calendriers?|horaires?|schedules?");

/** Le nom (ou le dossier) dit-il « partiel » ? Dans un dossier, un mot ambigu suffit (« annales/Intra/2024.pdf »). */
function hasMidterm(name: string, folder = false): boolean {
  if ((folder ? MIDTERM_PLAIN_FOLDER_RE : MIDTERM_PLAIN_RE).test(name)) return true;
  if (MIDSEM_DOCUMENT.test(name)) return false;
  if (MIDSEM_STRONG_RE.test(name)) return true;
  return MIDSEM_WEAK_RE.test(name) && (folder || examYear(name) != null || EXAM_WORD.test(name));
}
const FINAL = word("finals?");
/** Une annale sans année reste reconnue sur ces mots (« exam1 ») ; « final » seul exige une année. */
const STRONG = word("exams?|examens?|examinations?|klausur(?:en)?|pr(?:u|ue)fung(?:en)?|esam[ei]|tentamens?|past-?papers?");
// « Projet final » : le projet de fin de cours (« ProjetFinal2024 »), pas l'examen final.
const NOT_AN_EXAM = /(?<![a-z])(?:final-?(?:project|report|review|presentation|thesis|essay|version|draft)|projets?-?final)/;
/** Le nom dit que le fichier n'est pas une épreuve (« final-project », « ProjetFinal2024 »). */
export const isNotAnExamName = (rel: string): boolean => NOT_AN_EXAM.test(norm(rel).split("/").at(-1) ?? "");
/** Dossier d'annales : « Exams/2022.pdf ». */
const EXAM_FOLDER = word("exams?|examens?|annales?|past-?papers?|klausuren|pr(?:u|ue)fungen|esami|tentamens|finals|midterms");

/** Année d'une épreuve : 2023, ou une année courte de semestre (« WS23 », « Fall 23 », « HS-24 »). */
export function examYear(name: string): number | null {
  const f = norm(name);
  const full = f.match(/(?<!\d)(20\d{2})(?!\d)/);
  if (full) return +full[1];
  const short = f.match(/(?<![a-z])(?:ws|ss|hs|fs|fall|spring|autumn|winter|summer|sommer)[- ]?(\d{2})(?!\d)/);
  return short ? 2000 + +short[1] : null;
}

/** « Midterm », « partiel », « mi-semestre »… dans l'en-tête d'une épreuve. */
const MIDTERM_HEADER = /(?<![a-z])(?:midterm|mid-semester|partiel|mi-semestre|zwischenklausur|esonero)(?![a-z])/;
/** « Final », « finale », « Schlussprüfung » dans l'en-tête : le premier des deux mots trouvés décide. */
const FINAL_HEADER = /(?<![a-z])(?:final|finale|schlussprufung|endklausur)(?![a-z])/;

/** Zone de titre d'une épreuve : ses 5 premières lignes non vides, 400 caractères au plus (les consignes viennent après). */
const TITLE_LINES = 5;
const TITLE_CHARS = 400;

/**
 * Genre d'une épreuve que son nom ne dit pas (« test-blanc-octobre-2026 », « phys-201a-2020 »), lu dans sa zone de titre
 * seulement (pas dans les consignes, où « les questions du partiel… » ne dit rien du genre) : un mot de partiel en fait un
 * partiel, sauf si un mot de final vient avant (« Final exam … after the midterm ») ; sinon un final. Ne sert QUE quand
 * le nom ne tranche pas (`examKind` null) : le nom décide toujours d'abord.
 */
export function examKindFromHeader(text: string): "final" | "midterm" {
  return examKindInHeader(text) ?? "final";
}

/** Ce que la zone de titre dit du genre (`examKindFromHeader`), ou null si elle n'en dit rien (aucun mot de final ni de partiel). */
export function examKindInHeader(text: string): "final" | "midterm" | null {
  const title = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(0, TITLE_LINES).join("\n").slice(0, TITLE_CHARS);
  const head = title.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  const mid = head.search(MIDTERM_HEADER);
  const fin = head.search(FINAL_HEADER);
  if (mid < 0 && fin < 0) return null;
  return mid >= 0 && (fin < 0 || mid < fin) ? "midterm" : "final";
}

/** Type d'une épreuve d'après son nom (et ses dossiers) ; null si ce n'est pas une annale. */
export function examKind(rel: string): "final" | "midterm" | null {
  const f = norm(rel);
  const base = f.split("/").at(-1) ?? f;
  const folders = f.split("/").slice(0, -1);
  if (NOT_AN_EXAM.test(base)) return null;
  const midterm = hasMidterm(base) || folders.some((d) => hasMidterm(d, true));
  const named = STRONG.test(base) || hasMidterm(base) || (FINAL.test(base) && examYear(base) != null);
  if (named || folders.some((d) => EXAM_FOLDER.test(d))) return midterm ? "midterm" : "final";
  return null;
}

/**
 * Mots qui font d'un nom une SÉRIE d'exercices (série, exercices, TD, Übung, problem set, devoir…), en plusieurs
 * langues. « Série 7 (type examen) », « serie-examen » ou « exam-style exercises » parlent d'examen sans en être un.
 */
const SERIES_MARKER = word([
  "series?", "exercic(?:e|es)", "exercises?", "exos?", "problem-?sets?", "psets?", "worksheets?", "assignments?", "homeworks?",
  "feuilles?", "sheets?", "tutorials?", "esercitazion[ei]", "td", "tp", "uebung(?:en|sblatt)?", "ubung(?:en|sblatt)?", "aufgaben?", "hausaufgaben?", "blatt", "ejercicios?", "esercizi", "opgaven?",
].join("|"));

/** Le nom porte un mot de série (série, exercices, TD, Übung, problem set…) : voir `SERIES_MARKER`. */
export const hasSeriesWord = (name: string): boolean => SERIES_MARKER.test(norm(name.replace(/\//g, " ")));

/**
 * Une ÉPREUVE reconnue par son nom seul (« phys-114-final-2014.pdf », « Midterm 2019 », « Mi-semestre 2024 »), même
 * rangée dans un dossier de séries : c'est `examKind` (un seul classifieur), sauf quand le nom porte un mot de série
 * (un nom ambigu reste une série : on ne retire jamais une vraie série du plan).
 */
export function examPaperKind(name: string): "final" | "midterm" | null {
  const flat = name.replace(/\//g, " ");
  return SERIES_MARKER.test(norm(flat)) ? null : examKind(flat);
}

/** Épreuve à choix multiples d'après son nom (QCM, MCQ, multiple choice) : sert à suivre le format d'examen déclaré. */
const CHOICE_EXAM = word("qcm|mcq|multiple-?choice|choix-?multiples?");
export const isChoiceExamName = (name: string): boolean => CHOICE_EXAM.test(norm(name));

/** Corrigé, en plusieurs langues (Lösung, solución, soluzione, oplossing, mark scheme…). */
const SOLUTION = /solutions?|solucion(?:es)?|soluzion[ei]|musterl(?:o|oe)sung|l(?:o|oe)sung(?:en)?|oplossing(?:en)?|uitwerking(?:en)?|answers?|mark-?scheme|marking|grading|corrig|corrections?|with-?sol|respuestas|risposte|reponses/g;

export function isSolutionName(s: string): boolean {
  return new RegExp(SOLUTION.source).test(norm(s));
}

/**
 * Les énoncés d'une liste d'annales, sans les corrigés — sauf s'il n'y a que des corrigés (ils
 * portent alors les seules questions connues). Sert au décompte des annales et à l'étalon visuel.
 */
export function withoutSolutions<R>(rows: R[], nameOf: (r: R) => string): R[] {
  const statements = rows.filter((r) => !isSolutionName(nameOf(r)));
  return statements.length ? statements : rows;
}

/** Radical d'un nom sans les mots de corrigé : « Final_Exam_Solutions » et « Final_Exam » se rejoignent. */
export const stemOf = (p: string) => norm(p.split("/").at(-1) ?? p).replace(/\.[a-z0-9]+$/, "").replace(SOLUTION, "").replace(/[-. ]+/g, "-").replace(/^-|-$/g, "");

/** Numéro d'une épreuve dans l'année : « Midterm 2 », « prelim1 », « Quiz_3 » ; null sans numéro. */
const NUMBERED = new RegExp(`(?<![a-z])(?:${MIDTERM_WORDS}|tests?|exams?|examens?|klausur(?:en)?)[- ]?(\\d{1,2})(?!\\d)`);
export function examNumber(year: number | null, ...names: string[]): number | null {
  for (const n of names) {
    const m = norm(n).match(NUMBERED);
    // « Midterm23 » de 2023 : l'année courte collée au mot, pas un numéro.
    if (m && 2000 + +m[1] !== year) return +m[1];
  }
  return null;
}

/** Garde UN énoncé par (type d'épreuve, année, numéro) — évite de compter énoncé + corrigé (doublons faux)
 *  et ne mélange plus finals et midterms d'une même année dans un seul bucket, ni « Midterm 1 » et
 *  « Midterm 2 » (audit 3, P1-9 : le second disparaissait de l'index).
 *  Préfère une source SCANNABLE (PDF rendable en vision) à un extrait HTML : c'est générique
 *  (aucune matière) et ça permet l'index/scan là où un site et un PDF coexistent pour la même épreuve.
 *  Sans année, un corrigé est écarté quand son énoncé (même radical) est là. */
export function pickEnonces<R extends { path: string; title: string; year: number | null; kind?: string }>(rows: R[]): R[] {
  const isSol = (r: R) => isSolutionName(r.path) || isSolutionName(r.title);
  const isPdf = (s: string) => /\.pdf$/i.test(s);
  // Le genre rangé en base quand la ligne l'a (nom, sinon en-tête du texte : lib/sources), sinon le nom.
  const kindOf = (r: R) => (r.kind === "final" || r.kind === "midterm" ? r.kind : examKind(`${r.path} ${r.title}`) ?? "final");
  // score : énoncé (pas corrigé) avant tout, puis scannable (PDF) avant HTML.
  const score = (r: R) => (isSol(r) ? 0 : 2) + (isPdf(r.path) ? 1 : 0);
  const byKey = new Map<string, R[]>();
  const noYear: R[] = [];
  const unnumbered: [string, R][] = [];
  for (const r of rows) {
    if (r.year == null) { noYear.push(r); continue; }
    const n = examNumber(r.year, r.title, r.path);
    const k = `${kindOf(r)}|${r.year}|${n ?? ""}`;
    if (n == null) unnumbered.push([k, r]);
    if (!byKey.has(k)) byKey.set(k, []);
    byKey.get(k)!.push(r);
  }
  // Une épreuve sans numéro (un extrait HTML « Midterm Exam ») rejoint l'unique épreuve numérotée de
  // son type et de son année ; s'il y en a plusieurs, on ne sait pas laquelle elle est : elle reste à part.
  for (const [k, r] of unnumbered) {
    const numbered = [...byKey.keys()].filter((o) => o !== k && o.startsWith(k));
    if (numbered.length !== 1) continue;
    byKey.get(numbered[0])!.push(r);
    const rest = byKey.get(k)!.filter((x) => x !== r);
    if (rest.length) byKey.set(k, rest); else byKey.delete(k);
  }
  const out: R[] = [];
  for (const [, group] of byKey) {
    out.push([...group].sort((a, b) => score(b) - score(a))[0]); // meilleur ; corrigé seul dispo = pris
  }
  const statements = new Set(noYear.filter((r) => !isSol(r)).map((r) => stemOf(r.path)));
  out.push(...noYear.filter((r) => !isSol(r) || !statements.has(stemOf(r.path))));
  return out.sort((a, b) => (a.year ?? 0) - (b.year ?? 0));
}

/**
 * Support d'étude (fiche, checklist, visualisation, résumé, notes…), en plusieurs langues : jamais une série
 * d'exercices, quel que soit le dossier où il est rangé (point du semestre du 02/12/2026 : « FICHES — révision »,
 * « Checklist — … », « Algo Viz — visualisations » comptaient comme séries). « visu » et « viz » entiers, pas
 * « visual » (un cours de vision a des séries « Visual recognition »).
 */
const STUDY_AID = word([
  "fiches?", "cheat-?sheets?", "cheats?", "antiseches?", "spickzettel", "formulaires?", "formula-?sheets?", "aide-?memoires?",
  "check-?lists?", "visus?", "viz", "visuali[sz]ations?", "animations?", "pas-?a-?pas", "etape-?par-?etape", "step-?by-?step", "walk-?throughs?",
  "overviews?", "vue-?d-?ensemble", "base-?de-?connaissances", "knowledge-?base",
  "resumes?", "summary", "summaries", "zusammenfassung(?:en)?", "resumen(?:es)?", "riassunt[oi]", "syntheses?", "recap(?:itulatif)?s?",
  "notes?", "lecture-?notes", "glossa(?:ire|ry|ries)", "mind-?maps?", "cartes?-?mentales?",
].join("|"));

export function isStudyAidName(s: string): boolean {
  return STUDY_AID.test(norm(s).replace(/[\s.'’—–]+/g, "-"));
}
