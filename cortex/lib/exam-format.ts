/**
 * FORMAT D'EXAMEN D'UN COURS ET AIGUILLAGE UNIQUE DES EXAMENS BLANCS.
 *
 * Avant ce module, le format (QCM ou exercices) ne se lisait QUE dans les
 * annales : un cours sans annale n'avait pas de format, retombait sur le
 * générateur d'exercices STEM, et le « focus » servait à forcer la forme. Ici :
 *
 *  - `resolveExamFormat()` dit ce qu'on sait du format, et d'où on le sait : ce que
 *    l'étudiant a déclaré (type, nombre, durée) l'emporte, les annales du même genre
 *    (final ou partiel) complètent ce qu'il n'a pas dit (barème, forme, mode de
 *    réponse) ; sans déclaration, annales > questions d'exemple officielles > infos
 *    de cours (syllabus, Moodle) > inconnu ;
 *  - `planMockExam()` choisit le générateur. Tout examen blanc (app, connecteur
 *    MCP, programme) passe par lui ; le focus reste un accent THÉMATIQUE ;
 *  - un format inconnu n'est jamais inventé : la génération est refusée avec
 *    ce qu'il faut déclarer.
 */

import { currentCourse } from "@/db/client";
import { reportFormatFailure } from "@/lib/failure-report";
import type { SurveyedLayout } from "@/lib/exam-layout-survey";
import { q } from "@/db/q";
import { updateCourseRow } from "@/db/courses-store";
import { DEFAULT_COURSE, getCourse, reloadCourses } from "@/lib/courses";
import { sanitizeCorpus } from "@/lib/prompt-safety";
import { excludedSourceIds, materialLabel } from "@/lib/source-scope";
import { EXAM_HAS_TEXT } from "@/lib/sources";
import { refsByModelRule } from "@/lib/exam-layout-model";
import { readPrintedScale, saysScale } from "@/lib/exam-scale";
import { languageName } from "@/lib/profiles/generic-directives";
import type { FormatProfile } from "@/lib/format";
import { UserFacingError, userError, type UserError } from "@/lib/i18n/user-error";
import { corpusOrderBy } from "@/lib/corpus-order";

export const EXAM_KINDS = ["qcm", "exercises", "mixed", "composite", "essay", "oral"] as const;
export type ExamKind = (typeof EXAM_KINDS)[number];

/** Langues d'un cours ou d'un examen (mêmes codes que la fiche du cours). */
export const LANGUAGES = ["fr", "en", "de", "it", "es", "pt", "nl", "ko", "he", "ar"] as const;
export type Language = (typeof LANGUAGES)[number];

/**
 * Réponse unique (SCQ), réponses multiples (MCQ) ou les deux dans un même examen. Le banc
 * HUM-285 du 02/11/2026 avait 7 questions sur 19 à réponses multiples pour un examen à
 * réponse unique : « QCM » ne le disait pas.
 */
export const ANSWER_MODES = ["single", "multiple", "mixed"] as const;
export type AnswerMode = (typeof ANSWER_MODES)[number];

/** Documents permis pendant l'examen : aucun, notes personnelles, tous. */
export const DOCUMENT_RULES = ["none", "notes", "open"] as const;
export type DocumentRule = (typeof DOCUMENT_RULES)[number];

/** Format DÉCLARÉ par l'étudiant (fiche du cours, app ou connecteur). */
export type DeclaredFormat = {
  kind: ExamKind;
  /** Questions ou exercices ; pour un format MIXTE, les QCM seulement (les ouvertes : `openCount`). */
  questionCount: number | null;
  /**
   * Questions ouvertes d'un format MIXTE. Absent = rien de déclaré : celles des annales, sinon le défaut
   * du plan (formats enregistrés avant le 27/12/2026 : même comportement). Jamais posé hors d'un mixte.
   */
  openCount?: number;
  durationMin: number | null;
  /** null = la langue du cours. */
  language: string | null;
  /** Absent = rien de déclaré : les sources, sinon la réponse unique. */
  answerMode?: AnswerMode;
  /** Absent = rien de déclaré : la garde de l'examen n'en dit rien. */
  documents?: DocumentRule;
  /** Examen préparé : final ou partiel. Absent = rien de déclaré : les annales décident (`examGenreOf`). */
  genre?: AnnalesGenre;
};

export class InvalidFormatError extends UserFacingError {
  constructor(error: UserError) {
    super(error, 400);
    this.name = "InvalidFormatError";
  }
}

/** STEM (problèmes, calcul) ou sciences humaines et sociales (notions, études, argumentation). */
export type Discipline = "stem" | "humanities";

/** D'où vient ce qu'on sait du format, du plus sûr au moins sûr. */
export type FormatBasis = "annales" | "declared" | "sample_questions" | "course_info" | "unknown";

/** Genre d'une épreuve : examen final ou partiel (mi-semestre, quiz). */
export const ANNALES_GENRES = ["final", "midterm"] as const;
export type AnnalesGenre = (typeof ANNALES_GENRES)[number];

export type ExamFormat = {
  basis: FormatBasis;
  /** Format déclaré complété par un profil d'annales du même genre (barème, forme, mode de réponse). */
  withAnnales?: true;
  /** « midterm » quand les annales du cours ne sont que des partiels ; absent sinon (un final). */
  genre?: "midterm";
  /** null ⇔ format inconnu (basis « unknown »). */
  kind: ExamKind | null;
  /** Nombre de questions (QCM) ou d'exercices ; null = inconnu. */
  questionCount: number | null;
  /** Questions ouvertes d'un examen mixte ; null = inconnu. */
  openCount: number | null;
  durationMin: number | null;
  /** Langue de l'examen (code ISO court). */
  language: string;
  /** Famille de matière : décide des archétypes des questions ouvertes (lib/profiles/generic). */
  discipline: Discipline;
  /** Une phrase lisible : ce qu'on sait et d'où. */
  summary: string;
  /** Citations des sources quand le format a été déduit hors annales. */
  evidence: string[];
  /** Questions composées (kind « composite ») : sections de l'annale modèle, sous-questions par question. */
  blocks?: BlockFormat | null;
  /** Questions à choix (QCM, mixte) : unique, multiples ou les deux ; null pour un autre type. */
  answerMode?: AnswerMode | null;
  /** Options de chaque QCM, lues dans l'annale (2 pour un vrai/faux, 5 pour A–E) ; null = inconnu. */
  optionsPerQuestion?: number | null;
  /** Documents permis que l'annale écrit (détection du format) ; absent : elle ne le dit pas. */
  documents?: DocumentRule | null;
  /** Total de points des annales, quand elles le disent (absent sinon ; un format à questions composées le porte dans `blocks`). */
  totalPoints?: number;
};

/**
 * Format à QUESTIONS COMPOSÉES (mid-term de CS-290, le format le plus courant à l'EPFL) :
 * chaque question est un scénario ou un extrait de code suivi de sous-questions mêlées.
 * `sections` : une par question de l'annale modèle (vide : la couverture des chapitres décide).
 */
/** Types de sous-questions d'une question composée (lib/blocks). */
export const BLOCK_PART_KINDS = ["scq", "short", "code_output"] as const;
export type BlockPartKind = (typeof BLOCK_PART_KINDS)[number];
/**
 * Forme des sous-questions que l'annale montre (audit 3, P1-12) : ses types, son nombre d'options
 * par choix unique, le langage de ses extraits de code. Absente : le générateur mêle choix unique à
 * 4 options et réponse courte, avec du Python (le format de CS-290).
 */
export type PartShape = { kinds?: BlockPartKind[]; options?: number; codeLanguage?: string; points?: Partial<Record<BlockPartKind, number>> };
export type BlockFormat = { sections: { name: string; description: string }[]; partsMin: number; partsMax: number; totalPoints: number | null } & PartShape;

export type MockExamRequest = { count?: number | null; focus?: string | null };

/** Style d'un examen à exercices : problèmes (STEM), essai argumenté, oral. */
export type ExerciseStyle = "problems" | "essay" | "oral";

export type MockExamPlan =
  | { generator: "qcm"; qcmCount: number; openCount: number }
  | ({ generator: "blocks"; blockCount: number; partsMin: number; partsMax: number; sections: BlockFormat["sections"]; totalPoints: number | null } & PartShape)
  | { generator: "exercises"; style: ExerciseStyle; exerciseCount: number | null }
  | { generator: "none"; reason: string };

