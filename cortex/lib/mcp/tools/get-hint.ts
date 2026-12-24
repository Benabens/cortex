import * as z from "zod/v4";
import { getExercise } from "@/lib/method/exercises";
import { hintFor } from "@/lib/method/tutor";
import { runAssist } from "../assist";
import { courseArg, courseRef, courseRefOf, exerciseArg, sheetArg, sheetRef } from "../schemas";
import { defineTool } from "../tool";
import { methodToolError, requireMethodTool } from "./method-errors";

const output = z.object({
  course: courseRef,
  sheet: sheetRef,
  exercise: z.number(),
  level: z.number(),
  hint: z.string(),
  withheld_lines: z.number().describe("Lines removed from the hint because they repeated the solution."),
  attempt_recorded: z.boolean().describe("true: the student's work was recorded as an attempt (reveal_solution becomes possible)."),
});

export default defineTool({
  name: "get_hint",
  title: "Get a hint for an exercise",
  description:
    "Gives one graded hint for an exercise of a sheet stored on Cortex, written server-side without revealing the solution: level 1 = a hint " +
    "toward the key idea, 2 = the method, 3 = the outline of the steps with symbols instead of values. Any line that repeats the official " +
    "solution (or, without one, the answer the server worked out) is removed before the hint is returned. Optional attempt: the student's " +
    "work so far, used to aim the hint and recorded as an attempt once the hint is written. Free of credits; part of the method (Pro plan or lifetime access); counts " +
    "toward the daily assistance quota.",
  kind: "write",
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  userSummary: "getHint",
  input: z.object({
    course: courseArg,
    sheet: sheetArg,
    exercise: exerciseArg,
    level: z.number().int().min(1).max(3).describe("1 = hint, 2 = method, 3 = outline of the steps."),
    attempt: z.string().trim().min(3).max(4000).optional().describe("The student's work so far, as written."),
  }),
  output,
  async run(args, ctx) {
    await requireMethodTool(ctx.principal.userId);
    return ctx.inCourse(args.course, async (c) => {
      // L'exercice existe avant toute réservation : pas de quota consommé pour un exercice introuvable.
      const ex = await getExercise(args.sheet, args.exercise).catch((e) => { throw methodToolError(e); });
      const hint = await runAssist("tutor-hint", () => hintFor(ex.sheet.id, ex.n, args.level as 1 | 2 | 3, args.attempt), true)
        .catch((e) => { throw methodToolError(e); });
      return { course: courseRefOf(c), sheet: hint.sheet, exercise: hint.n, level: hint.level, hint: hint.hint, withheld_lines: hint.withheld_lines, attempt_recorded: hint.attempt_recorded };
    });
  },
  summarize: (o) =>
    `Level ${o.level} hint for exercise ${o.exercise} of document #${o.sheet.id}${o.withheld_lines ? ` (${o.withheld_lines} line(s) withheld: they repeated the solution)` : ""}` +
    `${o.attempt_recorded ? "; the student's work was recorded as an attempt" : ""}.`,
});
