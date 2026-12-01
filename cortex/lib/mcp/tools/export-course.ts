import * as z from "zod/v4";
import { listNotes } from "@/lib/method/notes";
import { courseArg, courseRef, courseRefOf } from "../schemas";
import { defineTool, READ_ONLY_HINTS } from "../tool";
import { methodToolError } from "./method-errors";

const output = z.object({
  course: courseRef,
  download_url: z.string().describe("Link to the .zip archive; it opens in a browser where the student is signed in to Cortex."),
  files: z.number(),
  bytes: z.number(),
});

export default defineTool({
  name: "export_course",
  title: "Export the course notes (.zip)",
  description:
    "Gives a download link to an archive (.zip) of every note file Cortex keeps for the course, laid out like the course folder " +
    "(README.md, cours/, series/, annales/, fiches/, notes/, conflict copies included). The link works in a browser where the student is " +
    "signed in to Cortex and holds no secret; each file can also be read with get_course_file. Free, read-only.",
  kind: "read",
  annotations: READ_ONLY_HINTS,
  userSummary: "exportCourse",
  input: z.object({ course: courseArg }),
  output,
  async run(args, ctx) {
    return ctx.inCourse(args.course, async (c) => {
      try {
        const notes = await listNotes();
        return {
          course: courseRefOf(c),
          download_url: `${ctx.appOrigin}/api/notes/export?course=${encodeURIComponent(c.id)}`,
          files: notes.length,
          bytes: notes.reduce((s, n) => s + n.bytes, 0),
        };
      } catch (e) {
        throw methodToolError(e);
      }
    });
  },
  summarize: (o) => o.files
    ? `Archive of ${o.files} note file(s) of ${o.course.label} (${Math.ceil(o.bytes / 1024)} KB): ${o.download_url} (opens where the student is signed in to Cortex).`
    : `Cortex has no notes yet for ${o.course.label}: nothing to export.`,
});
