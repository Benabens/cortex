import * as z from "zod/v4";
import { creditCost } from "@/lib/billing/credits";
import { getExercise } from "@/lib/method/exercises";
import { figureFor } from "@/lib/method/figure";
import { sandboxAvailable } from "@/lib/sandbox-exec";
import { runAssist } from "../assist";
import { confirmationTokenArg, courseArg, courseRef, courseRefOf, declinedSchema, declinedSummary, generationStatus, quoteSchema, quoteSummary } from "../schemas";
import { defineTool, paidCall, pendingResult, SPENDING_HINTS, ToolError } from "../tool";
import { exerciseArg, sheetArg, sheetRef } from "./get-exercise";
import { methodToolError, requireMethodTool } from "./method-errors";

const output = z.object({
  status: generationStatus,
  course: courseRef,
  confirmation: quoteSchema.nullable(),
  declined: declinedSchema.nullable().describe("When status is declined: why, and the cost that was announced."),
  result: z.object({
    title: z.string(),
    svg: z.string().describe("The diagram as an SVG document (vector, prints in black and white)."),
    file: z.string().describe("Suggested path in the student's course folder, e.g. fiches/schema-….svg."),
    sheet: sheetRef.nullable(),
    exercise: z.number().nullable(),
    withheld_labels: z.number().describe("Labels removed because they repeated the official solution."),
  }).nullable(),
});

export default defineTool({
  name: "generate_figure",
  title: "Draw a diagram",
  description:
    "Draws one diagram as SVG for an exercise of a sheet stored on Cortex (sheet + exercise) or for a notion of the course (notion), with " +
    "Cortex's figure pipeline: the situation, never the answer (any label that repeats the official solution is removed). The SVG comes back " +
    "in the result, with a suggested file path in the course folder. " + paidCall("assistance") + " Part of the Pro plan.",
  kind: "generate",
  annotations: SPENDING_HINTS,
  userSummary: "generateFigure",
  input: z.object({
    course: courseArg,
    sheet: sheetArg.optional(),
    exercise: exerciseArg.optional(),
    notion: z.string().trim().min(3).max(600).optional().describe("A notion of the course to illustrate, when no exercise is given."),
    confirmation_token: confirmationTokenArg,
  }),
  output,
  async run(args, ctx) {
    if (!!args.sheet !== (args.exercise !== undefined)) throw new ToolError("invalid_input", "sheet and exercise go together.");
    if (!args.sheet === !args.notion) throw new ToolError("invalid_input", "Give either sheet and exercise, or notion.");
    await requireMethodTool(ctx.principal.userId);
    // Sans bac à sable, aucun rendu possible : refusé avant le devis (rien n'est débité).
    if (!sandboxAvailable()) throw new ToolError("unavailable", "Diagrams need the sandbox, which this Cortex instance does not have. Nothing was charged.");
    return ctx.inCourse(args.course, async (c) => {
      const base = { course: courseRefOf(c), confirmation: null, declined: null, result: null };
      const ex = args.sheet ? await getExercise(args.sheet, args.exercise!).catch((e) => { throw methodToolError(e); }) : null;
      const decision = await ctx.confirm(
        { bucket: "assist", kind: "figure", costCenti: creditCost("assist"), summary: ex ? `Diagram for exercise ${ex.n} of sheet #${ex.sheet.id}.` : "Diagram for a notion of the course." },
        ex ? { course: c.id, sheet: ex.sheet.id, exercise: ex.n } : { course: c.id, notion: args.notion },
        args.confirmation_token,
      );
      const pending = pendingResult(decision, base);
      if (pending) return pending;
      const fig = await runAssist("figure", () => figureFor(ex ? { sheetRef: String(ex.sheet.id), n: ex.n } : { notion: args.notion! }));
      return { ...base, status: "done" as const, result: fig };
    });
  },
  summarize: (o) => {
    if (o.status === "confirmation_required" && o.confirmation) return quoteSummary(o.confirmation);
    if (o.status === "declined" && o.declined) return declinedSummary(o.declined);
    const r = o.result;
    if (!r) return "No diagram.";
    return `Diagram ready (${r.svg.length} characters of SVG)${r.sheet ? ` for exercise ${r.exercise} of document #${r.sheet.id}` : ""}; suggested file ${r.file}${r.withheld_labels ? ` (${r.withheld_labels} label(s) withheld: they repeated the official solution)` : ""}.`;
  },
});
