import * as z from "zod/v4";
import { updateCourseRow } from "@/db/courses-store";
import { InvalidCourseError, declaredFormatColumn } from "@/lib/course-create";
import { reloadCourses } from "@/lib/courses";
import { resolveExamFormat } from "@/lib/exam-format";
import { courseArg, courseRef, courseRefOf, examFormatInput, examFormatOf, examFormatSchema } from "../schemas";
import { ToolError, defineTool } from "../tool";
import { errorText } from "@/lib/i18n/user-error";

const output = z.object({
  status: z.enum(["updated"]),
  course: courseRef,
  exam_format: examFormatSchema.describe("The format the generator will now follow: this declaration, with what it leaves out taken from past exams of the same kind."),
});

export default defineTool({
  name: "set_exam_format",
  title: "Declare the exam format of a course",
  description:
    "Declares (or clears) the real exam format of a course: type (qcm, exercises, mixed, composite, essay, oral), number of questions (for a mixed exam: the multiple-choice questions only, with the open ones in open_count: 12 + 3, not 15), duration, language, documents allowed, final or midterm (exam_genre), " +
    "and for multiple-choice exams whether each question has a single correct answer or several (answer_mode). " +
    "Free. Mock exams follow this declaration (e.g. \"4 exercises, 180 min\"), even when the course has past exams: those only fill in what it leaves out (points, question shape, answer mode), " +
    "and only past exams of the same kind (a midterm's grading never applies to a final). " +
    "Changing exam_genre on a course already prepared updates the format at once; its topic weights follow at the next course preparation. " +
    "clear=true removes the declaration.",
  kind: "write",
  // Remplace (ou efface, clear) le format déclaré : destructif ; même appel, même état : idempotent.
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  userSummary: "setExamFormat",
  input: z.object({
    course: courseArg,
    kind: examFormatInput.kind.optional(),
    question_count: examFormatInput.question_count,
    open_count: examFormatInput.open_count,
    duration_min: examFormatInput.duration_min,
    language: examFormatInput.language,
    answer_mode: examFormatInput.answer_mode,
    documents: examFormatInput.documents,
    exam_genre: examFormatInput.exam_genre,
    clear: z.boolean().optional().describe("true = remove the declared format."),
  }),
  output,
  async run(args, ctx) {
    if (!args.clear && !args.kind) throw new ToolError("invalid_input", "Provide “kind” (qcm, exercises, mixed, composite, essay, or oral), or use clear=true to remove the declared format.");
    return ctx.inCourse(args.course, async (c) => {
      let column: string | null = null;
      if (!args.clear) {
        try {
          column = declaredFormatColumn({ kind: args.kind, questionCount: args.question_count, openCount: args.open_count, durationMin: args.duration_min, language: args.language, answerMode: args.answer_mode, documents: args.documents, genre: args.exam_genre });
        } catch (e) {
          if (e instanceof InvalidCourseError) throw new ToolError("invalid_input", errorText("en", e), undefined, e.code);
          throw e;
        }
      }
      if (!(await updateCourseRow(c.id, ctx.principal.userId, { exam_format: column, exam_format_note: null }))) throw new ToolError("not_found", "Course not found.");
      await reloadCourses();
      return { status: "updated" as const, course: courseRefOf(c), exam_format: examFormatOf(await resolveExamFormat()) };
    });
  },
  summarize: (o) => `${o.course.label} exam format: ${o.exam_format.kind ? o.exam_format.summary : "unknown (nothing declared)"}.`,
});
