import * as z from "zod/v4";
import { NOTE_MAX_BYTES } from "@/lib/method/note-format";
import { appReadsFolder, syncOnlyFor } from "@/lib/method/local-reads";
import { SYNC_MAX_BYTES, SYNC_MAX_FILES, syncNotes } from "@/lib/method/notes";
import { courseArg, courseRef, courseRefOf } from "../schemas";
import { defineTool } from "../tool";
import { methodToolError, requireMethodTool } from "./method-errors";

const problem = z.object({ path: z.string(), code: z.string(), message: z.string() });
const output = z.object({
  course: courseRef,
  stored: z.array(z.string()),
  unchanged: z.array(z.string()),
  conflicts: z.array(z.object({ path: z.string(), kept_as: z.string(), winner: z.enum(["local", "cortex"]) }))
    .describe("Both versions kept: the most recent stays at path, the other at kept_as. Bring both back locally (to_pull)."),
  rejected: z.array(problem).describe("Refused, each with its reason; code local_only = the app reads this course's folder from the computer (start_session sync_only): the note stays on the disk, nothing to fix."),
  warnings: z.array(problem).describe("Copied, with something to fix: the header type differs from the usual one for this path, or (code error_log_unreadable) Cortex reads no rule in the error log; the message gives the line format to use."),
  to_pull: z.array(z.object({ path: z.string(), hash: z.string(), updated_at: z.string() })).describe("Fetch with get_course_file and write locally."),
});

export default defineTool({
  name: "sync_course",
  title: "Sync the course notes to Cortex",
  description:
    "Copies the student's course notes (.md files of the course folder on their computer, which stay the source of truth) to Cortex's copy. " +
    "Each file: its path relative to the course folder and its full content; optional sha256 hash, modification time (ISO) and base_hash (hash of " +
    `Cortex's copy it was last pulled from). ${SYNC_MAX_FILES} files and ${SYNC_MAX_BYTES / 1024} KB per call at most (${NOTE_MAX_BYTES / 1024} KB ` +
    "per file); larger sets take several calls. Markdown only; PDFs go through request_upload. Same content twice = unchanged. When Cortex holds a " +
    "version written elsewhere that was never brought back, both are kept: the most recent at its path, the other as NAME.conflit-YYYY-MM-DD.md. " +
    "When the Cortex app reads the course folder from the computer (start_session app_reads_folder), only the files of sync_only " +
    "(notes/avancement.md and notes/journal-erreurs.md) are copied: the other notes stay on the disk (rejected with local_only, nothing to fix). " +
    "Free of credits; part of the method (Pro plan or lifetime access).",
  kind: "write",
  // Remplace la copie d'un fichier (jamais sans garder l'autre version en cas de conflit) ; rejouable.
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  userSummary: "syncCourse",
  input: z.object({
    course: courseArg,
    files: z.array(z.object({
      path: z.string().min(1).max(160),
      content: z.string().max(NOTE_MAX_BYTES),
      hash: z.string().max(80).optional(),
      mtime: z.string().max(40).optional(),
      base_hash: z.string().max(80).optional().describe("hash of Cortex's copy this local file was last pulled from or synced against, when known: avoids a false conflict."),
    })).min(1).max(SYNC_MAX_FILES),
  }),
  output,
  async run(args, ctx) {
    await requireMethodTool(ctx.principal.userId);
    return ctx.inCourse(args.course, async (c) => {
      try {
        const only = syncOnlyFor(await appReadsFolder()) ?? undefined;
        return { course: courseRefOf(c), ...(await syncNotes(args.files, { only })) };
      } catch (e) {
        throw methodToolError(e);
      }
    });
  },
  summarize: (o) => [
    `Synced ${o.course.label}: ${o.stored.length} stored, ${o.unchanged.length} unchanged, ${o.rejected.length} rejected.`,
    o.conflicts.length ? `${o.conflicts.length} conflict(s): both versions kept, bring them back locally (to_pull).` : "",
    o.to_pull.length ? `${o.to_pull.length} file(s) to bring back locally.` : "",
  ].filter(Boolean).join(" "),
});
