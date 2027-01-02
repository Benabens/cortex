import { currentCourse } from "@/db/client";
import { DEFAULT_COURSE, getCourse } from "@/lib/courses";
import type { ExamQuestion } from "@/lib/exam";
import { epflPdf } from "@/lib/exam-layout-epfl";
import { layoutPdf } from "@/lib/exam-layout-pdf";
import { formatContextFor, LANGUAGES, readStoredProfile, type Language } from "@/lib/exam-format";
import type { SurveyedLayout } from "@/lib/exam-layout-survey";
import { examTemplate } from "@/lib/exam-template";

/**
 * MISE EN PAGE D'UN EXAMEN (ExamLayout) : à quoi ressemble le PDF, séparé de ce qu'il contient
 * (`ExamFormat`, lib/exam-format). Les trois moteurs de rendu (écrit, QCM, questions composées)
 * ne lisent que ceci : garde, en-tête et pied, libellés. Défaut neutre ; variante EPFL explicite,
 * réservée aux cours de l'EPFL (cs-202 garde son empreinte canonique).
 *
 * Avant le 17/11/2026, chaque moteur décidait seul (gabarit, langue, cs-202) : le test « aucune
 * marque de l'EPFL hors EPFL » devait être écrit trois fois, et une garde oubliée en laissait passer.
 */
/** Un champ à remplir de la garde ; `label` : le libellé de l'annale (texte brut), null = celui de la langue de l'examen. */
export type IdKind = "name" | "firstName" | "studentId" | "signature" | "seat";
export type IdField = { kind: IdKind; label: string | null };
/** Contenu d'une case d'en-tête ou de pied de page. */
export type PageSlot = "course" | "examKind" | "page" | "pageOfTotal" | "date" | "none";
export type Slots = { left: PageSlot; center: PageSlot; right: PageSlot };
/** `prefix` : le mot de l'annale (« Exercice », « Problem », « Q ») ; "" = le numéro seul ; null = « Question » dans la langue de l'examen. */
export type Numbering = { prefix: string | null; style: "arabic" | "roman" };
export type ChoiceLabel = "A." | "A)" | "(A)" | "a." | "a)" | "(a)";
export type ChoiceMark = "box" | "bubble" | "none";
/** Étiquette d'une sous-question : « 3.2 » (la place dans l'examen), « b) », « (b) », « ii) ». */
export type SubqLabel = "N.k" | "a)" | "(a)" | "i)";

export type ExamLayout = {
  /** epfl : la mise en page historique de l'EPFL ; neutral : la garde générique, sans marque ; annale : relevée dans l'annale du cours. */
  source: "epfl" | "neutral" | "annale";
  cover: {
    idFields: IdField[];
    /** Consignes de l'annale (texte brut), après la ligne qui dit ce que contient l'examen ; vide = les consignes génériques. */
    instructions: string[];
    /** Tableau des points par question, à remplir par le correcteur. */
    pointsTable: boolean;
  };
  header: Slots;
  footer: Slots;
  numbering: Numbering;
  /** Options de QCM : lettre, marque à cocher, une ou deux colonnes (énoncé seulement). */
  choices: { label: ChoiceLabel; mark: ChoiceMark; columns: 1 | 2 };
  /**
   * Questions de QCM : sur une ou deux colonnes (énoncé seulement) ; `titles` : l'étiquette de type
   * et le thème avant l'énoncé (sans, l'énoncé suit le numéro ; un choix multiple reste annoncé).
   */
  questions: { columns: 1 | 2; titles: boolean };
  /** standard : la place historique de chaque moteur ; margin : à droite du titre ; inline : entre parenthèses ; none : absents. */
  points: "standard" | "margin" | "inline" | "none";
  /** Police du corps (Latin Modern, avec ou sans empattements) et taille de la classe, en points. */
  font: { family: "serif" | "sans"; size: 10 | 11 | 12 };
  /** Espace de réponse des questions ouvertes : lignes, cadre, blanc de même hauteur, ou aucun (on répond sur une copie à part). */
  answerSpace: "lines" | "box" | "blank" | "none";
  /** Format du papier ; `cover` : page de garde (sans, la première page commence par le premier exercice ; examen écrit seulement). */
  page: { paper: "a4" | "letter"; cover: boolean };
  /** Filets sous l'en-tête et au-dessus du pied ; en-tête (`bold`) et pied (`footBold`) en gras, chacun relevé à part. */
  band: { headRule: boolean; footRule: boolean; bold: boolean; footBold: boolean };
  /**
   * Titre d'un exercice écrit : nouvelle page, concept après le numéro, filet dessous. `keyAfter` :
   * le corrigé suit chaque exercice (« Corrigé » centré) au lieu d'une annexe de solutions.
   */
  exercise: { newPage: boolean; title: boolean; rule: boolean; keyAfter: boolean };
  /** Sous-questions : étiquette, titre et points montrés dans l'énoncé (des points cachés restent dans le corrigé). */
  subq: { label: SubqLabel; title: boolean; points: boolean };
  /** Figures : centrées, ou à droite avec le texte qui les précède à côté ; légende « Figure n : … » ou non. */
  figures: { place: "center" | "right"; caption: boolean };
  /** « Indications : » en gras en tête du paragraphe d'aide d'un exercice. */
  hints: boolean;
};