export const QCM_DEFAULT = 20;
/**
 * Borne du nombre de QCM d'un examen blanc, annale comprise (une annale de 60 QCM en donne 40) :
 * au-delà, un job dépasse l'échéance du worker (QCM_MAX_RUNTIME_MIN, 75 min) et son coût le prix.
 */
export const QCM_MAX = 40;
const MIXED_OPEN_DEFAULT = 2;
/** Plus d'ouvertes qu'ici dans un examen blanc : le plan les ramène à cette borne (et la déclaration la respecte). */
export const OPEN_COUNT_MAX = 6;
export const EXERCISES_MAX = 12;
export const BLOCKS_MAX = 10;
const BLOCKS_DEFAULT = 5;
const PARTS_DEFAULT = { partsMin: 3, partsMax: 6 };
/** Options d'un QCM : de 2 (vrai/faux) à 8 (lettres A à H du rendu, lib/qcm-latex). */
export const OPTIONS_MIN = 2;
export const OPTIONS_MAX = 8;

/** Types de sources qui parlent de l'EXAMEN (annales, exemples officiels, consignes), pas de la matière. */
export const EXAM_SOURCE_TYPES = ["final", "midterm", "sample_questions", "exam_info"] as const;

/** Ce qu'il faut déclarer quand rien ne dit la forme de l'épreuve. */
export const FORMAT_UNKNOWN_MESSAGE =
  "Format d'examen inconnu pour ce cours : aucune annale, aucun format déclaré, et rien dans les sources ne décrit la forme de l'épreuve. " +
  "Indique-le avant de générer (type : QCM, exercices, mixte, essai ou oral ; nombre de questions ; durée ; langue). Cortex ne l'invente pas.";

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Math.floor(n)));
const positive = (n: number | null | undefined): n is number => typeof n === "number" && Number.isFinite(n) && n > 0;

/**
 * Choisit le générateur d'un examen blanc. Pur : le format vient de
 * `resolveExamFormat`, la demande de l'appelant (nombre, focus). Le focus est
 * un accent thématique, il ne change jamais le générateur ni le nombre.
 */
export function planMockExam(format: ExamFormat, req: MockExamRequest): MockExamPlan {
  const asked = positive(req.count) ? req.count : null;
  switch (format.kind) {
    case "qcm":
    case "mixed": {
      const qcmCount = clamp(asked ?? (positive(format.questionCount) ? format.questionCount : QCM_DEFAULT), 1, QCM_MAX);
      const openCount = format.kind === "mixed"
        ? (typeof format.openCount === "number" && format.openCount >= 0 ? Math.min(OPEN_COUNT_MAX, format.openCount) : MIXED_OPEN_DEFAULT)
        : 0;
      return { generator: "qcm", qcmCount, openCount };
    }
    case "composite": {
      const b = format.blocks ?? { sections: [], ...PARTS_DEFAULT, totalPoints: null };
      const blockCount = clamp(asked ?? (positive(format.questionCount) ? format.questionCount : b.sections.length || BLOCKS_DEFAULT), 1, BLOCKS_MAX);
      return { generator: "blocks", blockCount, partsMin: b.partsMin, partsMax: b.partsMax, sections: b.sections, totalPoints: b.totalPoints, ...shapeOf(b) };
    }
    case "exercises": {
      const n = asked ?? (positive(format.questionCount) ? format.questionCount : null);
      return { generator: "exercises", style: "problems", exerciseCount: n === null ? null : clamp(n, 1, EXERCISES_MAX) };
    }
    case "essay":
      return { generator: "exercises", style: "essay", exerciseCount: clamp(asked ?? (positive(format.questionCount) ? format.questionCount : 2), 1, EXERCISES_MAX) };
    case "oral":
      return { generator: "exercises", style: "oral", exerciseCount: clamp(asked ?? (positive(format.questionCount) ? format.questionCount : 3), 1, EXERCISES_MAX) };
    default:
      return { generator: "none", reason: FORMAT_UNKNOWN_MESSAGE };
  }
}

// ───────────────────────────── format déclaré ─────────────────────────────

const KIND_LABEL: Record<ExamKind, string> = { qcm: "QCM", exercises: "exercices", mixed: "QCM + questions ouvertes", composite: "questions composées (scénario + sous-questions)", essay: "essai", oral: "oral" };

/**
 * Valide un format déclaré (app : camelCase, connecteur : snake_case accepté).
 * Absent, null ou vide → null (rien de déclaré). Invalide → InvalidFormatError
 * au message montrable tel quel.
 */
export function parseDeclaredFormat(input: unknown): DeclaredFormat | null {
  if (input === undefined || input === null || input === "") return null;
  if (typeof input !== "object" || Array.isArray(input)) throw new InvalidFormatError(userError("exam_format_object_required"));
  const o = input as Record<string, unknown>;
  const kind = typeof o.kind === "string" ? o.kind.trim().toLowerCase() : "";
  if (!(EXAM_KINDS as readonly string[]).includes(kind)) {
    throw new InvalidFormatError(userError("exam_format_kind_unknown", { kind: String(o.kind ?? "") }));
  }
  const int = (raw: unknown, code: "exam_format_question_count_invalid" | "exam_format_open_count_invalid" | "exam_format_duration_invalid", lo: number, hi: number): number | null => {
    if (raw === undefined || raw === null || raw === "") return null;
    const n = Number(raw);
    if (!Number.isInteger(n) || n < lo || n > hi) throw new InvalidFormatError(userError(code, { lo, hi }));
    return n;
  };
  const questionCount = int(o.questionCount ?? o.question_count, "exam_format_question_count_invalid", 1, 200);
  // Ouvertes d'un mixte : déclarées à part des QCM. Refusé pour un autre type : jamais perdu en silence.
  const openCount = int(o.openCount ?? o.open_count, "exam_format_open_count_invalid", 1, OPEN_COUNT_MAX);
  if (openCount !== null && kind !== "mixed") throw new InvalidFormatError(userError("exam_format_open_count_kind"));
  const durationMin = int(o.durationMin ?? o.duration_min, "exam_format_duration_invalid", 5, 600);
  const rawLang = o.language;
  let language: string | null = null;
  if (rawLang !== undefined && rawLang !== null && rawLang !== "") {
    const l = String(rawLang).trim().toLowerCase();
    if (!(LANGUAGES as readonly string[]).includes(l)) throw new InvalidFormatError(userError("exam_format_language_unknown", { language: String(rawLang) }));
    language = l;
  }
  const rawMode = o.answerMode ?? o.answer_mode;
  let answerMode: AnswerMode | null = null;
  if (rawMode !== undefined && rawMode !== null && rawMode !== "") {
    const m = String(rawMode).trim().toLowerCase();
    if (!(ANSWER_MODES as readonly string[]).includes(m)) throw new InvalidFormatError(userError("exam_format_answer_mode_unknown", { mode: String(rawMode) }));
    answerMode = m as AnswerMode;
  }
  const rawDocs = o.documents;
  let documents: DocumentRule | null = null;
  if (rawDocs !== undefined && rawDocs !== null && rawDocs !== "") {
    const d = String(rawDocs).trim().toLowerCase();
    if (!(DOCUMENT_RULES as readonly string[]).includes(d)) throw new InvalidFormatError(userError("exam_format_documents_unknown", { documents: String(rawDocs) }));
    documents = d as DocumentRule;
  }
  const rawGenre = o.genre ?? o.exam_genre;
  let genre: AnnalesGenre | null = null;
  if (rawGenre !== undefined && rawGenre !== null && rawGenre !== "") {
    const g = String(rawGenre).trim().toLowerCase();
    if (!(ANNALES_GENRES as readonly string[]).includes(g)) throw new InvalidFormatError(userError("exam_format_genre_unknown", { genre: String(rawGenre) }));
    genre = g as AnnalesGenre;
  }
  return { kind: kind as ExamKind, questionCount, ...(openCount ? { openCount } : {}), durationMin, language, ...(answerMode ? { answerMode } : {}), ...(documents ? { documents } : {}), ...(genre ? { genre } : {}) };
}

/** Réponse unique quand rien ne dit le contraire (sans annale, sans déclaration, sources muettes). */
export const DEFAULT_ANSWER_MODE: AnswerMode = "single";

/** Un format à questions à choix, qui a donc un mode de réponse. */
const hasChoices = (kind: ExamKind | null) => kind === "qcm" || kind === "mixed";

