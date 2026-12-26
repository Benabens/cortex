import * as z from "zod/v4";
import { NOTE_MAX_BYTES } from "@/lib/method/note-format";
import { writeNote } from "@/lib/method/notes";
import { courseArg, courseRef, courseRefOf } from "../schemas";
import { defineTool } from "../tool";
import { methodToolError, requireMethodTool } from "./method-errors";

const output = z.object({
  course: courseRef,
  path: z.string(),
  created: z.boolean(),
  copied_at: z.string(),
  warnings: z.array(z.object({ path: z.string(), code: z.string(), message: z.string() })),
});

export default defineTool({
  name: "write_course_file",
  title: "Write a course note (no local files)",
  description:
    "Writes one note file of the course in Cortex's copy, for sessions without access to the student's files (phone, web). start_session then " +
    "lists it in to_pull until a session with the course folder brings it back locally; with local files, the path is sync_course. Full content " +
    `of the file, Markdown (the YAML header is optional: type, matiere and date are deduced when it is missing), ${NOTE_MAX_BYTES / 1024} KB at most. Free of credits; part of the method (Pro plan or lifetime access).`,
  kind: "write",
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  userSummary: "writeCourseFile",
  input: z.object({
    course: courseArg,
    path: z.string().min(1).max(160).describe("Path relative to the course folder, e.g. notes/avancement.md."),
    content: z.string().min(1).max(NOTE_MAX_BYTES),
  }),
  output,
  async run(args, ctx) {
    await requireMethodTool(ctx.principal.userId);
    return ctx.inCourse(args.course, async (c) => {
      try {
        const r = await writeNote(args.path, args.content);
        return { course: courseRefOf(c), path: r.note.path, created: r.created, copied_at: r.note.updated_at, warnings: r.warnings };
      } catch (e) {
        throw methodToolError(e);
      }
    });
  },
  summarize: (o) => `${o.created ? "Created" : "Updated"} ${o.path} in Cortex's copy of ${o.course.label}; the next session with local files will bring it back.`,
});