/** Le défaut : le gabarit neutre de #116, à l'octet près (empreintes de tests/exam-layout). */
export const NEUTRAL_LAYOUT: ExamLayout = {
  source: "neutral",
  cover: { idFields: [{ kind: "name", label: null }, { kind: "studentId", label: null }], instructions: [], pointsTable: false },
  header: { left: "course", center: "none", right: "page" },
  footer: { left: "none", center: "examKind", right: "date" },
  numbering: { prefix: null, style: "arabic" },
  choices: { label: "A.", mark: "box", columns: 1 },
  questions: { columns: 1, titles: true },
  points: "standard",
  font: { family: "serif", size: 11 },
  answerSpace: "lines",
  page: { paper: "a4", cover: true },
  band: { headRule: true, footRule: false, bold: false, footBold: false },
  exercise: { newPage: true, title: true, rule: true, keyAfter: false },
  subq: { label: "N.k", title: true, points: true },
  figures: { place: "center", caption: true },
  hints: false,
};

/** L'EPFL : son adaptateur ne lit que `source` ; garde, chrome et options restent les siens. */
export const EPFL_LAYOUT: ExamLayout = { ...NEUTRAL_LAYOUT, source: "epfl" };

/**
 * Mise en page du cours courant : celle relevée dans l'annale modèle à la préparation (stockée avec le
 * profil de format), sinon le défaut de l'établissement (EPFL pour un cours de l'EPFL, neutre sinon).
 * cs-202 garde toujours l'EPFL (empreinte canonique). Un cours de l'EPFL ne prend que les relevés
 * qui nomment leur annale modèle (`model`, depuis le 28/12/2026) : un relevé plus ancien lisait la
 * première annale par ordre alphabétique, pas la dernière ; la prochaine préparation le refait.
 */
export async function examLayout(): Promise<ExamLayout> {
  const id = currentCourse();
  if (id === DEFAULT_COURSE) return EPFL_LAYOUT;
  const epfl = examTemplate(getCourse(id)) === "epfl";
  const surveyed = (await readStoredProfile())?.layout;
  if (surveyed && (!epfl || surveyed.model)) return annaleLayout(surveyed, examLanguage(id));
  return defaultLayout();
}

/** Le gabarit du cours courant sans annale : celui de l'EPFL pour un cours de l'EPFL, neutre sinon. */
export function defaultLayout(): ExamLayout {
  const id = currentCourse();
  return id === DEFAULT_COURSE || examTemplate(getCourse(id)) === "epfl" ? EPFL_LAYOUT : NEUTRAL_LAYOUT;
}

/** Langue des libellés de l'examen (celle de courseWords : l'anglais quand elle n'est pas reconnue). */
function examLanguage(id: string): Language {
  const l = formatContextFor(id).language;
  return (LANGUAGES as readonly string[]).includes(l) ? (l as Language) : "en";
}

/**
 * La mise en page relevée, champ par champ sur le défaut neutre. Les consignes de l'annale ne
 * s'impriment que sur un examen de leur langue (une garde française ne cite pas l'anglais). Sans
 * garde, le corrigé suit chaque exercice, comme dans les annales qui n'en ont pas.
 */
export function annaleLayout(s: SurveyedLayout, language: Language): ExamLayout {
  const cover = { ...NEUTRAL_LAYOUT.cover, ...s.cover };
  if (s.language !== language) cover.instructions = [];
  const page = { ...NEUTRAL_LAYOUT.page, ...s.page };
  return {
    source: "annale",
    cover,
    header: s.header ?? NEUTRAL_LAYOUT.header,
    footer: s.footer ?? NEUTRAL_LAYOUT.footer,
    numbering: s.numbering ? { ...s.numbering, prefix: prefixIn(s.numbering.prefix, language) } : NEUTRAL_LAYOUT.numbering,
    choices: s.choices ?? NEUTRAL_LAYOUT.choices,
    questions: s.questions ?? NEUTRAL_LAYOUT.questions,
    points: s.points ?? NEUTRAL_LAYOUT.points,
    font: s.font ?? NEUTRAL_LAYOUT.font,
    answerSpace: s.answerSpace ?? NEUTRAL_LAYOUT.answerSpace,
    page,
    band: { ...NEUTRAL_LAYOUT.band, ...s.band },
    exercise: { ...NEUTRAL_LAYOUT.exercise, keyAfter: !page.cover, ...s.exercise },
    subq: { ...NEUTRAL_LAYOUT.subq, ...s.subq },
    figures: { ...NEUTRAL_LAYOUT.figures, ...s.figures },
    hints: s.hints ?? NEUTRAL_LAYOUT.hints,
  };
}

