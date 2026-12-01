import { getCourse } from "@/lib/courses";
import { getExamDna, type ExamDna } from "@/lib/exam-dna";
import { resolveExamFormat, type ExamFormat, type ExamKind } from "@/lib/exam-format";
import type { MoldKind } from "@/lib/molds";
import { listExamSourceRows } from "@/lib/sources";
import { parseHeader } from "./note-format";
import { readNote, writeNote } from "./notes";

/**
 * CE QUI TOMBE (B13, méthode) — ce que Cortex sait de l'examen d'un cours, au format du dossier
 * matière (`notes/ce-qui-tombe.md`). Rien n'est recalculé ni généré par un modèle ici : le format
 * résolu (lib/exam-format : déclaré > annales > …), l'ADN d'examen (lib/exam-dna : gestes qui
 * reviennent, figures, pièges) et les annales qui calibrent, mis en forme.
 *
 * Écrit en fin de préparation du cours (scripts/run-job.ts) comme une note « écrite par Cortex »
 * (`genere_par: cortex` dans l'en-tête) : l'étudiant la rapatrie (to_pull). Une version à lui (sans
 * cette ligne) n'est jamais remplacée : l'analyse va alors à côté, dans `notes/ce-qui-tombe-cortex.md`.
 */

export const WHAT_COMES_UP_PATH = "notes/ce-qui-tombe.md";
export const WHAT_COMES_UP_BESIDE_PATH = "notes/ce-qui-tombe-cortex.md";
const GENERATED_BY = "cortex";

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

const T = {
  fr: {
    title: "Ce qui tombe", format: "Format", source: "Source du format", sections: "Sections et barème", molds: "Gestes qui reviennent",
    moldHead: "| Geste | Exercices | Part |", classified: (n: number, t: number) => `Classés sur ${n} exercices d'annales (${t} au total).`,
    figures: "Figures", figureLine: (p: number, e: number) => `${p} % des pages d'annales portent une figure ; ${e} % des exercices s'y réfèrent.`,
    traps: "Difficulté et pièges", exams: "Annales qui calibrent", noYear: "année inconnue",
    count: (n: number) => `${n} questions ou exercices`, duration: (m: number) => `${m} min`, points: (p: number) => `${p} points`,
    docs: { none: "aucun document", notes: "notes permises", open: "documents libres" } as Record<string, string>,
    basis: { declared: "déclaré par l'étudiant", annales: "déduit des annales", sample_questions: "déduit d'exemples de questions", course_info: "déduit des infos du cours", unknown: "inconnu" } as Record<string, string>,
    footer: (day: string) => `_Écrit par Cortex le ${day} à partir des annales et du format du cours. Pour garder ta propre version, retire la ligne « genere_par: cortex » de l'en-tête : Cortex écrira alors son analyse à côté (ce-qui-tombe-cortex.md)._`,
  },
  en: {
    title: "What comes up", format: "Format", source: "Where the format comes from", sections: "Sections and grading", molds: "Recurring moves",
    moldHead: "| Move | Exercises | Share |", classified: (n: number, t: number) => `Classified over ${n} past-exam exercises (${t} in all).`,
    figures: "Figures", figureLine: (p: number, e: number) => `${p}% of past-exam pages carry a figure; ${e}% of exercises refer to one.`,
    traps: "Difficulty and traps", exams: "Past exams that calibrate", noYear: "year unknown",
    count: (n: number) => `${n} questions or exercises`, duration: (m: number) => `${m} min`, points: (p: number) => `${p} points`,
    docs: { none: "no documents", notes: "notes allowed", open: "open book" } as Record<string, string>,
    basis: { declared: "declared by the student", annales: "deduced from past exams", sample_questions: "deduced from sample questions", course_info: "deduced from course information", unknown: "unknown" } as Record<string, string>,
    footer: (day: string) => `_Written by Cortex on ${day} from the past exams and the course format. To keep your own version, remove the line "genere_par: cortex" from the header: Cortex will then write its analysis beside it (ce-qui-tombe-cortex.md)._`,
  },
};

export type WhatComesUpInput = { matiere: string; format: ExamFormat; dna: ExamDna | null; exams: Array<{ title: string; year: number | null }>; day: string };

/** La note au format B5, ou null quand Cortex ne sait rien de l'examen (ni format, ni ADN, ni annale). */
export function renderWhatComesUp({ matiere, format, dna, exams, day }: WhatComesUpInput): string | null {
  const molds = (dna?.molds ?? []).filter((m) => m.count > 0);
  if (format.basis === "unknown" && !molds.length && !exams.length) return null;
  const lang: Lang = format.language === "fr" ? "fr" : "en";
  const t = T[lang];
  const out = ["---", `matiere: ${matiere}`, "type: ce-qui-tombe", "semaine: -", `maj: ${day}`, `genere_par: ${GENERATED_BY}`, "---", "", `# ${t.title} — ${matiere}`, ""];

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
  out.push(`- ${t.source} : ${t.basis[format.basis] ?? format.basis}`, "");

  if (format.blocks?.sections.length) {
    out.push(`## ${t.sections}`, "", ...format.blocks.sections.map((s) => `- **${s.name}** : ${s.description}`), "");
  }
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
  return out.join("\n");
}

/** Même note au jour près : la date seule ne justifie pas une nouvelle version à rapatrier. */
const withoutDay = (s: string) => s.replace(/^maj: .*$/m, "").replace(/^_(?:Écrit par|Written by) Cortex .*$/m, "");

/**
 * Écrit « ce qui tombe » dans la copie du cours COURANT. Rend le chemin écrit, ou null (rien à
 * dire, ou rien de changé). Ne lève pas pour une note : l'appelant (fin de préparation) l'ignore.
 */
export async function writeWhatComesUp(courseId: string, day = new Date().toISOString().slice(0, 10)): Promise<string | null> {
  const course = getCourse(courseId);
  const [format, dna, exams] = await Promise.all([resolveExamFormat(), getExamDna(), listExamSourceRows().catch(() => [])]);
  const text = renderWhatComesUp({ matiere: course.examCode || course.name || course.id, format, dna, exams, day });
  if (!text) return null;
  const mine = await readNote(WHAT_COMES_UP_PATH);
  const path = !mine || parseHeader(mine.content)?.genere_par === GENERATED_BY ? WHAT_COMES_UP_PATH : WHAT_COMES_UP_BESIDE_PATH;
  const cur = path === WHAT_COMES_UP_PATH ? mine : await readNote(path);
  if (cur && withoutDay(cur.content) === withoutDay(text)) return null;
  await writeNote(path, text);
  return path;
}
