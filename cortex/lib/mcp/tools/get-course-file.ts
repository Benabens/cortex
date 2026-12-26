import * as z from "zod/v4";
import { NOTE_SCHEMA_DOC, NOTE_TYPES } from "@/lib/method/note-format";
import { listNotes, readNote } from "@/lib/method/notes";
import { courseArg, courseRef, courseRefOf } from "../schemas";
import { defineTool, READ_ONLY_HINTS } from "../tool";
import { methodToolError } from "./method-errors";

const meta = z.object({
  path: z.string(), type: z.enum(NOTE_TYPES), semaine: z.number().nullable(), partie: z.string().nullable(), maj: z.string(),
  bytes: z.number(), hash: z.string(), copied_at: z.string(), origin: z.enum(["local", "cortex"]),
});

/**
 * Contenu rendu par tranches : un résultat d'outil est borné (MAX_RESULT_CHARS), une note peut
 * peser 200 Ko. Tronquer serait une perte de données au rapatriement (l'assistant écrirait le
 * morceau à la place du fichier) : l'assistant enchaîne les appels avec `offset` jusqu'à
 * `next_offset: null`, puis vérifie l'empreinte du tout.
 */
export const FILE_SLICE_CHARS = 12_000;
/** Liste paginée de même : 400 notes au plus par cours, ≈ 200 caractères chacune. */
export const LIST_PAGE = 120;

const output = z.object({
  course: courseRef,
  files: z.array(meta).describe("Without path: the note files of the course, from offset."),
  files_total: z.number().describe("Number of note files Cortex keeps for the course."),
  files_next_offset: z.number().nullable().describe("Not null: the list continues, call again without path with this offset."),
  file: meta.extend({
    content: z.string().describe("The file content from offset (a slice of the whole file when next_offset is not null)."),
    offset: z.number(),
    total_chars: z.number(),
    next_offset: z.number().nullable().describe("Not null: the file continues, call again with this offset and append. Check the sha256 of the whole file against hash."),
  }).nullable().describe("With path: that file and its content (null if Cortex has no copy)."),
  format: z.string().describe("The course folder format and the YAML header (optional: deduced from the path when absent)."),
});

/** Jamais au milieu d'une paire de substitution (un émoji coupé en deux corromprait le fichier). */
function sliceStart(text: string, i: number): number {
  return i > 0 && i < text.length && /[\uDC00-\uDFFF]/.test(text[i]) ? i - 1 : i;
}

export default defineTool({
  name: "get_course_file",
  title: "Read the course notes kept by Cortex",
  description:
    "Reads Cortex's copy of the student's course notes (the .md files of the course folder: README.md, cours/, series/, annales/, fiches/, notes/). " +
    "Without path: the list of files with their copy date (in pages for a large folder). With path (e.g. notes/avancement.md): that file; a long file comes in slices (offset = " +
    "next_offset of the previous call, until next_offset is null). Serves sessions without access to the student's files, and the files " +
    "listed in to_pull by start_session. Free, read-only.",
  kind: "read",
  annotations: READ_ONLY_HINTS,
  userSummary: "getCourseFile",
  input: z.object({
    course: courseArg,
    path: z.string().min(1).max(160).optional().describe("Path relative to the course folder, e.g. notes/a-revoir.md."),
    offset: z.number().int().min(0).optional().describe("With path: where to continue reading a long file (file.next_offset of the previous call). Without path: where to continue the list (files_next_offset)."),
  }),
  output,
  async run(args, ctx) {
    return ctx.inCourse(args.course, async (c) => {
      const view = (n: Awaited<ReturnType<typeof listNotes>>[number]) => ({
        path: n.path, type: n.type, semaine: n.semaine, partie: n.partie, maj: n.maj, bytes: n.bytes, hash: n.hash, copied_at: n.updated_at, origin: n.origin,
      });
      try {
        if (!args.path) {
          const all = await listNotes();
          const from = Math.min(args.offset ?? 0, all.length);
          const to = Math.min(from + LIST_PAGE, all.length);
          return {
            course: courseRefOf(c), files: all.slice(from, to).map(view), files_total: all.length,
            files_next_offset: to < all.length ? to : null, file: null, format: NOTE_SCHEMA_DOC,
          };
        }
        const n = await readNote(args.path);
        const none = { files: [], files_total: 0, files_next_offset: null, format: NOTE_SCHEMA_DOC };
        if (!n) return { course: courseRefOf(c), ...none, file: null };
        const offset = sliceStart(n.content, Math.min(args.offset ?? 0, n.content.length));
        const end = sliceStart(n.content, Math.min(offset + FILE_SLICE_CHARS, n.content.length));
        return {
          course: courseRefOf(c), ...none,
          file: { ...view(n), content: n.content.slice(offset, end), offset, total_chars: n.content.length, next_offset: end < n.content.length ? end : null },
        };
      } catch (e) {
        throw methodToolError(e);
      }
    });
  },
  summarize: (o) => o.file
    ? `${o.file.path} (${o.course.label}), copy of ${o.file.copied_at}.${o.file.next_offset === null ? "" : ` Slice ${o.file.offset}-${o.file.next_offset} of ${o.file.total_chars} characters: call again with offset ${o.file.next_offset}.`}`
    : o.files_total ? `${o.files_total} note file(s) for ${o.course.label}${o.files_next_offset === null ? "" : `; ${o.files.length} listed here, call again with offset ${o.files_next_offset} for the rest`}.` : `Cortex has no notes yet for ${o.course.label}.`,
});