/**
 * Mode de réponse lu dans les annales : les types de QCM que la détection y a comptés ; null si
 * elle n'en a compté aucun (la déclaration décide alors, sinon aucune contrainte).
 */
export function annalesAnswerMode(p: Pick<FormatProfile, "question_types">): AnswerMode | null {
  const types = new Set((p.question_types ?? []).map((t) => t.type));
  if (types.has("scq") && types.has("mcq")) return "mixed";
  if (types.has("mcq")) return "multiple";
  return types.has("scq") ? "single" : null;
}

// ───────────────────────────── langue des annales ─────────────────────────────

/** Langues à alphabet latin : seules celles-ci se distinguent par mots-outils (STOPWORDS). */
const LATIN_LANGUAGES = ["fr", "en", "de", "it", "es", "pt", "nl"] as const;
type LatinLanguage = (typeof LATIN_LANGUAGES)[number];

/** Mots-outils discriminants par langue (les plus fréquents, peu partagés). */
const STOPWORDS: Record<LatinLanguage, string[]> = {
  fr: ["le", "la", "les", "des", "est", "et", "une", "dans", "pour", "pas", "sur", "qui", "du", "au", "aux", "cette", "sont", "avec", "nous", "vous", "ce", "ces", "leurs"],
  en: ["the", "and", "of", "to", "is", "in", "that", "for", "are", "with", "this", "be", "on", "as", "by", "which", "an", "it", "what", "each"],
  de: ["der", "die", "das", "und", "ist", "nicht", "mit", "sich", "den", "ein", "eine", "zu", "von", "auf", "für", "dem", "wird"],
  it: ["il", "gli", "di", "che", "è", "per", "non", "con", "sono", "della", "nel", "alla", "delle", "questo", "anche"],
  // « la », « que », « en » : parmi les plus fréquents de l'espagnol ; sans eux, « de » et « en »
  // donnaient le néerlandais (audit ingestion du 16/11/2026).
  es: ["el", "la", "los", "las", "y", "que", "en", "por", "para", "del", "se", "como", "más", "es", "una", "su", "lo", "este", "al", "sus", "entre", "pero", "cuando", "también", "hay", "está"],
  pt: ["o", "os", "as", "e", "do", "da", "dos", "das", "em", "não", "uma", "para", "com", "que", "ao"],
  nl: ["de", "het", "een", "en", "van", "is", "niet", "met", "op", "voor", "zijn", "dat", "die", "wordt"],
};

/**
 * Coréen, hébreu, arabe : des écritures propres, sans ambiguïté avec aucune autre langue du
 * domaine — un mot-outil latin ne les distinguerait pas, leur seule écriture suffit.
 */
const SCRIPT_LANGUAGES: { lang: "ko" | "he" | "ar"; script: RegExp }[] = [
  { lang: "ko", script: /\p{Script=Hangul}/u },
  { lang: "he", script: /\p{Script=Hebrew}/u },
  { lang: "ar", script: /\p{Script=Arabic}/u },
];

/** Majorité franche : un texte mêlé (citations, code) ne bascule pas sur une poignée de mots. */
const SCRIPT_MAJORITY = 0.6;

/**
 * Langue dominante d'un texte : son écriture (coréen, hébreu, arabe), sinon ses mots-outils latins.
 * null si le texte est trop court ou trop mêlé pour trancher : on ne devine pas.
 */
export function detectLanguage(text: string): Language | null {
  const words = text.toLowerCase().normalize("NFC").match(/[\p{L}]+/gu) ?? [];
  if (words.length < 20) return null;
  for (const { lang, script } of SCRIPT_LANGUAGES) {
    if (words.filter((w) => script.test(w)).length >= words.length * SCRIPT_MAJORITY) return lang;
  }
  const counts = new Map<LatinLanguage, number>();
  for (const lang of LATIN_LANGUAGES) {
    const set = new Set(STOPWORDS[lang]);
    counts.set(lang, words.reduce((n, w) => n + (set.has(w) ? 1 : 0), 0));
  }
  const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  const [best, second] = ranked;
  if (best[1] < 5 || best[1] < second[1] * 1.4) return null;
  return best[0];
}

// ───────────────────────────── discipline ─────────────────────────────

/**
 * Préfixes de code de cours sans ambiguïté (EPFL et usages courants des universités américaines,
 * britanniques et françaises), suivis du numéro, collé ou non : « CS-202 », « MATH 221 », « CS201 »,
 * « COMP0002 », « HIST0001 », « ENGL 101 ». Avant le 18/11/2026, ENGL, PSYC ou LING tombaient en
 * « stem » sans corpus pour trancher (audit du 16/11, P1-8). ECON reste au corpus : selon le cours,
 * c'est de la prose ou du calcul.
 */
