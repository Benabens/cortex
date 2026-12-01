import crypto from "node:crypto";
import { currentUser } from "@/db/context";
import { getCourse } from "@/lib/courses";
import { getExamDna, type ExamDna } from "@/lib/exam-dna";
import { resolveExamFormat, type AnswerMode, type BlockPartKind, type DocumentRule, type ExamFormat, type ExamKind, type FormatBasis } from "@/lib/exam-format";
import type { MoldKind } from "@/lib/molds";
import { listExamSourceRows } from "@/lib/sources";
import { parseHeader } from "./note-format";
import { readNote, writeNote } from "./notes";
import { examFieldsFor, getProfile, type FieldValue } from "./profile";

/**
 * CE QUI TOMBE (B13, méthode) — ce que Cortex sait de l'examen d'un cours, au format du dossier
 * matière (`notes/ce-qui-tombe.md`). Rien n'est recalculé ni généré par un modèle ici : le format
 * résolu (lib/exam-format : déclaré > annales > …), l'ADN d'examen (lib/exam-dna : gestes qui
 * reviennent, figures, pièges) et les annales qui calibrent, mis en forme.
 *
 * Écrit en fin de préparation du cours (scripts/run-job.ts) comme une note « écrite par Cortex »
 * (`genere_par: cortex` + `empreinte:` du contenu dans l'en-tête) : l'étudiant la rapatrie (to_pull).
 * La copie n'est remplacée que si elle est encore exactement ce que Cortex a écrit (empreinte juste) ;
 * une version retouchée par l'étudiant ne l'est jamais : l'analyse va alors à côté, dans
 * `notes/ce-qui-tombe-cortex.md` (même règle pour ce fichier-là : retouché, il n'est plus réécrit).
 */

export const WHAT_COMES_UP_PATH = "notes/ce-qui-tombe.md";
export const WHAT_COMES_UP_BESIDE_PATH = "notes/ce-qui-tombe-cortex.md";
const GENERATED_BY = "cortex";
/** Champs de la fiche (`courses.<id>.exam.*`) repris tels quels : ce que l'étudiant a dit des règles. */
const PROFILE_RULES = ["grading", "penalty", "allowed_documents", "calculator", "weight", "rules"] as const;

type Lang = "fr" | "en";

const KIND: Record<Lang, Record<ExamKind, string>> = {
  fr: { qcm: "QCM", exercises: "exercices", mixed: "QCM + questions ouvertes", composite: "questions composées", essay: "dissertation", oral: "oral" },
  en: { qcm: "multiple choice", exercises: "exercises", mixed: "multiple choice + open questions", composite: "composite questions", essay: "essay", oral: "oral" },
};

const MOLD: Record<Lang, Record<MoldKind, string>> = {
  fr: {
    statement_truefalse: "juger des affirmations (vrai / faux)", equivalence_except_one: "trouver l'intrus parmi des énoncés équivalents",
    figure_reading: "lire une figure", applied_scenario: "scénario appliqué", formula_computation: "calcul par formule",
    code_trace: "tracer du code", table_fill: "remplir un tableau", proof_analysis: "analyser une preuve", design: "concevoir", derivation: "dérivation / démonstration",
  },
  en: {
    statement_truefalse: "judge statements (true / false)", equivalence_except_one: "find the odd one among equivalent statements",
    figure_reading: "read a figure", applied_scenario: "applied scenario", formula_computation: "formula computation",
    code_trace: "trace code", table_fill: "fill a table", proof_analysis: "analyse a proof", design: "design", derivation: "derivation / proof",
  },
};

const PART: Record<Lang, Record<BlockPartKind, string>> = {
  fr: { scq: "question à choix", short: "réponse courte", code_output: "sortie de code" },
  en: { scq: "choice question", short: "short answer", code_output: "code output" },
};

