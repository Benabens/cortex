import * as z from "zod/v4";
import { NOTE_MAX_BYTES } from "@/lib/method/note-format";
import { KEY_NOTE_ROLES, guessedMessage, resolveKeyNote } from "@/lib/method/key-notes";
import { appReadsFolder, syncOnlyFor } from "@/lib/method/local-reads";
import { SYNC_MAX_BYTES, SYNC_MAX_FILES, SYNC_PLAN_MAX_FILES, syncNotes } from "@/lib/method/notes";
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
  warnings: z.array(problem).describe("Copied, with something to fix: a header value was invalid and replaced by the deduced one, the header type differs from the usual one for this path, (code error_log_unreadable) Cortex reads no rule in the error log, the message gives the line format to use; or (code key_note_guessed) Cortex guessed from its name that this file is the student's error log or to-review list: record it in the profile as the message says."),
  to_pull: z.array(z.object({ path: z.string(), hash: z.string(), updated_at: z.string() })).describe("Fetch with get_course_file and write locally."),
  to_send: z.array(z.string()).optional().describe("Only in the answer to a plan (files sent with path and hash, no content): the files whose content Cortex wants; send exactly these in a second call, with content, BEFORE fetching to_pull. Nothing was copied by the plan."),
});

export default defineTool({
  name: "sync_course",
  title: "Sync the course notes to Cortex",
  description:
    "Copies the student's course notes (.md files of the course folder on their computer, which stay the source of truth) to Cortex's copy. " +
    "Each file: its path relative to the course folder and its full content; optional sha256 hash, modification time (ISO) and base_hash (hash of " +
    `Cortex's copy it was last pulled from). ${SYNC_MAX_FILES} files and ${SYNC_MAX_BYTES / 1024} KB per call at most (${NOTE_MAX_BYTES / 1024} KB ` +
    "per file); larger sets take several calls. Many files: two steps. First a PLAN, the same call with only path and hash (sha256 of the UTF-8 content) per file, no content, " +
    `up to ${SYNC_PLAN_MAX_FILES} files; nothing is copied, the answer adds to_send (the files Cortex wants: new, or different from its copy, even one it wrote that was never fetched). ` +
    "Then the to_send files go in a second call with their content, before to_pull is fetched (fetching it first overwrites the local file); to_pull then lists the conflict copies too. A call is a plan or a send, not both. " +
    "Markdown only; PDFs go through request_upload. Any healthy sub-folder is accepted (e.g. entrainement-asm/README.md). " +
    "The YAML header is optional: without it (or with fields missing) the type is deduced from the path (README.md of any folder = readme, cours-* = cours, prep-* = preparation, else the folder, else autre), " +
    "the matiere from the course, no week, and maj from the mtime you send or today; an invalid value is replaced by the deduced one, with a warning. " +
    "Same content twice = unchanged. When Cortex holds a " +
    "version written elsewhere that was never brought back, both are kept: the most recent at its path, the other as NAME.conflit-YYYY-MM-DD.md. " +
    "When the Cortex app reads the course folder from the computer (start_session app_reads_folder), only the files of sync_only " +
    "(notes/avancement.md, the error log and the to-review list, notes/journal-erreurs.md and notes/a-revoir.md or the student's own files named in the profile) are copied: the other notes stay on the disk (local_only, nothing to fix). " +
    "Free of credits; part of the method (Pro plan or lifetime access).",
  kind: "write",
  // Remplace la copie d'un fichier (jamais sans garder l'autre version en cas de conflit) ; rejouable.
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  userSummary: "syncCourse",
  input: z.object({
    course: courseArg,
    files: z.array(z.object({
      path: z.string().min(1).max(160),
      content: z.string().max(NOTE_MAX_BYTES).optional().describe("full content of the file; leave out for every file of the call to ask for a plan (then hash is required)."),
      hash: z.string().max(80).optional().describe("sha256 (hex) of the UTF-8 content; required in a plan."),
      mtime: z.string().max(40).optional(),
      base_hash: z.string().max(80).optional().describe("hash of Cortex's copy this local file was last pulled from or synced against, when known: avoids a false conflict."),
    })).min(1).max(SYNC_PLAN_MAX_FILES),
  }),
  output,
  async run(args, ctx) {
    await requireMethodTool(ctx.principal.userId);
    return ctx.inCourse(args.course, async (c) => {
      try {
        // Les fichiers de faiblesses sous leur vrai nom (fiche, habituel, ou deviné dans ce lot même) : le journal passe la
        // synchro légère et reçoit l'avertissement de format ; un nom deviné est dit pour être noté dans la fiche.
        const keys = await Promise.all(KEY_NOTE_ROLES.map((r) => resolveKeyNote(r, { alsoPaths: args.files.map((f) => f.path) })));
        const errorLog = keys.find((k) => k.role === "error_log")!.path;
        const toReview = keys.find((k) => k.role === "to_review")!.path;
        const guessed = keys.filter((k) => k.source === "guessed").map((k) => ({ path: k.path, message: guessedMessage(k) }));
        const only = syncOnlyFor(await appReadsFolder(), { errorLog, toReview }) ?? undefined;
        return { course: courseRefOf(c), ...(await syncNotes(args.files, { only, errorLog, guessed })) };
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
