import * as z from "zod/v4";
import { trackServerEvent } from "@/lib/analytics/posthog";
import { getUsageLimits } from "@/lib/billing/limits";
import { SOURCE_CATEGORIES, SourceError, addTextSource, addUrlSource } from "@/lib/course-source";
import { trackLoopsEvent } from "@/lib/loops";
import { errorText } from "@/lib/i18n/user-error";
import { indexNewMaterial, indexingNote } from "@/lib/method/upload";
import { pushEnabled } from "@/lib/push/config";
import { courseArg, courseRef, courseRefOf } from "../schemas";
import { ToolError, codeForStatus, defineTool } from "../tool";

const output = z.object({
  status: z.enum(["added"]),
  course: courseRef,
  source: z.object({
    file: z.string().describe("File name stored in the course."),
    folder: z.string().describe("Where it was filed: refs (past exams), lectures, series (exercises), notes, exam-samples (official sample questions), exam-info (exam instructions), sites, images or misc."),
    bytes: z.number(),
    content_type: z.string(),
  }),
  next_steps: z.string(),
});

export default defineTool({
  name: "add_course_source",
  title: "Add a course material",
  get description() {
    return "Adds one material to a course, from a public https URL (PDF, web page or plain text, 30 MB max; redirects are not followed, so the URL must be the final one), " +
    "from pasted text, or from a file of the conversation when the client passes one (file). " +
    (pushEnabled() ? "For PDFs on the student's own computer, the cortex push command sends them directly. " : "") +
    "For a file behind the student's login, use request_upload instead. Free; the file counts toward the account's storage quota. category says what the material is: past_exam (an exam from a previous year; " +
    "Cortex learns the exam format from it), lecture, exercises, notes, sample_questions (official example questions published by the teacher, whose style is imitated " +
    "when there are no past exams) or exam_info (exam instructions such as a syllabus or course page, e.g. \"MCQ, 45 min\"); when omitted, it is guessed from the file name. " +
    "Its text is indexed right away, at no cost, so search and the exercise tools can read it; prepare_course then analyses the whole course. On a free account, Cortex keeps only the material's text index, " +
    "not the file (Premium keeps originals in the cloud).";
  },
  kind: "write",
  // Ajout pur (jamais d'écrasement : « -2 », « -3 »…) ; lit une URL hors de Cortex.
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  userSummary: "addCourseSource",
  // ChatGPT passe un fichier de la conversation (déposé par l'étudiant) dans « file » : une URL de
  // téléchargement temporaire, lue comme une URL publique. Les autres clients ignorent l'indication.
  meta: { "openai/fileParams": ["file"] },
  input: z.object({
    course: courseArg,
    url: z.string().url().max(2000).optional().describe("Public https URL of a PDF, web page or text file. Give one of url, text or file."),
    text: z.string().min(1).max(200_000).optional().describe("Pasted text (stored as Markdown). Give one of url, text or file."),
    file: z.object({
      download_url: z.string().url().max(4000),
      file_id: z.string().max(200).describe("Identifier given by the client (not used by Cortex)."),
      mime_type: z.string().max(200).optional(),
      file_name: z.string().max(200).optional(),
    }).optional().describe("A file of the conversation, when the client provides one (download_url is read once). Give url, text or file."),
    title: z.string().min(1).max(120).optional().describe("Name for the stored file, e.g. \"Final 2024\" (default: from the URL)."),
    category: z.enum(SOURCE_CATEGORIES).optional().describe("past_exam, lecture, exercises, notes, sample_questions or exam_info."),
  }),
  output,
  async run(args, ctx) {
    const given = [args.url, args.text, args.file].filter((v) => v !== undefined).length;
    if (given !== 1) throw new ToolError("invalid_input", "Provide exactly one of “url”, “text” or “file”.");
    const fileTitle = args.file?.file_name ? args.file.file_name.replace(/\.[A-Za-z0-9]{1,5}$/, "") : undefined;
    const url = args.url ?? args.file?.download_url;
    return ctx.inCourse(args.course, async (c) => {
      let saved;
      try {
        saved = url
          ? await addUrlSource(c.id, { url, title: args.title ?? fileTitle, category: args.category })
          : await addTextSource(c.id, { text: args.text!, title: args.title, category: args.category });
      } catch (e) {
        if (e instanceof SourceError) throw new ToolError(codeForStatus(e.status), errorText("en", e), undefined, e.code);
        throw e;
      }
      // Indexé tout de suite, comme un envoi par ticket (lib/method/upload) : la méthode le lit sans attendre
      // prepare_course. Compte gratuit : l'original ne reste pas sur le serveur, il partirait sans index.
      const indexing = indexingNote(await indexNewMaterial(c.id), saved.home);
      void trackLoopsEvent({ userId: ctx.principal.userId }, "sources_added", { course: c.id, count: 1 }).catch(() => {});
      trackServerEvent("source_uploaded", ctx.principal.userId, { count: 1, via: "mcp" });
      const steps = saved.folder === "refs" ? await pastExamNextSteps(ctx.principal.userId) : "Add the other materials the same way, then call prepare_course to (re)build the course.";
      return {
        status: "added" as const,
        course: courseRefOf(c),
        source: { file: saved.name, folder: saved.folder, bytes: saved.bytes, content_type: saved.contentType },
        next_steps: `${indexing} ${steps}`,
      };
    });
  },
  summarize: (o) => `Material added to ${o.course.label}: ${o.source.file} (${o.source.folder}, ${Math.max(1, Math.round(o.source.bytes / 1024))} KB). ` +
    (o.source.folder === "refs"
      ? "The material was added for free. prepare_course will read this past exam’s format and quote its cost before any charge."
      : "Call prepare_course after adding all materials."),
});

/**
 * Une annale ne sert qu'une fois son format relu, par prepare_course : un job payant (crédits
 * et une génération du jour). L'ajout, lui, est gratuit ; le coût de la suite est dit ici,
 * avant que l'assistant ne le demande, puis devisé par prepare_course avant tout débit.
 */
async function pastExamNextSteps(userId: string): Promise<string> {
  // Même verdict que get_account_status et les devis : propriétaire et facturation coupée → 0 crédit ;
  // remaining null → aucune limite du jour ne la compte.
  const prepare = (await getUsageLimits(userId)).generations.prepare;
  const price = [
    prepare.costCredits > 0 ? `${prepare.costCredits} credit${prepare.costCredits === 1 ? "" : "s"}` : null,
    prepare.remaining !== null ? "one daily generation" : null,
  ].filter(Boolean).join(" and ");
  const cost = price
    ? `prepare_course reads its exam format: it costs ${price}, quoted before anything is charged.`
    : "prepare_course reads its exam format (nothing is charged or counted on this account).";
  return `Past exam stored for free. ${cost} Add the other materials first, then call prepare_course once.`;
}
