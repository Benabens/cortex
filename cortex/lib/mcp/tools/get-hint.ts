import * as z from "zod/v4";
import { creditCost } from "@/lib/billing/credits";
import { getExercise } from "@/lib/method/exercises";
import { hintFor } from "@/lib/method/tutor";
import { runAssist } from "../assist";
import { confirmationTokenArg, courseArg, courseRef, courseRefOf, declinedSchema, declinedSummary, generationStatus, quoteSchema, quoteSummary } from "../schemas";
import { defineTool, paidCall, pendingResult, SPENDING_HINTS } from "../tool";
import { exerciseArg, sheetArg, sheetRef } from "./get-exercise";
import { methodToolError, requireMethodTool } from "./method-errors";

const output = z.object({
  status: generationStatus,
  course: courseRef,
  confirmation: quoteSchema.nullable(),
  declined: declinedSchema.nullable().describe("When status is declined: why, and the cost that was announced."),
  result: z.object({
    sheet: sheetRef,
    exercise: z.number(),
    level: z.number(),
    hint: z.string(),
    withheld_lines: z.number().describe("Lines removed from the hint because they repeated the official solution."),
    attempt_recorded: z.boolean().describe("true: the student's work was recorded as an attempt (reveal_solution becomes possible)."),
  }).nullable(),
});

export default defineTool({
  name: "get_hint",
  title: "Get a hint for an exercise",
  description:
    "Gives one graded hint for an exercise of a sheet stored on Cortex, written server-side from the official solution without revealing it: " +
    "level 1 = a hint toward the key idea, 2 = the method, 3 = the outline of the steps with symbols instead of values. Any line that repeats the " +
    "official solution is removed before the hint is returned. Optional attempt: the student's work so far, recorded as an attempt and used to aim " +
    "the hint. " + paidCall("assistance") + " Part of the Pro plan.",
  kind: "generate",
  annotations: SPENDING_HINTS,
  userSummary: "getHint",
  input: z.object({
    course: courseArg,
    sheet: sheetArg,
    exercise: exerciseArg,
    level: z.number().int().min(1).max(3).describe("1 = hint, 2 = method, 3 = outline of the steps."),
    attempt: z.string().trim().min(1).max(4000).optional().describe("The student's work so far, as written."),
    confirmation_token: confirmationTokenArg,
  }),
  output,
  async run(args, ctx) {
    await requireMethodTool(ctx.principal.userId);
    return ctx.inCourse(args.course, async (c) => {
      const base = { course: courseRefOf(c), confirmation: null, declined: null, result: null };
      // L'exercice existe avant le devis : on ne fait pas confirmer l'impossible.
      const ex = await getExercise(args.sheet, args.exercise).catch((e) => { throw methodToolError(e); });
      const decision = await ctx.confirm(
        { bucket: "assist", kind: "hint", costCenti: creditCost("assist"), summary: `Level ${args.level} hint for exercise ${ex.n} of sheet #${ex.sheet.id}.` },
        { course: c.id, sheet: ex.sheet.id, exercise: ex.n, level: args.level, attempt: args.attempt ?? null },
        args.confirmation_token,
      );
      const pending = pendingResult(decision, base);
      if (pending) return pending;
      const hint = await runAssist("tutor-hint", () => hintFor(String(ex.sheet.id), ex.n, args.level as 1 | 2 | 3, args.attempt))
        .catch((e) => { throw methodToolError(e); });
      return { ...base, status: "done" as const, result: { ...hint, exercise: hint.n } };
    });
  },
  summarize: (o) => {
    if (o.status === "confirmation_required" && o.confirmation) return quoteSummary(o.confirmation);
    if (o.status === "declined" && o.declined) return declinedSummary(o.declined);
    const r = o.result;
    if (!r) return "No hint.";
    return `Level ${r.level} hint for exercise ${r.exercise} of document #${r.sheet.id}${r.withheld_lines ? ` (${r.withheld_lines} line(s) withheld: they repeated the official solution)` : ""}` +
      `${r.attempt_recorded ? "; the student's work was recorded as an attempt" : ""}.`;
  },
});
