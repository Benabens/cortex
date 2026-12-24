import * as z from "zod/v4";
import { setExerciseSkipped } from "@/lib/method/exercises";
import { courseArg, courseRef, courseRefOf, exerciseArg, sheetArg, sheetRef } from "../schemas";
import { defineTool } from "../tool";
import { methodToolError, requireMethodTool } from "./method-errors";

const output = z.object({
  course: courseRef,
  sheet: sheetRef,
  exercise: z.number(),
  status: z.enum(["todo", "attempted", "done_before", "skipped"]).describe("The exercise's state now: skipped, todo (unskipped), attempted (an attempt is recorded: the work done counts, whatever the mark), or done_before (declared done before Cortex: it stays done, whatever the mark)."),
});

/**
 * EXERCICE SAUTÉ (décision de Ben du 16/12) : depuis #69, une série n'est finie que quand chacun de ses exercices
 * est tenté ; un bonus ou un faux titre « Exercice N » la bloquait. Sauté, il ne la bloque plus et n'est jamais
 * compté comme fait. Aucun modèle, aucun crédit, aucun quota ; réservé à Pro comme record_attempt (D9).
 */
export default defineTool({
  name: "skip_exercise",
  title: "Skip an exercise of a sheet",
  description:
    "Marks an exercise of a sheet stored on Cortex as skipped (a bonus, a heading that is not a real exercise, an exercise the student " +
    "chose to leave out), or unmarks it with skip=false. A skipped exercise no longer keeps its sheet from being finished, is never counted as " +
    "done, and stays shown as skipped; an attempt recorded later wins over the mark. The semester overview and the plan of the day follow it. " +
    "Free of credits, outside the daily quotas, no model; part of the method (Pro plan or lifetime access).",
  kind: "write",
  // Pose ou retire une marque : rejouable à l'identique, et réversible (skip=false).
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  userSummary: "skipExercise",
  input: z.object({
    course: courseArg,
    sheet: sheetArg,
    exercise: exerciseArg,
    skip: z.boolean().default(true).describe("true (default): mark the exercise as skipped; false: unmark it, it is to do again."),
  }),
  output,
  async run(args, ctx) {
    await requireMethodTool(ctx.principal.userId);
    return ctx.inCourse(args.course, async (c) => {
      const r = await setExerciseSkipped(args.sheet, args.exercise, args.skip).catch((e) => { throw methodToolError(e); });
      return { course: courseRefOf(c), sheet: r.sheet, exercise: r.n, status: r.status };
    });
  },
  summarize: (o) => o.status === "skipped"
    ? `Exercise ${o.exercise} of “${o.sheet.title}” skipped: it no longer holds the sheet back and does not count as done.`
    : o.status === "todo"
      ? `Exercise ${o.exercise} of “${o.sheet.title}” is to do again.`
      : o.status === "done_before"
        ? `Exercise ${o.exercise} of “${o.sheet.title}” is declared done before Cortex: it counts as done.`
        : `Exercise ${o.exercise} of “${o.sheet.title}” already has an attempt: it counts as attempted.`,
});