const T = {
  fr: {
    title: "Ce qui tombe", format: "Format", source: "Source du format", sections: "Sections et barème", molds: "Gestes qui reviennent",
    moldHead: "| Geste | Exercices | Part |", classified: (n: number, t: number) => `Classés sur ${n} exercices d'annales (${t} au total).`,
    figures: "Figures", figureLine: (p: number, e: number) => `${p} % des pages d'annales portent une figure ; ${e} % des exercices s'y réfèrent.`,
    traps: "Difficulté et pièges", exams: "Annales qui calibrent", noYear: "année inconnue",
    count: (n: number) => `${n} questions ou exercices`, duration: (m: number) => `${m} min`, points: (p: number) => `${p} points`,
    docs: { none: "aucun document", notes: "notes permises", open: "documents libres" } satisfies Record<DocumentRule, string>,
    basis: { declared: "déclaré par l'étudiant", annales: "déduit des annales", sample_questions: "déduit d'exemples de questions", course_info: "déduit des infos du cours", unknown: "inconnu" } satisfies Record<FormatBasis, string>,
    answer: { single: "une seule bonne réponse", multiple: "plusieurs bonnes réponses possibles", mixed: "une ou plusieurs bonnes réponses selon la question" } satisfies Record<AnswerMode, string>,
    parts: (min: number, max: number) => `${min === max ? min : `${min} à ${max}`} parties par question`,
    pointsPer: "Points par partie", rules: "Barème et règles (dits par l'étudiant)",
    rule: { grading: "Barème", penalty: "Pénalité", allowed_documents: "Documents", calculator: "Calculatrice", weight: "Poids", rules: "Règles" } satisfies Record<(typeof PROFILE_RULES)[number], string>,
    footer: (day: string) => `_Écrit par Cortex le ${day} à partir des annales et du format du cours. Tu peux retoucher cette note : Cortex le verra et écrira ses analyses suivantes à côté (ce-qui-tombe-cortex.md)._`,
  },
  en: {
    title: "What comes up", format: "Format", source: "Where the format comes from", sections: "Sections and grading", molds: "Recurring moves",
    moldHead: "| Move | Exercises | Share |", classified: (n: number, t: number) => `Classified over ${n} past-exam exercises (${t} in all).`,
    figures: "Figures", figureLine: (p: number, e: number) => `${p}% of past-exam pages carry a figure; ${e}% of exercises refer to one.`,
    traps: "Difficulty and traps", exams: "Past exams that calibrate", noYear: "year unknown",
    count: (n: number) => `${n} questions or exercises`, duration: (m: number) => `${m} min`, points: (p: number) => `${p} points`,
    docs: { none: "no documents", notes: "notes allowed", open: "open book" } satisfies Record<DocumentRule, string>,
    basis: { declared: "declared by the student", annales: "deduced from past exams", sample_questions: "deduced from sample questions", course_info: "deduced from course information", unknown: "unknown" } satisfies Record<FormatBasis, string>,
    answer: { single: "one correct answer", multiple: "several correct answers possible", mixed: "one or several correct answers depending on the question" } satisfies Record<AnswerMode, string>,
    parts: (min: number, max: number) => `${min === max ? min : `${min} to ${max}`} parts per question`,
    pointsPer: "Points per part", rules: "Grading and rules (as the student gave them)",
    rule: { grading: "Grading", penalty: "Penalty", allowed_documents: "Documents", calculator: "Calculator", weight: "Weight", rules: "Rules" } satisfies Record<(typeof PROFILE_RULES)[number], string>,
    footer: (day: string) => `_Written by Cortex on ${day} from the past exams and the course format. You can edit this note: Cortex will notice and write its next analyses beside it (ce-qui-tombe-cortex.md)._`,
  },
};

export type WhatComesUpInput = {
  matiere: string; format: ExamFormat; dna: ExamDna | null; exams: Array<{ title: string; year: number | null }>; day: string;
  /** Ce que la fiche de l'étudiant dit de l'examen (`courses.<id>.exam.*`). */
  rules?: Record<string, FieldValue>;
};

