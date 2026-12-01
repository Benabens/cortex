import * as z from "zod/v4";
import { revealSolution } from "@/lib/method/exercises";
import { journalEntry } from "@/lib/method/tutor";
import { courseArg, courseRef, courseRefOf } from "../schemas";
import { defineTool } from "../tool";
import { exerciseArg, sheetArg, sheetRef } from "./get-exercise";
import { methodToolError, requireMethodTool } from "./method-errors";

const output = z.object({
  course: courseRef,
  sheet: sheetRef,
  exercise: z.number(),
  statement: z.string(),
  solution: z.string().describe("The official solution of this exercise, as uploaded."),
  counted_as: z.literal("missed"),
  journal_entry: z.string().describe("A line ready for notes/journal-erreurs.md (✗ written · ✓ expected · rule)."),
});

export default defineTool({
  name: "reveal_solution",
  title: "Reveal an exercise's solution",
  description:
    "Returns the official solution of one exercise of a sheet stored on Cortex, once at least one attempt is recorded (a get_hint with the " +
    "student's work, or a check_answer with sheet and exercise); without one it answers conflict. The exercise then counts as missed in the " +
    "student's progress. Free of credits; part of the Pro plan.",
  kind: "write",
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  userSummary: "revealSolution",
  input: z.object({ course: courseArg, sheet: sheetArg, exercise: exerciseArg }),
  output,
  async run(args, ctx) {
    await requireMethodTool(ctx.principal.userId);
    return ctx.inCourse(args.course, async (c) => {
      try {
        const r = await revealSolution(args.sheet, args.exercise);
        const day = new Date().toISOString().slice(0, 10);
        return {
          course: courseRefOf(c), sheet: r.sheet, exercise: r.n, statement: r.statement, solution: r.solution, counted_as: "missed" as const,
          journal_entry: journalEntry({ day, sheet: r.sheet, n: r.n, wrote: r.last_attempt ?? "", expected: r.solution, rule: "" }),
        };
      } catch (e) {
        throw methodToolError(e);
      }
    });
  },
  summarize: (o) => `Official solution of exercise ${o.exercise} of document #${o.sheet.id}; the exercise now counts as missed.`,
});
