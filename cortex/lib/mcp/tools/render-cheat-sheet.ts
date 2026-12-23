import * as z from "zod/v4";
import { CHEAT_SHEET_MAX_CHARS, CHEAT_SHEETS_PER_DAY, renderCheatSheet } from "@/lib/method/cheat-sheet";
import { getProfile, studentToday } from "@/lib/method/profile";
import { clip } from "../content";
import { courseLabel } from "../courses";
import { courseArg, courseRef, courseRefOf } from "../schemas";
import { defineTool } from "../tool";
import { methodToolError, requireMethodTool } from "./method-errors";

const output = z.object({
  course: courseRef,
  cheat_sheet_id: z.number(),
  title: z.string(),
  pdf_url: z.string().describe("The PDF in the Cortex app (the student's session opens it)."),
});

export default defineTool({
  name: "render_cheat_sheet",
  title: "Typeset a cheat sheet as PDF",
  description:
    "Typesets the student's cheat sheet (Markdown: headings, lists, tables, formulas between $…$) as a compact two-column PDF with " +
    "Cortex's LaTeX chain, and returns its link in the app. Send the final version the student validated (fiches/cheat-sheet.md). " +
    `No model call: free of credits; ${CHEAT_SHEETS_PER_DAY} per course and per day; part of the method (Pro plan or lifetime access).`,
  kind: "write",
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  userSummary: "renderCheatSheet",
  input: z.object({
    course: courseArg,
    markdown: z.string().min(1).max(CHEAT_SHEET_MAX_CHARS).describe("The cheat sheet in Markdown (its YAML header is ignored)."),
    title: z.string().min(1).max(120).optional().describe("Title printed at the top; defaults to “Cheat sheet — <course>”."),
  }),
  output,
  async run(args, ctx) {
    await requireMethodTool(ctx.principal.userId);
    const day = studentToday(await getProfile(ctx.principal.userId));
    return ctx.inCourse(args.course, async (c) => {
      try {
        const sheet = await renderCheatSheet(args.markdown, clip(args.title?.trim() || `Cheat sheet — ${courseLabel(c)}`, 120), day);
        return {
          course: courseRefOf(c), cheat_sheet_id: sheet.id, title: sheet.title,
          pdf_url: `${ctx.appOrigin}/exam/${encodeURIComponent(sheet.file)}?course=${encodeURIComponent(c.id)}`,
        };
      } catch (e) {
        throw methodToolError(e);
      }
    });
  },
  summarize: (o) => `Cheat sheet #${o.cheat_sheet_id} of ${o.course.label} typeset as PDF: ${o.pdf_url}`,
});
