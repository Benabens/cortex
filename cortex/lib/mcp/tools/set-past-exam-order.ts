import * as z from "zod/v4";
import { setPastExamOrder } from "@/lib/method/exercises";
import { courseArg, courseRef, courseRefOf } from "../schemas";
import { defineTool } from "../tool";
import { methodToolError, requireMethodTool } from "./method-errors";

const exam = z.object({ id: z.number(), title: z.string(), kind: z.enum(["final", "midterm"]), year: z.number().nullable() });
const output = z.object({
  course: courseRef,
  chosen: z.boolean().describe("true: an order is recorded; false: none (any more)."),
  order: z.array(exam).describe("The recorded order, first to last; empty when none."),
  not_ordered: z.array(exam).describe("The other past exams of the course, oldest first: they come after the ordered ones."),
  next: exam.nullable().describe("The first exam of the recorded order with no attempt yet."),
});

/**
 * ORDRE DES ANNALES (décision de Ben du 01/01/2027) : se change en un appel, liste partielle admise, rejouable, effaçable.
 * Aucun modèle, aucun crédit, aucun quota ; réservé à Pro comme le reste de la méthode (D9).
 */
export default defineTool({
  name: "set_past_exam_order",
  title: "Choose the order of the past exams",
  description:
    "Records, in one call, the order in which the student works through a course's past exams, replacing any order recorded before. A partial " +
    "list is enough (one title puts that exam first, the others follow). An empty list removes the recorded order. The plan of the day, in the app " +
    "and in get_semester_overview, follows it; an exam already attempted is passed over. Cortex imposes no rule on the order. An unknown or " +
    "ambiguous title is refused and nothing is recorded. Free of credits, outside the daily quotas, no model; part of the method (Pro plan or lifetime access).",
  kind: "write",
  // Remplace un choix par un autre : rejouable à l'identique, aucune tentative ni annale touchée.
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  userSummary: "setPastExamOrder",
  input: z.object({
    course: courseArg,
    order: z.array(z.union([z.string().trim().min(1).max(200), z.number().int().positive()])).max(60)
      .describe("Past exams, first to last: title, part of the title (\"2024 b\") or document id (from past_exams in get_semester_overview). Empty: remove the recorded order."),
    reason: z.string().trim().max(300).optional().describe("Why this order, in one sentence, shown to the student in the app."),
  }),
  output,
  async run(args, ctx) {
    await requireMethodTool(ctx.principal.userId);
    return ctx.inCourse(args.course, async (c) => {
      const p = await setPastExamOrder(args.order.length ? args.order : null, args.reason).catch((e) => { throw methodToolError(e); });
      const facts = p.exams.map(({ id, title, kind, year }) => ({ id, title, kind, year }));
      const ids = p.chosen?.ids ?? [];
      return {
        course: courseRefOf(c), chosen: ids.length > 0,
        order: ids.map((id) => facts.find((e) => e.id === id)!),
        not_ordered: facts.filter((e) => !ids.includes(e.id)),
        next: p.source === "chosen" ? p.next : null,
      };
    });
  },
  summarize: (o) => o.chosen
    ? `Order recorded for ${o.order.length} past exam(s)${o.not_ordered.length ? `; ${o.not_ordered.length} other(s) follow` : ""}. It can be changed at any time.`
    : "No order is recorded for the past exams any more.",
});