const HUMANITIES_CODE = /^(HUM|SHS|MGT|DH|AR|LAW|PHIL|HIST|SOC|SOCI|POL|POLS|POLI|LIT|ENGL|LING|ANTH|PSYC|PSYCH|REL|RELS|RELI|CLAS|CLASS|MUS|MUSI|ARTH|ARTS|THEA|EDUC|FREN|GERM|SPAN|ITAL|LATN|HUMN|HUMS|AMST|GEND)(?=[\s_-]*\d)/i;
const STEM_CODE = /^(MATH|MAT|MTH|AMATH|APMA|PHYS|PHY|CS|CSC|CSCI|CPSC|CMSC|CSE|CIS|COM|COMP|COMPSCI|EE|ECE|EECS|ELEC|ME|MECH|MAE|AERO|ENGR|CH|CHE|CHM|CHEM|BIO|BIOL|BIOENG|MSE|CIVIL|ENV|MICRO|NX|STA|STAT|STATS|ORIE|IEOR|ASTR|GEOL|FIN)(?=[\s_-]*\d)/i;
/** Symboles et motifs de calcul : leur densité sépare un polycopié de maths d'un cours de SHS. */
const MATH_TOKEN = /[=^∑∫√≤≥≈∂∇λσμπθ±×÷]|\d(?:[.,]\d+)?\s*[-+*/]\s*\(?\d|\\(?:frac|sum|int|sqrt|alpha|beta|lambda|sigma|mathbb)\b/g;
const MATH_PER_1000 = 4;
/** Début d'un mot du nom du cours (`\b` ignore les lettres accentuées : « Électronique »). */
const nameWord = (stems: string) => new RegExp(`(?<!\\p{L})(?:${stems})`, "iu");
const HUMANITIES_NAME = nameWord("histor|histoire|geschicht|storia|literat|littérat|philosoph|sociolog|psycholog|anthropolog|linguisti|politi|droit|law\\b|theolog|théolog|religio|ethic|éthique|musi|art history|histoire de l'art|classics|humanit");
const STEM_NAME = nameWord("math|calcul|algebr|algèbr|geometr|géométr|probabil|statisti|physi|chemi|chimi|biolog|informati|comput|programm|algorith|data|machine learning|electron|électron|circuit|signal|mechani|mécani|engineer|ingénier|thermodynam|optimi|numeric|numériq|crypto");

/** En dessous, un échantillon de supports ne dit rien de leur notation. */
const MIN_SAMPLE_CHARS = 300;
/** En dessous, un texte d'annale est surtout son en-tête (dates, pages, barèmes) : trop peu pour trancher. */
const MIN_ANNALES_CHARS = 1000;
/** Chiffres d'un en-tête d'annale que MATH_TOKEN prendrait pour des calculs : dates, pages, barèmes. */
const EXAM_HEADER_NUMBERS = /\b\d{1,2}[/.]\d{1,2}[/.]\d{2,4}\b|\b\d{4}\s*[-/–]\s*\d{2,4}\b|\b(?:page|p\.)\s*\d+\s*\/\s*\d+|\(\s*\d+(?:[.,]\d+)?\s*\/\s*\d+\s*(?:pts?|points?)?\s*\)/gi;

/**
 * Famille de matière d'un cours : le code tranche quand il est clair, puis le nom du cours quand il
 * ne relève que d'une famille, puis la densité de notation mathématique de son corpus. Supports trop
 * courts (cours créé avec ses seules annales) : la même mesure sur le texte des annales, en-têtes
 * retirés (audit du 16/11, a1-P1-10 / a3-P1-8), sauf si l'annale a des calculs ou des preuves
 * (`annaleTypes`, relevés par la détection du format) : des formules restées dans les images ne
 * font pas d'un examen de maths une dissertation. Sans rien pour trancher : STEM, le comportement
 * historique du moteur.
 *
 * Écarté comme signal positif : le type « open » de l'annale. Il couvre aussi bien une dissertation
 * qu'un problème de physique rédigé ; #166 s'en sert déjà pour la forme de l'examen, avec la
 * discipline pour garde, pas l'inverse. Et des supports de 300 caractères ou plus restent seuls juges,
 * même proches du seuil : les annales n'y sont pas un second avis plus sûr (en-têtes, formules en image).
 */
export function inferDiscipline(c: { code?: string | null; name?: string | null; sample?: string | null; annales?: string | null; annaleTypes?: string[] }): Discipline {
  const code = (c.code ?? "").trim();
  if (HUMANITIES_CODE.test(code)) return "humanities";
  if (STEM_CODE.test(code)) return "stem";
  const name = c.name ?? "";
  const humanitiesName = HUMANITIES_NAME.test(name);
  if (humanitiesName !== STEM_NAME.test(name)) return humanitiesName ? "humanities" : "stem";
  const sample = c.sample ?? "";
  if (sample.length >= MIN_SAMPLE_CHARS) return mathDensity(sample) >= MATH_PER_1000 ? "stem" : "humanities";
  const annales = (c.annales ?? "").replace(EXAM_HEADER_NUMBERS, " ");
  if (annales.length < MIN_ANNALES_CHARS || (c.annaleTypes ?? []).some((t) => t === "calc" || t === "proof")) return "stem";
  return mathDensity(`${sample}\n${annales}`) >= MATH_PER_1000 ? "stem" : "humanities";
}

/** Symboles et motifs de calcul pour 1000 caractères. */
function mathDensity(text: string): number {
  return (text.match(MATH_TOKEN)?.length ?? 0) / (text.length / 1000);
}

/**
 * Titres LISIBLES des supports de cours (hors annales, exemples, consignes, sources hors programme,
 * noms de fichiers), à défaut de notions
 * analysées. Un titre vient d'un nom de fichier ou d'une balise <title> : assaini et
 * borné avant d'entrer dans un prompt (il n'est pas encadré comme donnée).
 */
export async function courseMaterialTitles(): Promise<string[]> {
  try {
    const rows = await q.all<{ id: number | string; title: string }>(
      `SELECT s.id, s.title FROM sources s WHERE s.type NOT IN (${EXAM_SOURCE_TYPES.map(() => "?").join(",")}) ORDER BY s.recency_weight DESC, ${await corpusOrderBy({ sources: "s" })}`,
      ...EXAM_SOURCE_TYPES,
    );
    // Ni une source hors programme, ni une archive d'organisation (thèmes des posters) : pas un sujet.
    const excluded = await excludedSourceIds();
    // Jamais un nom de fichier (« S_ance_1_…_slides_01.00.md ») : il devenait le sujet affiché d'un QCM (job 14 de HUM-285).
    const titles = rows.filter((r) => !excluded.has(Number(r.id))).map((r) => materialLabel(sanitizeCorpus(r.title).replace(/\s+/g, " ").trim().slice(0, 120)));
    return [...new Set(titles.filter((t): t is string => !!t))];
  } catch (e) {
    reportFormatFailure("format_titles", e);
    return [];
  }
}

async function corpusSample(cap = 30_000): Promise<string> {
  try {
    const rows = await q.all<{ text: string }>(
      `SELECT i.text FROM items i JOIN sources s ON s.id = i.source_id WHERE s.type NOT IN ('final','midterm') ORDER BY s.recency_weight DESC, ${await corpusOrderBy({ sources: "s", items: "i" })} LIMIT 200`,
    );
    return rows.map((r) => r.text).join("\n").slice(0, cap);
  } catch (e) {
    reportFormatFailure("format_corpus", e);
    return "";
  }
}

// ───────────────────────────── résolution ─────────────────────────────

/** Le format détecté stocké en base, avec ce que la détection hors annales y ajoute (lib/format). */
export type StoredProfile = FormatProfile & {
  basis?: FormatBasis;
  exam_kind?: ExamKind | null;
  question_count?: number | null;
  open_count?: number | null;
  evidence?: string[];
  /** Questions d'exemple officielles citées mot pour mot (style, sans annale). */
  examples?: string[];
  /** Mode de réponse que les sources disent (sans annale) ; absent ou null = elles ne le disent pas. */
  answer_mode?: AnswerMode | null;
  /** Mise en page relevée dans l'annale à la préparation (lib/exam-layout-survey) ; absent = défaut neutre. */
  layout?: SurveyedLayout;
  /**
   * Genre des annales lues par la détection (lib/format : les finals seuls quand il y en a).
   * Absent : profil détecté avant le 23/12/2026, sur des finals et des partiels mêlés.
   */
  annales_genre?: AnnalesGenre;
};

/**
 * Genre de l'examen préparé, LA règle (format, barème, poids des notions de lib/program) : celui
 * que l'étudiant a DÉCLARÉ ; sinon d'après les annales du cours, un final dès qu'il y a une annale
 * finale, un partiel quand elles le sont toutes ; null sans déclaration ni annale. Un partiel
 * déclaré, avec un final et deux partiels en annales, se prépare comme un partiel.
 */
export function examGenreOf(past: { count: number; finals: number }, declared: Pick<DeclaredFormat, "genre"> | null | undefined): AnnalesGenre | null {
  if (declared?.genre) return declared.genre;
  return past.count > 0 ? (past.finals > 0 ? "final" : "midterm") : null;
}

/**
 * Un profil d'annales vaut pour l'examen préparé s'il a été lu dans des annales du même genre :
 * le barème ou la forme d'un partiel ne s'applique jamais à un final (ni l'inverse) ; rien plutôt
 * que ça. Un profil hors annales (exemples, infos du cours) ou d'avant ce marqueur reste valable.
 */
function profileFitsExam(p: StoredProfile, genre: AnnalesGenre | null): boolean {
  if ((p.basis ?? "annales") !== "annales" || !p.annales_genre) return true;
  return p.annales_genre === genre;
}

/**
 * Dernier profil détecté (lu ici plutôt que via lib/format, qui dépend de ce module), s'il vaut pour
 * l'examen préparé (`profileFitsExam`) : tous les lecteurs du barème et de la forme passent par ici.
 */
export async function readStoredProfile(): Promise<StoredProfile | null> {
  try {
    await q.ensureTable("format_profile");
    const r = await q.get<{ json: string }>(`SELECT json FROM format_profile ORDER BY id DESC LIMIT 1`);
    if (!r) return null;
    const p = cleanProfile(JSON.parse(r.json) as StoredProfile);
    const genre = await currentExamGenre();
    if (!profileFitsExam(p, genre)) return null;
    // Le total d'un profil d'annales est celui que l'annale écrit, lu par le code ; jamais l'addition du modèle.
    // Celui de l'annale modèle d'abord (la même que la mise en page : un énoncé, jamais un corrigé), lu dans son PDF.
    // Un total imprimé qui le contredit (exercices au choix, bonus) l'emporte.
    if ((p.basis ?? "annales") !== "annales") return p;
    const scale = await printedAnnaleScale(p.annales_genre ?? genre);
    const model = modelTotal(p.layout);
    const total = model !== null && (scale?.printed == null || scale.printed === model) ? model : scale?.total ?? null;
    return { ...p, total_points: total ?? 0 };
  } catch (e) {
    reportFormatFailure("format_profile", e);
    return null;
  }
}

/**
 * Points écrits dans chacun des titres d'exercice de l'annale modèle (lib/exam-layout-survey) :
 * au moins deux, entiers et positifs (des demi-points ne se répartissent pas en sous-questions
 * entières : l'ancien chemin décide) ; null sinon.
 */
export function modelPoints(layout: SurveyedLayout | undefined): number[] | null {
  const pts = layout?.structure?.points;
  return pts && pts.length >= 2 && pts.every((x) => Number.isInteger(x) && x > 0) ? pts : null;
}

/** Total de l'annale modèle : la somme des points de ses titres d'exercice ; null sinon. */
function modelTotal(layout: SurveyedLayout | undefined): number | null {
  const pts = modelPoints(layout);
  return pts ? pts.reduce((s, x) => s + x, 0) : null;
}

/**
 * Forme de l'annale modèle d'un examen rédigé, pour les consignes synchrones des profils
 * (lib/profiles/generic) : étiquette des sous-questions et nombre de sous-questions de chaque
 * exercice, lus dans son PDF par le code (lib/exam-layout-survey). Posée par la résolution. Les
 * points viennent du cadre de l'examen (lib/exam-points), jamais de la consigne.
 */
export type AnnaleShape = { subqLabel: "N.k" | "a)" | "(a)" | "i)" | null; subqs: number[] | null };
const shapes = new Map<string, AnnaleShape>();

/** La déclaration laisse-t-elle la longueur de l'annale valable : même nombre d'exercices et même durée, ou non dits ? */
function sameLength(declared: DeclaredFormat | null | undefined, exercises: number, durationMin: number | null): boolean {
  if (!declared) return true;
  return (declared.questionCount == null || declared.questionCount === exercises) && (!declared.durationMin || !durationMin || declared.durationMin === durationMin);
}

/** La forme de l'annale modèle du cours, telle que la dernière résolution l'a lue ; null : inconnue. */
export function annaleShapeFor(courseId: string): AnnaleShape | null {
  return shapes.get(courseId) ?? null;
}

/**
 * Barème que l'annale la plus récente du genre préparé ÉCRIT (lib/exam-scale : barème par question,
 * total imprimé), lu par le code. MATH-203 (23/12/2026) : le modèle de la détection additionnait
 * 64 points pour un final de 62. La plus récente annale qui dit quelque chose de son barème décide :
 * un désaccord ou des points illisibles y donnent un total null, jamais une annale plus ancienne ni
 * le total du modèle (un total faux est pire qu'aucun). Sans annale lisible : null.
 */
async function printedAnnaleScale(genre: AnnalesGenre | null): Promise<ReturnType<typeof readPrintedScale> | null> {
  await q.ensureTable("sources");
  await q.ensureTable("items");
  const types = genre ? [genre] : ["final", "midterm"];
  const rows = await q.all<{ sid: number | string; text: string | null }>(
    `SELECT s.id sid, i.text FROM items i JOIN sources s ON s.id = i.source_id WHERE s.type IN (${types.map(() => "?").join(",")})
     ORDER BY (s.year IS NULL), s.year DESC, s.id DESC, i.id`, ...types,
  );
  const annales = new Map<string, string[]>();
  for (const r of rows) {
    const key = String(r.sid);
    if (!annales.has(key)) annales.set(key, []);
    annales.get(key)!.push(r.text ?? "");
  }
  for (const pages of annales.values()) {
    const text = pages.join("\n");
    if (saysScale(text)) return readPrintedScale(text);
  }
  return null;
}

/** Nombre lu tel quel, ou écrit en texte (« 90 », « 90 min »). */
function numberOf(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v !== "string") return null;
  const m = /^\s*(\d+(?:[.,]\d+)?)\s*(?:min(?:utes?)?\.?|pts?\.?|points?|%)?\s*$/i.exec(v);
  return m ? Number(m[1].replace(",", ".")) : null;
}

