/**
 * Types Entraînement — formes réelles :
 * GET /api/drill → { due: string[] (concepts dus, libellés), weaknesses: string[] } (500 sur cs-202).
 * POST /api/drill {concept} → { ok, jobId } : le job écrit l’exercice, lu sur GET /api/jobs/[id] (champ drill).
 * POST /api/exercises/generate {target} | multipart {target?, note?, image?} → JOB.
 * GET /api/labs/generate → { series:[{ lab:{id,label}, exams:[…] }] } (contenu Labs = cs-202).
 * POST /api/labs/generate {lab?|topic?} → JOB.
 * POST /api/feedback {examId?, topic?, verdict: too_easy|good|not_prof_style|wrong, note?}.
 */
import { llmHtmlToText } from "../llm-html";

export type DrillListResp = { due: string[]; weaknesses: string[] };

export type Drill = {
  concept: string;
  statement_html: string;
  hints: string[];
  solution_html: string;
};

export type LabEntry = {
  lab: { id: string; label: string };
  exams: Array<Record<string, unknown>>;
};
export type LabsResp = { series: LabEntry[] };

export const FEEDBACK_OPTIONS = [
  { verdict: "good", labelKey: "feedbackGood" },
  { verdict: "too_easy", labelKey: "feedbackTooEasy" },
  { verdict: "not_prof_style", labelKey: "feedbackNotTeacherStyle" },
  { verdict: "wrong", labelKey: "feedbackWrong" },
] as const;

/** resultPath d'un job (chemin serveur) → lien /exam/<fichier> si c'est un PDF connu. */
export function examLinkFromResultPath(resultPath: string | null, courseId: string): string | null {
  if (!resultPath || !resultPath.endsWith(".pdf")) return null;
  const base = resultPath.split("/").pop();
  if (!base) return null;
  return `/exam/${base}?course=${encodeURIComponent(courseId)}`;
}

/** Longueur d'énoncé que la correction accepte (lib/field-limits : statement). */
const STATEMENT_MAX = 8000;

/**
 * L'énoncé d'un exercice ciblé en texte, pour le donner à corriger (POST /api/check-solution attend
 * du texte). Lu par le lecteur commun du HTML des générations : « a < b et c > d » reste entier, un
 * exposant devient « 2^16 », un code garde ses retraits. La même fonction sert à retrouver la
 * correction d'un exercice au retour sur la page : elle doit rester déterministe.
 */
export function drillStatementText(html: string): string {
  const text = llmHtmlToText(html);
  // Hors d'un <pre>, la page réduit les espaces et ignore les lignes vides : le texte aussi.
  const seen = /<pre[\s>]/i.test(html)
    ? text
    : text.split("\n").map((line) => line.replace(/\s+/g, " ").trim()).filter(Boolean).join("\n");
  return seen.slice(0, STATEMENT_MAX);
}

/**
 * Taille à laquelle l'énoncé s'affiche. La maquette M4 en fait le titre du panneau, ce qui ne vaut
 * que pour une question courte : quelques phrases se lisent en chapeau, un énoncé long, du code ou
 * un tableau en texte courant (un énoncé de 15 lignes n'est pas un titre de 30 px).
 */
export type StatementSize = "title" | "lead" | "body";
export function statementSize(html: string): StatementSize {
  if (/<(?:pre|table)[\s>]/i.test(html)) return "body";
  const text = drillStatementText(html);
  const lines = text.split("\n").length;
  if (text.length <= 220 && lines <= 2) return "title";
  if (text.length <= 600 && lines <= 6) return "lead";
  return "body";
}
