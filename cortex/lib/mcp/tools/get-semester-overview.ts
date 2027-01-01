import * as z from "zod/v4";
import { semesterOverview, type CourseOverview } from "@/lib/method/overview";
import { defineTool, READ_ONLY_HINTS } from "../tool";
import { requireMethodTool } from "./method-errors";

const risk = z.enum(["high", "medium", "low", "unknown"]);
const output = z.object({
  day: z.string(),
  semester_week: z.number().nullable().describe("Week of the semester (from student.semester_start), null when unknown."),
  rhythm: z.string().nullable().describe("The working rhythm the student declared (work.rhythm), to respect when planning."),
  weekly_hours: z.number().nullable().describe("Hours per week the student declared (work.weekly_availability)."),
  rules: z.object({ hours_per_sheet: z.number() }).describe("Estimation rules used below."),
  courses: z.array(z.object({
    course: z.object({ cortex_id: z.string().nullable(), profile_id: z.string().nullable(), name: z.string(), code: z.string().nullable() }),
    exam: z.object({ date: z.string().nullable(), days_left: z.number().nullable() }),
    sheets: z.object({
      total: z.number(), worked: z.number().describe("Sheets worked: every exercise of the sheet tried at least once, skipped or declared done before Cortex, at least one tried or declared (a sheet skipped entirely does not count)."),
      declared_done: z.number().describe("Sheets counted as done because the student declared them done before Cortex (mark_sheets_done): no verdict, no mastery."),
      missed_exercises: z.number(),
      next_sheet: z.object({
        id: z.number(), title: z.string(),
        next_exercise: z.number().describe("Its first exercise neither tried, skipped nor declared done."),
        exercises_done: z.number().describe("Exercises of this sheet already tried or declared done before Cortex (a skipped exercise is never counted as done)."),
        exercises_skipped: z.number().describe("Exercises of this sheet marked as skipped (skip_exercise): they no longer keep the sheet from being finished."),
        exercises_total: z.number(),
      }).nullable().describe("The first sheet not done yet. A sheet already started is finished before the next one is proposed."),
      next_past_exam: z.object({
        id: z.number().describe("Document id: exercise it with get_exercise / record_attempt like a sheet."),
        title: z.string().describe("Readable title: say this, never the id."),
        kind: z.enum(["final", "midterm"]), year: z.number().nullable(),
      }).nullable().optional().describe("Once the sheets are done: the next past exam in the order CHOSEN for this course (past_exam_order), null when no order was chosen. Past exams never count in total, hours or next_sheet, even when filed among the sheets."),
      past_exams: z.array(z.object({
        id: z.number(), title: z.string(), kind: z.enum(["final", "midterm"]), year: z.number().nullable(),
        exercises_tried: z.number().describe("Exercises of this past exam with at least one recorded attempt; 0 = still fresh."),
      })).optional().describe("Every past exam of the course, listed oldest first. The listing is a filing order, not advice: Cortex recommends no order here."),
      past_exam_order: z.object({ ids: z.array(z.number()), set_at: z.string() }).nullable().optional()
        .describe("The order the student or an assistant recorded with set_past_exam_order, null when none. A choice, not a finding: it can be rethought from past_exams alone and replaced at any time."),
    }).nullable().describe("Exercise sheets on Cortex (documents of numbered exercises; notes, summaries, checklists, visualisations, solutions and past exams are not sheets) and the student's work on them; null when the course is only in the profile."),
    last_exercise: z.object({ sheet_id: z.number(), exercise: z.number(), on: z.string(), days_ago: z.number() }).nullable(),
    weeks: z.object({ current: z.number().nullable(), covered: z.number().nullable(), behind: z.number().nullable() })
      .describe("Semester week, latest week covered by the lecture notes, and the gap. A part (partie: 2b) counts as the week the course's parts_plan gives it; without a plan, or when the plan does not name the part, covered and behind stay null (never a made-up gap)."),
    weak_points: z.number().nullable().describe("Weak points written in the student's own error-log file (free text or strict format), counted in Cortex's copy of it; null when Cortex has no copy. No model call."),
    parts: z.object({
      covered: z.string().describe("Latest part (e.g. 2b) named by a lecture or progress note (partie: header, or a file name such as cours-2b.md)."),
      expected: z.string().nullable().describe("Last part the course's parts_plan schedules by the current week; null without plan."),
      behind: z.number().nullable().describe("Parts the plan schedules by now that the notes do not cover yet; null without plan. Not the same unit as weeks.behind, which counts weeks since the week of the covered part."),
    }).nullable().describe("Coverage in parts, for a course split in parts or chapters (1a, 1b, 2a…); null when no note carries a part."),
    hours_needed: z.number().nullable().describe("Sheets not done yet × hours_per_sheet."),
    risk: risk.describe("Hours needed against the hours available before the exam, shared among the courses still to sit: high above 100%, medium above 70%."),
    points_per_hour: z.number().nullable().describe("Ranking score: the course weight from the profile (1 when unknown) × share of sheets not done yet ÷ hours needed. Not a predicted grade."),
    credits: z.number().nullable(),
    grade_goal: z.string().nullable(),
  })).describe("Every course of the account and of the profile (dropped ones and past exams left out), riskiest first; by code when no course has an exam date."),
  today: z.array(z.string()).describe("Up to 3 concrete actions for the day, one per course, riskiest first. When no course has an exam date: the onboarding as the only action, no paid job."),
});

/** Les faits et le choix enregistré, rien d'autre : la proposition du modèle et l'ordre mécanique restent à l'app (lib/method/past-exam-order). */
function forAssistant({ past_exams: p, next_past_exam, ...sheets }: NonNullable<CourseOverview["sheets"]>) {
  if (!p) return sheets;
  return {
    ...sheets,
    next_past_exam: p.source === "chosen" ? next_past_exam ?? null : null,
    past_exams: p.exams.slice(-60),
    past_exam_order: p.chosen && { ids: p.chosen.ids, set_at: p.chosen.at },
  };
}

export default defineTool({
  name: "get_semester_overview",
  title: "Semester overview",
  description:
    "Overview of every course of the student at once: exam date and days left, real delay (last exercise worked, lecture weeks not covered " +
    "by the notes, counted in weeks or in parts through the course's parts_plan), hours still needed, risk, exam points per hour of work, and a 3-line plan for the day. Deterministic, from the student " +
    "profile, the exercise sheets and the recorded attempts; the estimation rules are returned with the result. day (YYYY-MM-DD) plans " +
    "another day, e.g. tomorrow. Complements get_study_plan, which plans one course. Free of credits, read-only; part of the method (Pro plan or lifetime access).",
  kind: "read",
  annotations: READ_ONLY_HINTS,
  userSummary: "getSemesterOverview",
  input: z.object({ day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("Day to plan (YYYY-MM-DD); default today.") }),
  output,
  async run(args, ctx) {
    await requireMethodTool(ctx.principal.userId);
    const o = await semesterOverview(ctx.principal.userId, args.day);
    return { ...o, courses: o.courses.map((c) => ({ ...c, sheets: c.sheets && forAssistant(c.sheets) })) };
  },
  // Les noms de cours viennent de la fiche de l'étudiant : ils restent dans le bloc de données.
  summarize: (o) => {
    const high = o.courses.filter((c) => c.risk === "high").length;
    return `Semester overview for ${o.day}: ${o.courses.length} course(s)${high ? `, ${high} at high risk` : ""}; ${o.today.length} action(s) for the day in "today".`;
  },
});