/** Une durée en minutes : un nombre, « 90 min », « 2h », « 2 h 30 », « 1h30 ». */
function minutesOf(v: unknown): number | null {
  const h = typeof v === "string" ? /^\s*(\d{1,2})\s*h(?:eures?|ours?)?\s*(\d{1,2})?\s*(?:min)?\s*$/i.exec(v) : null;
  return h ? Number(h[1]) * 60 + Number(h[2] ?? 0) : numberOf(v);
}

/** Dans [lo, hi] et arrondi, sinon 0 (« inconnu » dans un profil de format). */
const within = (n: number | null, lo: number, hi: number, round = true): number => (n !== null && n >= lo && n <= hi ? (round ? Math.round(n) : n) : 0);

/**
 * Les nombres d'un profil de format tels qu'un générateur peut s'en servir. Le modèle qui lit
 * les annales répond en texte libre : une durée négative (-90) passait le repli « déclarée ou
 * détectée » et donnait des points négatifs à chaque question ; « 2h » s'affichait « 2h min » ;
 * un nombre de questions écrit « vingt » rendait la part de QCM NaN, et tout l'examen avec. Un
 * nombre illisible ou hors bornes vaut 0, l'inconnu de ce profil (le défaut du plan s'applique).
 * Appliqué à la lecture : les profils déjà enregistrés en profitent sans nouvelle détection.
 */
export function cleanProfile<P extends FormatProfile>(p: P): P {
  if (!p || typeof p !== "object") return p;
  const types = Array.isArray(p.question_types) ? p.question_types : [];
  return {
    ...p,
    format_summary: typeof p.format_summary === "string" ? p.format_summary : "",
    duration_min: within(minutesOf(p.duration_min), 5, 600),
    total_points: within(numberOf(p.total_points), 1, 10_000, false),
    has_mcq: p.has_mcq === true || String(p.has_mcq).toLowerCase() === "true",
    question_types: types
      .filter((t) => !!t && typeof t === "object" && typeof t.type === "string")
      .map((t) => ({
        ...t,
        approx_count: within(numberOf(t.approx_count), 0, 500),
        share_pct: within(numberOf(t.share_pct), 0, 100, false),
        points_each: within(numberOf(t.points_each), 0, 1_000, false),
        note: typeof t.note === "string" ? t.note : "",
      })),
    sections: Array.isArray(p.sections) ? p.sections : [],
    topics_emphasis: Array.isArray(p.topics_emphasis) ? p.topics_emphasis : [],
  };
}

/** Genre de l'examen préparé du cours courant (`examGenreOf`) ; null sans annale. Une seule règle pour la détection et la lecture du profil. */
export async function currentExamGenre(): Promise<AnnalesGenre | null> {
  const courseId = currentCourse();
  return examGenreOf(await annales(0), courseId === DEFAULT_COURSE ? null : getCourse(courseId).examFormat);
}

/** Annales ingérées (finals, partiels) : leur nombre, et un échantillon de leur texte pour la langue (`cap` 0 : sans texte). */
async function annales(cap = 8000): Promise<{ count: number; finals: number; text: string }> {
  try {
    await q.ensureTable("sources");
    await q.ensureTable("items");
    const n = await q.get<{ n: number; finals: number }>(`SELECT count(*) n, SUM(CASE WHEN type = 'final' THEN 1 ELSE 0 END) finals FROM sources WHERE type IN ('final','midterm') AND ${EXAM_HAS_TEXT}`);
    const count = Number(n?.n ?? 0);
    const finals = Number(n?.finals ?? 0);
    if (!count || cap <= 0) return { count, finals, text: "" };
    const rows = await q.all<{ text: string }>(
      `SELECT i.text FROM items i JOIN sources s ON s.id = i.source_id WHERE s.type IN ('final','midterm') ORDER BY ${await corpusOrderBy({ sources: "s", items: "i" })} LIMIT 40`,
    );
    return { count, finals, text: rows.map((r) => r.text).join("\n").slice(0, cap) };
  } catch (e) {
    // Annales illisibles : le format retombe sur « inconnu » comme un cours sans annale.
    reportFormatFailure("format_annales", e);
    return { count: 0, finals: 0, text: "" };
  }
}

/**
 * Questions composées lues dans un profil : le champ de la détection, sinon (profils détectés
 * avant lui, CS-290 du 01/11) des sections et un résumé qui annonce « 3 à 6 sous-questions ».
 * Seulement avec des questions à choix, ou des lectures de code : un problème de calcul ou de
 * preuve à sous-questions (STEM) reste un exercice.
 */
export function blocksOf(p: Pick<FormatProfile, "format_summary" | "sections" | "total_points" | "composite" | "has_mcq">): (BlockFormat & { count: number }) | null {
  const shape = partShapeOf(p);
  if (!p.has_mcq && !shape.kinds?.includes("code_output")) return null;
  const sections = (p.sections ?? []).filter((s) => s?.name).map((s) => ({ name: String(s.name), description: String(s.description ?? "") }));
  const totalPoints = positive(p.total_points) ? p.total_points : null;
  const c = p.composite;
  if (c && positive(c.block_count)) {
    const lo = clamp(positive(c.parts_min) ? c.parts_min : PARTS_DEFAULT.partsMin, 2, 8);
    return { count: clamp(c.block_count, 1, BLOCKS_MAX), sections: sections.slice(0, BLOCKS_MAX), partsMin: lo, partsMax: clamp(positive(c.parts_max) ? c.parts_max : lo, lo, 8), totalPoints, ...shape };
  }
  const text = [p.format_summary, ...sections.map((s) => s.description)].join(" ");
  const m = /(\d)\s*(?:à|a|-|–|to)\s*(\d)\s*(?:sous-questions|sub-?questions)/i.exec(text);
  if (!m || sections.length < 2) return null;
  const lo = clamp(Number(m[1]), 2, 8);
  return { count: Math.min(sections.length, BLOCKS_MAX), sections: sections.slice(0, BLOCKS_MAX), partsMin: lo, partsMax: clamp(Number(m[2]), lo, 8), totalPoints, ...shape };
}