/** Le mot « exercice » et le mot « problème » dans chaque langue d'examen. */
const EXERCISE: Record<Language, string> = { fr: "Exercice", en: "Exercise", de: "Aufgabe", it: "Esercizio", es: "Ejercicio", pt: "Exercício", nl: "Opgave", ko: "문제", he: "תרגיל", ar: "تمرين" };
const PROBLEM: Record<Language, string> = { fr: "Problème", en: "Problem", de: "Problem", it: "Problema", es: "Problema", pt: "Problema", nl: "Probleem", ko: "문제", he: "בעיה", ar: "مسألة" };
const QUESTION_LANGS: Record<string, Language[]> = { question: ["fr", "en"], task: ["en"] };

/**
 * Le mot de numérotation de l'annale dans la langue de l'examen : « Exercice » d'une annale
 * française devient « Exercise » dans un examen anglais (jamais un mot d'une autre langue dans le
 * titre). « Question » ou « Task » hors de leur langue : le mot « Question » de l'examen (null).
 * « Q » et le numéro seul ne sont d'aucune langue.
 */
function prefixIn(prefix: string | null, language: Language): string | null {
  if (!prefix || prefix.length === 1) return prefix;
  const k = prefix.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
  const flat = (r: Record<Language, string>) => Object.values(r).map((w) => w.toLowerCase().normalize("NFD").replace(/\p{M}/gu, ""));
  if (flat(EXERCISE).includes(k)) return EXERCISE[language];
  if (flat(PROBLEM).includes(k)) return PROBLEM[language];
  if (QUESTION_LANGS[k]) return QUESTION_LANGS[k].includes(language) ? prefix : null;
  return prefix;
}

export type ExamForm = "written" | "qcm" | "blocks";

/** Ce que la garde doit dire de l'examen ; la mise en page décide comment. `points` : ceux de chaque question, dans l'ordre. */
export type CoverFacts =
  | { form: "qcm"; dateLabel: string; nQcm: number; nOpen: number; totalPts: number; durationMin: number | null; points: number[] }
  | { form: "blocks"; dateLabel: string; n: number; totalPts: number; durationMin: number | null; points: number[] }
  /** `specDurationMin` : la durée écrite par le générateur, que seul cs-202 lit (texte historique). */
  | { form: "written"; dateLabel: string; questions: ExamQuestion[]; specDurationMin: number | null };

/** Libellés d'un QCM et de sa partie ouverte. */
export type QcmLabels = {
  /** Le mot des titres (« Question », « Open question »), quand la numérotation de l'annale en change le numéro. */
  questionWord: string;
  openWord: string;
  question: (n: number) => string;
  tag: (type: "scq" | "mcq", points: number) => string;
  /** Le type seul (« single choice »), quand les points ne sont pas dans l'étiquette. */
  kind: (type: "scq" | "mcq") => string;
  misconception: string;
  solution: string;
  openQuestion: (n: number) => string;
  points: (n: number) => string;
  openSolution: string;
  color: string;
  qcmPart: (withOpen: boolean) => string;
  openPart: (withQcm: boolean) => string;
  /** Saut de page avant la PREMIÈRE question ouverte (l'EPFL laisse le titre de partie seul sur sa page). */
  pageBeforeFirstOpen: boolean;
};

/** Libellés des questions composées. */
export type BlockLabels = { question: string; pts: (n: number) => string; output: string; modelAnswer: string; grading: string; solution: string; color: string };

/** Libellés du corrigé d'un examen écrit (déjà en LaTeX). */
export type WrittenLabels = {
  solutionsTitle: string;
  solutionHead: (n: number, concept: string, points: number) => string;
  /** Titre du corrigé qui suit son exercice (`exercise.keyAfter`) ; absent : la mise en page n'en a pas. */
  keyHead?: string;
};

/**
 * Le PDF d'une mise en page : tout ce qu'un moteur écrit autour de ses questions. Interface
 * commune aux deux adaptateurs (lib/exam-layout-epfl, lib/exam-layout-pdf). À créer dans le
 * cours de l'examen (identité du cours, langue).
 */
export type ExamPdf = {
  layout: ExamLayout;
  /** Le préambule commun (latex/preamble.tex) adapté : taille de la classe. */
  preamble(src: string): string;
  /** Lignes entre le préambule commun et `\begin{document}` : en-tête, pied, macros, `\FOOTDATE`. */
  chrome(form: ExamForm, dateLabel: string): string[];
  cover(facts: CoverFacts): Promise<string>;
  qcm: QcmLabels;
  blocks: BlockLabels;
  written: WrittenLabels;
  /** Le logo de l'établissement est copié à côté des .tex compilés. */
  logo: boolean;
};

/** Le PDF de la mise en page `layout`, pour le cours courant. */
export function examPdf(layout: ExamLayout): ExamPdf {
  return layout.source === "epfl" ? epflPdf(layout) : layoutPdf(layout);
}
