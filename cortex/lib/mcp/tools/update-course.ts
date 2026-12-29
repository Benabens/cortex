import * as z from "zod/v4";
import { updateCourseRow } from "@/db/courses-store";
import { InvalidCourseError, coursePatchOf } from "@/lib/course-create";
import { listCoursesOf, reloadCourses } from "@/lib/courses";
import { resolveExamFormat } from "@/lib/exam-format";
import { errorText } from "@/lib/i18n/user-error";
import { courseLabel, sameCourseCode } from "../courses";
import { courseArg, courseRef, courseRefOf, examFormatInput, examFormatOf, examFormatSchema } from "../schemas";
import { ToolError, defineTool } from "../tool";
import { isCalendarDate } from "@/lib/exam-date";

const output = z.object({
  status: z.enum(["updated"]),
  course: courseRef,
  name: z.string(),
  code: z.string().nullable(),
  exam_date: z.string().nullable().describe("Exam date, YYYY-MM-DD; null when unknown."),
  exam_format: examFormatSchema.describe("The format the generator will now follow: the declaration, with what it leaves out taken from past exams of the same kind."),
  archived: z.boolean().describe("true: hidden from list_courses and from the semester overview; still reachable by its id or code."),
});

/**
 * MODIFIER UN COURS (retours d'un agent sur un vrai compte, 16/12) : renommer, changer le code, la date et le
 * format d'examen, archiver ou désarchiver. Gratuit ; seul le propriétaire du cours le modifie (le cours d'un
 * autre compte n'existe pas pour lui) ; aucune confirmation, comme create_course et set_exam_format (la
 * confirmation ne vaut que pour une dépense). Validation partagée avec la page du cours (coursePatchOf).
 */
export default defineTool({
  name: "update_course",
  title: "Update a course",
  description:
    "Changes a course of the student's own Cortex account: its name, its code, its exam date (YYYY-MM-DD, null clears it), " +
    "its declared exam format (same fields as set_exam_format, null clears it), or archives it (archived=true) and brings it back " +
    "(archived=false). Only the fields given change; the id never does. An archived course disappears from list_courses (unless " +
    "include_archived) and from the semester overview, and stays reachable by its id or code. Free, no model.",
  kind: "write",
  // Remplace ou efface des valeurs du cours : destructif ; le même appel laisse le même état : idempotent.
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  userSummary: "updateCourse",
  input: z.object({
    course: courseArg,
    name: z.string().min(2).max(80).optional().describe("New course name."),
    code: z.string().max(24).optional().describe("New exam / course code, e.g. \"MATH-203\"; an empty string removes it."),
    exam_date: z.string().max(10).refine(isCalendarDate, "exam_date must be a real calendar date, YYYY-MM-DD").nullable().optional().describe("Exam date, YYYY-MM-DD (a real calendar date; anything else is refused); null clears it."),
    exam_format: z.object(examFormatInput).nullable().optional().describe("Real format of the exam; null clears the declared format."),
    archived: z.boolean().optional().describe("true archives the course (hidden from lists and plans), false brings it back."),
  }),
  output,
  async run(args, ctx) {
    const userId = ctx.principal.userId;
    const { course, archived, ...fields } = args;
    if (Object.values(fields).every((v) => v === undefined) && archived === undefined) {
      throw new ToolError("invalid_input", "Nothing to change: give name, code, exam_date, exam_format or archived.");
    }
    return ctx.inCourse(course, async (c) => {
      const code = fields.code?.trim();
      // À la ponctuation près, comme create_course : « MATH 203 » et « MATH-203 » sont le même code.
      const twin = code ? listCoursesOf(userId).find((o) => o.id !== c.id && sameCourseCode(o.examCode, code)) : undefined;
      if (twin) throw new ToolError("conflict", `Another course already uses code ${code}: ${courseLabel(twin)} (id ${twin.id}).`);
      let patch;
      try {
        patch = coursePatchOf({ name: fields.name, code: fields.code, examDate: fields.exam_date, examFormat: fields.exam_format, archived });
      } catch (e) {
        if (e instanceof InvalidCourseError) throw new ToolError("invalid_input", errorText("en", e), undefined, e.code);
        throw e;
      }
      // Réarchiver un cours déjà archivé garde la date de son archivage.
      if (archived && c.archived) delete patch.archived_at;
      if (Object.values(patch).some((v) => v !== undefined) && !(await updateCourseRow(c.id, userId, patch))) throw new ToolError("not_found", "Course not found.");
      await reloadCourses();
      const now = listCoursesOf(userId).find((o) => o.id === c.id);
      if (!now) throw new ToolError("internal", "The course was updated but is not visible yet. Try list_courses in a moment.");
      return {
        status: "updated" as const, course: courseRefOf(now), name: now.name, code: now.examCode || null,
        exam_date: now.examDate ?? null, exam_format: examFormatOf(await resolveExamFormat()), archived: !!now.archived,
      };
    });
  },
  summarize: (o) => `${o.course.label} updated${o.archived ? " (archived)" : ""}: exam ${o.exam_date ?? "date unknown"}, ` +
    `format ${o.exam_format.kind ? o.exam_format.summary : "unknown"}.`,
});