/**
 * Forme des sous-questions lue dans le profil ; seuls les champs lisibles sont posés. Le nombre
 * d'options est celui des choix uniques DES questions composées : une section de QCM vrai/faux à
 * côté ne l'impose pas aux blocs.
 */
function partShapeOf(p: Pick<FormatProfile, "composite">): PartShape {
  const c = p.composite;
  const kinds = [...new Set(c?.part_kinds ?? [])].filter((k): k is BlockPartKind => (BLOCK_PART_KINDS as readonly string[]).includes(k));
  const codeLanguage = String(c?.code_language ?? "").trim().toLowerCase().replace(/[^a-z0-9+#]/g, "").slice(0, 20);
  const points = Object.fromEntries((c?.part_points ?? [])
    .filter((pp) => (BLOCK_PART_KINDS as readonly string[]).includes(pp?.kind) && Number.isInteger(pp?.points) && pp.points >= 1 && pp.points <= 50)
    .map((pp) => [pp.kind, pp.points]));
  return shapeOf({ kinds: kinds.length ? kinds : undefined, options: optionsOf({ options_per_question: c?.scq_options }) ?? undefined, codeLanguage: codeLanguage || undefined, points: Object.keys(points).length ? points : undefined });
}

/** La forme des sous-questions d'un format à questions composées, sans le reste. */
const shapeOf = ({ kinds, options, codeLanguage, points }: PartShape): PartShape => ({ ...(kinds ? { kinds } : {}), ...(options ? { options } : {}), ...(codeLanguage ? { codeLanguage } : {}), ...(points ? { points } : {}) });

/** Nombre d'options d'un profil détecté, s'il est plausible ; sinon null (inconnu). */
function optionsOf(p: Pick<FormatProfile, "options_per_question">): number | null {
  const n = p.options_per_question;
  return typeof n === "number" && Number.isInteger(n) && n >= OPTIONS_MIN && n <= OPTIONS_MAX ? n : null;
}

/** Format lu dans des annales. `declared` : la déclaration du cours, pour ce que les annales ne disent pas (mode, durée). */
function fromAnnalesProfile(p: FormatProfile, language: string, discipline: Discipline, declared: DeclaredFormat | null): ExamFormat {
  const types = p.question_types ?? [];
  const qcmShare = types.filter((t) => t.type === "scq" || t.type === "mcq").reduce((s, t) => s + (t.approx_count || 0), 0);
  const documents = (DOCUMENT_RULES as readonly string[]).includes(p.documents ?? "") ? (p.documents as DocumentRule) : null;
  // Durée déclarée (l'épreuve de cette année), sinon celle de l'annale ; illisible (0) = inconnue (audit 3, P1-3).
  // Résumé écrit par le code (describe) : celui du modèle additionnait lui-même le barème (64 points
  // pour un final de 62, MATH-203) et ne comptait que les QCM d'une épreuve mixte.
  const base = { basis: "annales" as const, durationMin: declared?.durationMin || p.duration_min || null, language, discipline, evidence: [], documents, ...(positive(p.total_points) ? { totalPoints: p.total_points } : {}) };
  const composite = blocksOf(p);
  if (composite) {
    const { count, ...blocks } = composite;
    return make({ ...base, kind: "composite", questionCount: count, openCount: null, blocks });
  }
  if (!p.has_mcq) {
    // Le nombre de questions de l'annale, et sa forme : 1 à 3 sujets tout ouverts dans un cours de
    // sciences humaines sont des dissertations. Avant, ce chemin ne lisait pas les types : 6 problèmes
    // sortaient en 4, 2 dissertations en problèmes à sous-questions (audit 3, P1-6 et P1-7).
    const written = types.filter((t) => t.type !== "scq" && t.type !== "mcq");
    const count = written.reduce((s, t) => s + (t.approx_count || 0), 0);
    const essay = count > 0 && count <= 3 && discipline === "humanities" && written.every((t) => t.type === "open");
    return make({ ...base, kind: essay ? "essay" : "exercises", questionCount: count > 0 ? clamp(count, 1, EXERCISES_MAX) : null, openCount: null });
  }
  // Le nombre de l'annale, borné à QCM_MAX seulement (audit 3, P0-4 : une annale de 40 QCM
  // sortait en 20, un quiz de 5 en 8) ; inconnu → le défaut du plan.
  const questionCount = qcmShare > 0 ? clamp(qcmShare, 1, QCM_MAX) : null;
  // Les questions écrites de l'annale (ouvertes, calcul, preuve) deviennent des ouvertes ; aucune
  // n'est inventée : une annale qui n'en a pas donne un examen 100 % QCM.
  const written = types.filter((t) => t.type === "open" || t.type === "calc" || t.type === "proof").reduce((s, t) => s + (t.approx_count || 0), 0);
  const openCount = Math.min(3, Math.max(0, written));
  const kind = openCount > 0 ? "mixed" : "qcm";
  const answerMode = annalesAnswerMode(p) ?? declared?.answerMode ?? "mixed";
  return make({ ...base, kind, questionCount, openCount, answerMode, optionsPerQuestion: optionsOf(p) });
}

/** Le format vient des annales ou elles le complètent : leur profil (barème, style) s'applique. */
export function usesAnnales(f: Pick<ExamFormat, "basis" | "withAnnales"> | null | undefined): boolean {
  return f?.basis === "annales" || !!f?.withAnnales;
}

/** Même famille d'épreuve : les nombres et la forme de l'une valent pour l'autre (QCM et mixte sont des QCM). */
const sameFamily = (a: ExamKind | null, b: ExamKind | null) => a === b || (hasChoices(a) && hasChoices(b));

/**
 * Format DÉCLARÉ, complété par le profil d'annales du même genre quand il y en a un. Ce que
 * l'étudiant a dit (type, nombre, durée, mode de réponse) l'emporte toujours ; les annales ne
 * donnent que ce qu'il n'a pas dit, et seulement pour une épreuve de la même famille : le nombre,
 * le barème, la forme des questions composées, les ouvertes d'un mixte, les options d'un QCM, le
 * mode de réponse. La durée et les documents permis, qui ne dépendent pas de la forme, viennent de
 * l'annale quelle que soit la famille. `withAnnales` n'est posé que si un champ en vient vraiment.
 * PHYS-114 (23/12/2026) : 4 exercices en 180 min déclarés, l'annale en disait 3 sur 75 points, et
 * c'est elle que Cortex annonçait.
 */
function fromDeclared(declared: DeclaredFormat, annalesProfile: FormatProfile | null, language: string, discipline: Discipline, sourcesMode: AnswerMode | null | undefined): ExamFormat {
  const a = annalesProfile ? fromAnnalesProfile(annalesProfile, language, discipline, declared) : null;
  const same = !!a && sameFamily(declared.kind, a.kind);
  const choices = hasChoices(declared.kind);
  const fromAnnales = annalesProfile && same ? annalesAnswerMode(annalesProfile) : null;
  const blocks = declared.kind === "composite" ? (same && a?.blocks ? { ...a.blocks, totalPoints: sameCountOf(declared, a) ? a.blocks.totalPoints : null } : { sections: [], ...PARTS_DEFAULT, totalPoints: null }) : undefined;
  const borrowed = same || (!declared.durationMin && !!a?.durationMin) || !!a?.documents;
  // Le barème de l'annale ne vaut que pour autant de questions qu'elle en a : 4 exercices déclarés
  // ne font pas les 75 points d'une annale à 3 (note de revue de #102). Rien plutôt qu'un total faux.
  const sameCount = same && sameCountOf(declared, a!);
  return make({
    basis: "declared", ...(borrowed ? { withAnnales: true as const } : {}),
    kind: declared.kind,
    questionCount: declared.questionCount ?? (same ? a!.questionCount : null),
    // Les ouvertes déclarées l'emportent ; sinon celles des annales (comportement des formats déjà enregistrés).
    openCount: declared.kind === "mixed" ? declared.openCount ?? (a?.kind === "mixed" ? a.openCount : null) : null,
    durationMin: declared.durationMin ?? a?.durationMin ?? null,
    language, discipline, evidence: [],
    ...(blocks ? { blocks } : {}),
    answerMode: choices ? declared.answerMode ?? fromAnnales ?? sourcesMode ?? DEFAULT_ANSWER_MODE : null,
    ...(choices && same && a?.optionsPerQuestion ? { optionsPerQuestion: a.optionsPerQuestion } : {}),
    ...(a?.documents ? { documents: a.documents } : {}),
    ...(sameCount && a?.totalPoints ? { totalPoints: a.totalPoints } : {}),
  });
}

/**
 * La déclaration annonce la même épreuve que l'annale : même type (un QCM déclaré n'a pas les
 * ouvertes d'une annale mixte, que son total compte) et même nombre de questions, ou aucun.
 */
const sameCountOf = (declared: DeclaredFormat, a: ExamFormat) =>
  declared.kind === a.kind && (declared.questionCount === null || declared.questionCount === a.questionCount) && (declared.openCount === undefined || declared.openCount === a.openCount);

const ANSWER_LABEL: Record<AnswerMode, string> = { single: "à réponse unique", multiple: "à réponses multiples", mixed: "à réponse unique ou multiple" };

function describe(f: Omit<ExamFormat, "summary">): string {
  if (!f.kind) return "Format inconnu";
  const choices = f.answerMode && hasChoices(f.kind) ? `QCM ${ANSWER_LABEL[f.answerMode]}` : null;
  const parts = [choices ? (f.kind === "mixed" ? `${choices} + questions ouvertes` : choices) : KIND_LABEL[f.kind]];
  if (f.kind === "composite") parts[0] = `${f.questionCount ? `${f.questionCount} ` : ""}questions composées (scénario + ${f.blocks ? `${f.blocks.partsMin} à ${f.blocks.partsMax}` : "plusieurs"} sous-questions)`;
  else if (f.kind === "mixed" && f.questionCount) parts.push(mixedCountLabel(f.questionCount, f.openCount));
  else if (f.kind === "mixed" && positive(f.openCount)) parts.push(`${f.openCount} question${f.openCount > 1 ? "s" : ""} ouverte${f.openCount > 1 ? "s" : ""}`);
  else if (f.questionCount) parts.push(`${f.questionCount} ${f.kind === "exercises" || f.kind === "essay" || f.kind === "oral" ? "sujet(s)" : "questions"}`);
  if (f.durationMin) parts.push(`${f.durationMin} min`);
  if (f.totalPoints) parts.push(`${f.totalPoints} points`);
  const from = { annales: "d'après les annales", declared: f.withAnnales ? "déclaré, complété par les annales" : "déclaré", sample_questions: "d'après les questions d'exemple officielles", course_info: "d'après les infos du cours", unknown: "" }[f.basis];
  return `${parts.join(", ")} (${from}, en ${f.language})`;
}

/**
 * Composition d'une épreuve mixte : « 12 QCM + 3 questions ouvertes », jamais « 12 questions »
 * (MATH-203 : 15 questions dont 12 QCM s'affichaient « 12 questions »). Ouvertes inconnues : « 12 QCM ».
 */
export function mixedCountLabel(qcm: number, open: number | null | undefined): string {
  return positive(open) ? `${qcm} QCM + ${open} question${open > 1 ? "s" : ""} ouverte${open > 1 ? "s" : ""}` : `${qcm} QCM`;
}

function make(f: Omit<ExamFormat, "summary">, summary?: string): ExamFormat {
  return { ...f, summary: summary || describe(f) };
}

/**
 * Dernier format résolu, PAR COURS, dans ce process. L'identifiant d'un cours est unique
 * et appartient à un seul compte : rien ne passe d'un compte à l'autre. Borné : le
 * serveur Next vit longtemps et sert beaucoup de cours.
 */
const memo = new Map<string, ExamFormat>();
const MEMO_MAX = 500;

/**
 * Ce qu'on sait du format d'examen du cours COURANT, et d'où on le sait.
 * Ordre : format déclaré, complété par les annales du même genre (`fromDeclared`) > annales
 * (format détecté) > annales au format pas encore détecté (comportement historique : exercices)
 * > questions d'exemple officielles > infos de cours > inconnu. Un profil lu dans des annales
 * d'un autre genre (partiels pour un final) ne sert pas (`readStoredProfile`). La langue est celle
 * du cours, sauf langue déclarée, ou annales (à défaut, supports) écrits dans une autre langue.
 */
export async function resolveExamFormat(): Promise<ExamFormat> {
  const courseId = currentCourse();
  const course = getCourse(courseId);
  const declared = course.examFormat;
  const past = await annales();
  const hasAnnales = past.count > 0;
  // Langue : déclarée > celle des annales > celle du cours > celle des supports > anglais. Un cours
  // créé sans langue (« ») garde celle qu'on détecte. Le « fr » posé par défaut à la création avant
  // cette détection ne vaut pas déclaration : les supports passent devant (un cours espagnol créé
  // sans langue sortait ses examens en français).
  const sample = await corpusSample();
  const fromAnnales = past.text ? detectLanguage(past.text) : null;
  const fromMaterials = detectLanguage(sample);
  const detected = fromAnnales || fromMaterials;
  if (!course.language && detected) await keepCourseLanguage(courseId, detected);
  const courseLanguage = course.language && course.language !== "fr" ? course.language : null;
  const language = declared?.language || fromAnnales || courseLanguage || fromMaterials || course.language || FALLBACK_LANGUAGE;
  const stored = await readStoredProfile();
  const discipline = inferDiscipline({ code: course.examCode, name: course.examName, sample, annales: past.text, annaleTypes: stored?.question_types?.map((t) => t.type) });
  const basisOf = (p: StoredProfile) => p.basis ?? "annales";

  let format: ExamFormat;
  if (courseId === DEFAULT_COURSE) {
    // Format historique figé (calcul / trace / figures) : jamais re-détecté.
    format = make({ basis: "annales", kind: "exercises", questionCount: null, openCount: null, durationMin: course.durationMin, language, discipline: "stem", evidence: [] });
  } else if (declared) {
    // Mode non déclaré : celui des annales du même genre, sinon celui que disent les sources (détection sans annale), sinon réponse unique.
    const fromSources = stored && basisOf(stored) !== "annales" ? stored.answer_mode : null;
    format = fromDeclared(declared, hasAnnales && stored && basisOf(stored) === "annales" ? stored : null, language, discipline, fromSources);
  } else if (hasAnnales && stored && basisOf(stored) === "annales") {
    format = fromAnnalesProfile(stored, language, discipline, null);
  } else if (hasAnnales) {
    format = make({ basis: "annales", kind: "exercises", questionCount: null, openCount: null, durationMin: null, language, discipline, evidence: [] });
  } else if (stored && (basisOf(stored) === "sample_questions" || basisOf(stored) === "course_info") && stored.exam_kind) {
    const blocks = stored.exam_kind === "composite" ? blocksOf(stored) : null;
    format = make({
      basis: basisOf(stored), kind: stored.exam_kind, questionCount: stored.question_count ?? blocks?.count ?? null, openCount: stored.open_count ?? null,
      durationMin: stored.duration_min || null, language, discipline, evidence: stored.evidence ?? [],
      ...(stored.exam_kind === "composite" ? { blocks: blocks ? { sections: blocks.sections, partsMin: blocks.partsMin, partsMax: blocks.partsMax, totalPoints: blocks.totalPoints, ...shapeOf(blocks) } : { sections: [], ...PARTS_DEFAULT, totalPoints: null } } : {}),
      answerMode: hasChoices(stored.exam_kind) ? stored.answer_mode ?? DEFAULT_ANSWER_MODE : null,
    });
  } else {
    format = make({ basis: "unknown", kind: null, questionCount: null, openCount: null, durationMin: null, language, discipline, evidence: [] }, "Format inconnu");
  }
  memo.delete(courseId);
  // Partiel préparé (déclaré, ou annales toutes partielles) : l'examen blanc est un partiel (« Midterm exam »), pas un final (audit 1, P1-8).
  if (courseId !== DEFAULT_COURSE && examGenreOf(past, declared) === "midterm") format = { ...format, genre: "midterm" };
  memo.set(courseId, format);
  if (memo.size > MEMO_MAX) memo.delete(memo.keys().next().value!);
  // Forme de l'annale modèle : seulement pour un examen rédigé que les annales décrivent (jamais cs-202, figé).
  shapes.delete(courseId);
  const layout = stored && basisOf(stored) === "annales" ? stored.layout : undefined;
  if (courseId !== DEFAULT_COURSE && hasAnnales && layout?.model && (format.kind === "exercises" || format.kind === null)) {
    // Une déclaration qui contredit l'annale (autre nombre d'exercices, autre durée) l'emporte aussi sur la
    // longueur ; déclarer la même chose que l'annale, ou ce qu'elle tait, n'y change rien.
    const subqs = layout.structure?.subqs ?? null;
    shapes.set(courseId, { subqLabel: layout.subq?.label ?? null, subqs: subqs && sameLength(declared, subqs.length, stored?.duration_min || null) ? subqs : null });
    if (shapes.size > MEMO_MAX) shapes.delete(shapes.keys().next().value!);
  }
  // L'ordre des annales (lib/exam-layout-model), l'annale relevée d'abord, pour les lectures synchrones (lib/course-vision).
  if (courseId !== DEFAULT_COURSE && courseId === currentCourse()) await refsByModelRule(examGenreOf(past, declared), stored?.layout?.model ?? null);
  return format;
}

/** Langue d'un cours qui n'en a pas (créé sans langue), sans annale qui la dise. */
const FALLBACK_LANGUAGE = "en";

/**
 * Enregistre la langue détectée d'un cours créé sans langue (l'interface la montre, les rendus
 * synchrones la lisent) ; un échec ne bloque pas la génération.
 */
async function keepCourseLanguage(courseId: string, language: string): Promise<void> {
  await updateCourseRow(courseId, getCourse(courseId).ownerUserId, { language })
    .then(() => reloadCourses())
    .catch((e) => console.warn(`[exam-format] langue détectée (${language}) non enregistrée pour ${courseId} : ${(e as Error).message}`));
}

/**
 * Langue de l'examen, en SYNCHRONE, pour les consignes des profils (construites
 * de façon synchrone au cœur du moteur) : celle de la dernière résolution du
 * cours dans ce process — le worker résout toujours avant de générer —, sinon
 * la langue déclarée, sinon celle du cours.
 */
export function examLanguageFor(courseId: string): string {
  return formatContextFor(courseId).language;
}

/**
 * Nom de la langue du cours courant (« français »), pour les libellés des notions qu'en tire la
 * préparation. Celle de l'examen RÉSOLU (annales, déclaration) : examLanguageFor, synchrone, ne
 * lit que la dernière résolution de ce process ou la fiche du cours.
 */
export async function courseLanguageName(): Promise<string> {
  return languageName(await courseLanguage())[1];
}

/** Code de la langue de l'examen RÉSOLU du cours courant (annales, déclaration, supports). */
export async function courseLanguage(): Promise<string> {
  return (await resolveExamFormat().catch((e) => { reportFormatFailure("format_resolve", e); return null; }))?.language ?? examLanguageFor(currentCourse());
}

/**
 * Ce que les profils génériques lisent du format, en SYNCHRONE : la dernière
 * résolution du cours dans ce process, sinon la déclaration, la langue et le
 * code du cours (discipline sans échantillon de corpus).
 */
export function formatContextFor(courseId: string): { kind: ExamKind | null; language: string; discipline: Discipline; durationMin: number | null; documents: DocumentRule | null; totalPoints: number | null; genre?: "midterm" } {
  const known = memo.get(courseId);
  const c = getCourse(courseId);
  // Documents permis : la déclaration, sinon ce que l'annale écrit ; jamais deviné.
  const documents = c.examFormat?.documents ?? known?.documents ?? null;
  if (known) return { kind: known.kind, language: known.language, discipline: known.discipline, durationMin: known.durationMin, documents, totalPoints: known.totalPoints ?? known.blocks?.totalPoints ?? null, ...(known.genre ? { genre: known.genre } : {}) };
  // Pas encore résolu dans ce process : le genre déclaré vaut déjà (les annales, elles, attendent la résolution).
  return { kind: c.examFormat?.kind ?? null, language: c.examFormat?.language || c.language || FALLBACK_LANGUAGE, discipline: inferDiscipline({ code: c.examCode, name: c.examName }), durationMin: c.examFormat?.durationMin ?? null, documents, totalPoints: null, ...(c.examFormat?.genre === "midterm" ? { genre: "midterm" as const } : {}) };
}

/**
 * Barème et durée d'un examen généré : la durée du format résolu (annales, déclaration), sinon
 * celle du cours ; le total des annales s'il est connu, sinon un point par minute (180 points en
 * 3 h, le ratio historique). Plus jamais « ~180 points, 3 h » pour un midterm de 75 min.
 */
export function examBudgetFor(courseId: string): { minutes: number; points: number } {
  const f = formatContextFor(courseId);
  // Budget interne de génération seulement : les gardes lisent `durationOf` et n'affichent jamais
  // ce repli historique quand la durée du format est inconnue.
  const minutes = f.durationMin ?? getCourse(courseId).durationMin ?? 180;
  return { minutes, points: f.totalPoints ?? minutes };
}

/** Durée lisible dans un prompt : « 3 h » en heures pleines, sinon « 75 min ». */
export function durationLabel(min: number): string {
  return min % 60 === 0 ? `${min / 60} h` : `${min} min`;
}

/**
 * Format demandé explicitement pour UN examen (connecteur : `format`). Il l'emporte
 * sur le format du cours, annales comprises : celui-ci n'est qu'un DÉFAUT (job 9 de
 * CS-290 : « QCM seulement » demandé, 3 ouvertes imposées par l'annale mixte). « QCM »
 * demandé = QCM seuls, aucune ouverte ; le nombre de questions du cours reste quand il
 * vaut pour ce type. Appliqué à l'identique au devis, au lancement et dans le worker
 * (la demande voyage dans la cible du job, `kind`).
 */
export function requestedFormat(format: ExamFormat, kind: ExamKind | null | undefined): ExamFormat {
  if (!kind) return format;
  const sameType = kind === "qcm" ? format.kind === "qcm" || format.kind === "mixed" : format.kind === kind;
  return {
    ...format, basis: "declared", kind,
    questionCount: sameType ? format.questionCount : null,
    openCount: kind === "qcm" ? 0 : kind === "mixed" && sameType ? format.openCount : null,
    blocks: kind === "composite" ? (sameType && format.blocks ? format.blocks : { sections: [], ...PARTS_DEFAULT, totalPoints: null }) : null,
    summary: `${KIND_LABEL[kind]} (demandé pour cet examen, en ${format.language})`,
  };
}

/** Le `kind` d'une cible de job d'examen (JSON), s'il en porte un valide. */
export function targetKind(target: string | null | undefined): ExamKind | null {
  try {
    const k = target ? (JSON.parse(target) as { kind?: unknown }).kind : null;
    return typeof k === "string" && (EXAM_KINDS as readonly string[]).includes(k) ? (k as ExamKind) : null;
  } catch {
    return null;
  }
}

/**
 * Durée de l'épreuve du cours courant, en minutes : celle du format résolu (annale, sinon
 * déclaration ; CS-202 : sa fiche). null = inconnue : la garde n'en écrit aucune, jamais de
 * défaut (audit 3, P1-3 et P1-4 : « 180 minutes » pour un QCM déclaré de 75).
 */
export async function examDurationMin(): Promise<number | null> {
  const known = await resolveExamFormat().catch((e) => { reportFormatFailure("format_resolve", e); return null; });
  return durationOf(known ?? formatContextFor(currentCourse()));
}

/** La durée d'un format, si elle est connue (0 ou absente : inconnue). */
export function durationOf(f: { durationMin: number | null }): number | null {
  return positive(f.durationMin) ? f.durationMin : null;
}

/** true si l'examen blanc du cours courant part au générateur QCM (QCM ou mixte). */
export async function isQcmCourse(): Promise<boolean> {
  return planMockExam(await resolveExamFormat(), {}).generator === "qcm";
}
