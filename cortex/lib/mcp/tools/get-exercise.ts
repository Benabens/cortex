import * as z from "zod/v4";
import { attemptsOf, getExercise } from "@/lib/method/exercises";
import { courseArg, courseRef, courseRefOf } from "../schemas";
import { defineTool, READ_ONLY_HINTS } from "../tool";
import { methodToolError, requireMethodTool } from "./method-errors";

export const sheetArg = z.string().trim().min(1).max(200).describe("An exercise sheet of the course: its document number (e.g. 12) or part of its title or file name. Never a solution document.");
export const exerciseArg = z.number().int().min(1).max(200).describe("The exercise number in the sheet, as get_exercise lists them.");
export const sheetRef = z.object({ id: z.number(), title: z.string(), type: z.string() });

const output = z.object({
  course: courseRef,
  sheet: sheetRef,
  exercise: z.number(),
  label: z.string().describe("The exercise heading as written in the sheet."),
  statement: z.string().describe("The statement only, cut before any solution part; never the official solution."),
  exercises: z.array(z.number()).describe("All exercise numbers found in the sheet."),
  official_solution_on_cortex: z.boolean().describe("true: hints and grading use the official solution, which reveal_solution shows after an attempt."),
  attempts: z.number().describe("Attempts recorded for this exercise (hints with the student's work, gradings)."),
  revealed: z.boolean().describe("true: the solution was already revealed; the exercise counts as missed."),
});

export default defineTool({
  name: "get_exercise",
  title: "Get an exercise statement",
  description:
    "Returns the statement of one exercise of a sheet stored on Cortex, without its solution, plus the list of exercises of the sheet and the " +
    "attempts recorded so far. The official solution, when uploaded, stays on Cortex: get_hint and check_answer (with sheet and exercise) use it " +
    "server-side, and reveal_solution shows it once an attempt is recorded. Free of credits, read-only; part of the Pro plan.",
  kind: "read",
  annotations: READ_ONLY_HINTS,
  userSummary: "getExercise",
  input: z.object({ course: courseArg, sheet: sheetArg, exercise: exerciseArg.default(1) }),
  output,
  async run(args, ctx) {
    await requireMethodTool(ctx.principal.userId);
    return ctx.inCourse(args.course, async (c) => {
      try {
        const ex = await getExercise(args.sheet, args.exercise);
        const attempts = await attemptsOf(ex.sheet.id, ex.n);
        return {
          course: courseRefOf(c), sheet: ex.sheet, exercise: ex.n, label: ex.label, statement: ex.statement, exercises: ex.exercises,
          official_solution_on_cortex: ex.has_solution,
          attempts: attempts.filter((a) => a.kind !== "revealed").length,
          revealed: attempts.some((a) => a.kind === "revealed"),
        };
      } catch (e) {
        throw methodToolError(e);
      }
    });
  },
  summarize: (o) =>
    `Exercise ${o.exercise} of document #${o.sheet.id} (exercises ${o.exercises.join(", ")}). Official solution on Cortex: ${o.official_solution_on_cortex ? "yes" : "no"}; ` +
    `attempts recorded: ${o.attempts}${o.revealed ? "; solution already revealed (counted as missed)" : ""}.`,
});
