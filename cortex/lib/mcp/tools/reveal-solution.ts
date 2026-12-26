import * as z from "zod/v4";
import { journalEntry } from "@/lib/method/error-log";
import { revealSolution } from "@/lib/method/exercises";
import { resolveKeyNote } from "@/lib/method/key-notes";
import { getProfile, studentToday } from "@/lib/method/profile";
import { courseArg, courseRef, courseRefOf, exerciseArg, sheetArg, sheetRef } from "../schemas";
import { defineTool } from "../tool";
import { methodToolError, requireMethodTool } from "./method-errors";

const output = z.object({
  course: courseRef,
  sheet: sheetRef,
  exercise: z.number(),
  statement: z.string(),
  solution: z.string().describe("The official solution of this exercise, as uploaded."),
  counted_as: z.literal("missed"),
  journal_path: z.string().describe("The student's error log, relative to the course folder: notes/journal-erreurs.md, or their own file (student profile courses.<id>.files.error_log, or guessed from its name)."),
  journal_entry: z.string().describe("A line for the error log at journal_path (✗ written · ✓ expected · ⇒ rule). Its rule is “?”: replace it with the rule for next time, which you write yourself from the mistake and this solution, before adding the line, or it does not count in the error log."),
});

export default defineTool({
  name: "reveal_solution",
  title: "Reveal an exercise's solution",
  description:
    "Returns the official solution of one exercise of a sheet stored on Cortex, once at least one attempt is recorded (a get_hint with the " +
    "student's work, or a check_answer with sheet and exercise); without one it answers conflict. The exercise then counts as missed in the " +
    "student's progress. Free of credits; part of the method (Pro plan or lifetime access).",
  kind: "write",
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  userSummary: "revealSolution",
  input: z.object({ course: courseArg, sheet: sheetArg, exercise: exerciseArg }),
  output,
  async run(args, ctx) {
    await requireMethodTool(ctx.principal.userId);
    const day = studentToday(await getProfile(ctx.principal.userId));
    return ctx.inCourse(args.course, async (c) => {
      try {
        const r = await revealSolution(args.sheet, args.exercise);
        return {
          course: courseRefOf(c), sheet: r.sheet, exercise: r.n, statement: r.statement, solution: r.solution, counted_as: "missed" as const,
          journal_path: (await resolveKeyNote("error_log")).path,
          journal_entry: journalEntry({ day, sheet: r.sheet, n: r.n, wrote: r.last_attempt ?? "", expected: r.solution, rule: "" }),
        };
      } catch (e) {
        throw methodToolError(e);
      }
    });
  },
  summarize: (o) => `Official solution of exercise ${o.exercise} of document #${o.sheet.id}; the exercise now counts as missed.`,
});