/** La note au format B5, ou null quand Cortex ne sait rien de l'examen (ni format, ni ADN, ni annale). */
export function renderWhatComesUp({ matiere, format, dna, exams, day, rules = {} }: WhatComesUpInput): string | null {
  const molds = (dna?.molds ?? []).filter((m) => m.count > 0);
  if (format.basis === "unknown" && !molds.length && !exams.length) return null;
  const lang: Lang = format.language === "fr" ? "fr" : "en";
  const t = T[lang];
  const out = [`# ${t.title} — ${matiere}`, ""];

  const points = format.totalPoints ?? format.blocks?.totalPoints ?? null;
  const facts = [
    format.kind ? KIND[lang][format.kind] : null,
    format.questionCount ? t.count(format.questionCount) : null,
    format.durationMin ? t.duration(format.durationMin) : null,
    points ? t.points(points) : null,
    format.documents ? t.docs[format.documents] : null,
  ].filter(Boolean);
  out.push(`## ${t.format}`, "", format.summary);
  if (facts.length) out.push("", `- ${facts.join(" · ")}`);
  if (format.answerMode) out.push(`- ${t.answer[format.answerMode]}`);
  out.push(`- ${t.source} : ${t.basis[format.basis]}`, "");

  const blocks = format.blocks;
  if (blocks?.sections.length) {
    out.push(`## ${t.sections}`, "", ...blocks.sections.map((s) => `- **${s.name}** : ${s.description}`));
    if (blocks.partsMax > 0) out.push(`- ${t.parts(blocks.partsMin, blocks.partsMax)}`);
    const per = Object.entries(blocks.points ?? {}) as Array<[BlockPartKind, number]>;
    if (per.length) out.push(`- ${t.pointsPer} : ${per.map(([k, p]) => `${PART[lang][k]} ${p}`).join(" · ")}`);
    out.push("");
  }
  const said = PROFILE_RULES.filter((k) => rules[k] !== undefined && String(rules[k]).trim());
  if (said.length) out.push(`## ${t.rules}`, "", ...said.map((k) => `- ${t.rule[k]} : ${String(rules[k])}`), "");
  if (molds.length) {
    out.push(`## ${t.molds}`, "", t.moldHead, "|---|---|---|",
      ...[...molds].sort((a, b) => b.count - a.count).map((m) => `| ${MOLD[lang][m.mold] ?? m.mold} | ${m.count} | ${m.share_pct} % |`),
      "", t.classified(dna!.totals.classified, dna!.totals.exercises), "");
  }
  if (dna && dna.figures.pages_scanned > 0 && dna.figures.figure_share_pct > 0) {
    out.push(`## ${t.figures}`, "", t.figureLine(dna.figures.figure_share_pct, dna.figures.exercises_with_figure_pct));
    out.push(...dna.figures.kinds.slice(0, 6).map((k) => `- ${k.kind} (${k.count})${k.shows.length ? ` : ${k.shows.slice(0, 3).join(", ")}` : ""}`), "");
  }
  if (dna?.difficulty && (dna.difficulty.summary || dna.difficulty.typical_traps.length)) {
    out.push(`## ${t.traps}`, "");
    if (dna.difficulty.summary) out.push(dna.difficulty.summary, "");
    if (dna.difficulty.typical_traps.length) out.push(...dna.difficulty.typical_traps.slice(0, 10).map((x) => `- ${x}`), "");
  }
  if (exams.length) {
    out.push(`## ${t.exams}`, "", ...exams.slice(0, 30).map((e) => `- ${e.title} (${e.year ?? t.noYear})`), "");
  }
  out.push(t.footer(day), "");
  const body = out.join("\n") + "\n";
  const header = ["---", `matiere: ${matiere}`, "type: ce-qui-tombe", "semaine: -", `maj: ${day}`, `genere_par: ${GENERATED_BY}`];
  return `${header.join("\n")}\nempreinte: ${fingerprint(`${header.join("\n")}\n---\n\n${body}`)}\n---\n\n${body}`;
}

const fingerprint = (s: string) => crypto.createHash("sha256").update(s, "utf8").digest("hex").slice(0, 16);
const EMPREINTE_LINE = /^empreinte: .*\n/m;

/** Encore exactement ce que Cortex a écrit : son en-tête le dit et l'empreinte du reste tient. */
function untouchedByStudent(content: string): boolean {
  const h = parseHeader(content);
  return h?.genere_par === GENERATED_BY && !!h.empreinte && fingerprint(content.replace(EMPREINTE_LINE, "")) === h.empreinte;
}

/** Même note au jour près : la date seule ne justifie pas une nouvelle version à rapatrier. */
const withoutDay = (s: string) => s.replace(/^maj: .*$/m, "").replace(EMPREINTE_LINE, "").replace(/^_(?:Écrit par|Written by) Cortex .*$/m, "");

/**
 * Écrit « ce qui tombe » dans la copie du cours COURANT (compte courant : sa fiche donne les règles
 * dites). Rend le chemin écrit, ou null (rien à dire, rien de changé, ou les deux notes retouchées
 * par l'étudiant). L'appelant (fin de préparation) ne la laisse jamais faire échouer le job.
 */
export async function writeWhatComesUp(courseId: string, day = new Date().toISOString().slice(0, 10)): Promise<string | null> {
  const course = getCourse(courseId);
  const [format, dna, exams, profile] = await Promise.all([
    resolveExamFormat(), getExamDna(), listExamSourceRows().catch(() => []), getProfile(currentUser()).catch(() => null),
  ]);
  const rules = profile ? examFieldsFor(profile, course) : {};
  const text = renderWhatComesUp({ matiere: course.examCode || course.name || course.id, format, dna, exams, day, rules });
  if (!text) return null;
  for (const path of [WHAT_COMES_UP_PATH, WHAT_COMES_UP_BESIDE_PATH]) {
    const cur = await readNote(path);
    if (cur && !untouchedByStudent(cur.content)) continue;
    if (cur && withoutDay(cur.content) === withoutDay(text)) return null;
    await writeNote(path, text);
    return path;
  }
  return null;
}
