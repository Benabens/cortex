import * as z from "zod/v4";
import { recordJudgedAttempt } from "@/lib/method/exercises";
import { resolveKeyNote } from "@/lib/method/key-notes";
import { getProfile, studentToday } from "@/lib/method/profile";
import { courseArg, courseRef, courseRefOf, exerciseArg, sheetArg, sheetRef } from "../schemas";
import { defineTool, ToolError } from "../tool";
import { methodToolError, requireMethodTool } from "./method-errors";

const VERDICTS = ["correct", "partial", "wrong"] as const;

const output = z.object({
  course: courseRef,
  sheet: sheetRef,
  exercise: z.number(),
  verdict: z.enum(VERDICTS),
  attempts: z.number().describe("Attempts recorded for this exercise so far, this one included."),
  journal_entry: z.string().nullable().describe("For a mistake: the complete line, rule included, to add to the student's error log (journal_path)."),
  journal_path: z.string().nullable().describe("For a mistake: the error log to add journal_entry to, relative to the course folder: notes/journal-erreurs.md, or the student's own file (student profile courses.<id>.files.error_log, or guessed from its name)."),
});

/**
 * TENTATIVE CORRIGÉE PAR L'ASSISTANT (constat du 14/12 : l'assistant corrige lui-même, n'appelle jamais
 * check_answer qui est payant, et Cortex ne savait rien du travail fait). Aucun modèle, aucun crédit, aucun
 * quota : une ligne dans `exercise_attempts`. Réservé à Pro comme toute la méthode (D9).
 */
export default defineTool({
  name: "record_attempt",
  title: "Record an exercise attempt",
  description:
    "Records the student's attempt at an exercise of a sheet stored on Cortex, as you judged it yourself: verdict correct, partial or wrong, " +
    "and for a mistake the error in one line and the rule for next time, which you write yourself from the mistake. Cortex grades nothing " +
    "and calls no model: free of credits and outside the daily quotas; part of the method (Pro plan or lifetime access). The semester overview and the plan of the day count " +
    "the attempt. For a mistake it returns the line to add to the error log. To have Cortex grade the answer against the official solution " +
    "instead, use check_answer (paid).",
  kind: "write",
  // Ajoute une tentative (jamais d'écrasement) ; rejouer en ajoute une autre.
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  userSummary: "recordAttempt",
  input: z.object({
    course: courseArg,
    sheet: sheetArg,
    exercise: exerciseArg,
    verdict: z.enum(VERDICTS).describe("Your judgement of the student's answer."),
    mistake: z.string().trim().max(300).optional().describe("Required unless correct: what was wrong, in one line, without the solution."),
    rule: z.string().trim().max(300).optional().describe("Required unless correct: the rule for next time, in one sentence (what to do so the mistake does not come back), written by the assistant from the mistake; the student does not have to formulate it."),
  }),
  output,
  async run(args, ctx) {
    await requireMethodTool(ctx.principal.userId);
    // Décision du 15/12 : l'assistant écrit l'entrée du journal, règle comprise (plus de « ⇒ ? » à faire formuler par l'étudiant).
    // Vérifié ici, après le plan, comme `mistake` : un compte gratuit reçoit plan_required, pas une erreur d'argument.
    if (args.verdict !== "correct" && !args.mistake) throw new ToolError("invalid_input", "mistake is required when the verdict is partial or wrong: say in one line what was wrong.");
    if (args.verdict !== "correct" && !args.rule) throw new ToolError("invalid_input", "rule is required when the verdict is partial or wrong: write the rule for next time yourself, in one sentence (what to do so the mistake does not come back).");
    const day = studentToday(await getProfile(ctx.principal.userId));
    return ctx.inCourse(args.course, async (c) => {
      const r = await recordJudgedAttempt(args.sheet, args.exercise, { verdict: args.verdict, mistake: args.mistake, rule: args.rule }, day)
        .catch((e) => { throw methodToolError(e); });
      const journalPath = r.journal_entry ? (await resolveKeyNote("error_log")).path : null;
      return { course: courseRefOf(c), sheet: r.sheet, exercise: r.n, verdict: args.verdict, attempts: r.attempts, journal_entry: r.journal_entry, journal_path: journalPath };
    });
  },
  summarize: (o) =>
    `Attempt recorded for exercise ${o.exercise} of “${o.sheet.title}”: ${o.verdict}.` +
    (o.journal_entry ? ` Add journal_entry to ${o.journal_path ?? "the error log"}, then sync_course.` : ""),
});
