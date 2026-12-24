import * as z from "zod/v4";
import { attemptsSummary, markSheetsDone, sheetsProgress } from "@/lib/method/exercises";
import { courseArg, courseRef, courseRefOf, sheetArg, sheetRef } from "../schemas";
import { defineTool } from "../tool";
import { methodToolError, requireMethodTool } from "./method-errors";

const entry = z.union([
  sheetArg,
  z.object({
    sheet: sheetArg,
    exercises: z.array(z.number().int().min(1).max(200)).max(60).optional().describe("Only these exercises of the sheet; omitted: the whole sheet."),
  }),
]);

const output = z.object({
  course: courseRef,
  undone: z.boolean().describe("true: the declarations were removed (the sheets or exercises are to do again)."),
  sheets: z.array(z.object({
    sheet: sheetRef,
    exercises: z.array(z.number()).nullable().describe("The exercises declared; null = the whole sheet."),
  })),
  progress: z.object({
    total: z.number(), done: z.number(),
    declared: z.number().describe("Sheets done thanks to a declaration (no verdict, no mastery)."),
    next_sheet: z.object({ id: z.number(), title: z.string(), next_exercise: z.number() }).nullable().describe("The first sheet still to do, null when every sheet is done."),
  }).describe("The course's sheets after this call, as the semester overview counts them."),
});

/**
 * SÉRIES FAITES AVANT CORTEX (chantier series-faites, 23/12) : un étudiant qui arrive en cours de semestre a déjà fait
 * des séries ; record_attempt exige un verdict par exercice, donc rien d'honnête ne les comptait. Une déclaration, en un
 * appel, sans verdict ni score : l'avancement les compte comme faites, la maîtrise non. Aucun modèle, aucun crédit,
 * aucun quota ; réservé à Pro comme record_attempt (D9). Une annale est refusée (elle n'est pas une série).
 */
export default defineTool({
  name: "mark_sheets_done",
  title: "Declare sheets done before Cortex",
  description:
    "Declares, in one call, exercise sheets (or some of their exercises) the student already did BEFORE using Cortex, so the semester overview " +
    "and the plan of the day stop proposing them: they count as done in the totals, the hours left and the next sheet. No verdict, no score: " +
    "mastery and weak points do not move (get_study_plan shows their topics as seen, never measured), and the solution can still be shown " +
    "(reveal_solution) or an answer graded (check_answer). It records what the student states; Cortex never infers it from their notes. " +
    "undo=true removes the declarations. Past exams are not sheets and are refused (nothing is recorded then). Free of credits, outside the " +
    "daily quotas, no model; part of the method (Pro plan or lifetime access).",
  kind: "write",
  // Pose ou retire des déclarations : rejouable à l'identique, et réversible (undo).
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  userSummary: "markSheetsDone",
  input: z.object({
    course: courseArg,
    sheets: z.array(entry).min(1).max(60).describe("The sheets done before Cortex: a sheet reference for the whole sheet, or {sheet, exercises} for some of its exercises."),
    undo: z.boolean().default(false).describe("true: remove these declarations (the sheets or exercises are to do again)."),
  }),
  output,
  async run(args, ctx) {
    await requireMethodTool(ctx.principal.userId);
    return ctx.inCourse(args.course, async (c) => {
      const entries = args.sheets.map((e) => (typeof e === "string" ? { sheet: e } : e));
      const marked = await markSheetsDone(entries, args.undo).catch((e) => { throw methodToolError(e); });
      const att = await attemptsSummary();
      const p = await sheetsProgress(att.attempted, att.skipped, att.declared);
      return {
        course: courseRefOf(c), undone: args.undo, sheets: marked,
        progress: {
          total: p.total, done: p.done, declared: p.declared,
          next_sheet: p.next ? { id: p.next.id, title: p.next.title, next_exercise: p.next.next_exercise } : null,
        },
      };
    });
  },
  summarize: (o) => {
    const left = o.progress.total - o.progress.done;
    const state = left ? `${left} sheet(s) of ${o.progress.total} still to do.` : `All ${o.progress.total} sheet(s) are done.`;
    return o.undone
      ? `${o.sheets.length} declaration(s) removed: to do again. ${state}`
      : `${o.sheets.length} sheet(s) declared done before Cortex (no verdict, mastery unchanged). ${state}`;
  },
});
