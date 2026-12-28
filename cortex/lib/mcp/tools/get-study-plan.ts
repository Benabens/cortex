import * as z from "zod/v4";
import { resolveExamFormat } from "@/lib/exam-format";
import { reportFormatFailure } from "@/lib/failure-report";
import { rankTopics, timesFallen, toNextUp, upNext } from "@/lib/next-up";
import { topicsSeenBefore } from "@/lib/method/exercises";
import { programOverview, type ProgramOverview } from "@/lib/program";
import { scheduleStats } from "@/lib/schedule";
import { EMPTY_FALLS } from "@/lib/what-falls";
import { clip, daysUntil } from "../content";
import { courseArg, courseRef, courseRefOf, examFormatOf } from "../schemas";
import { defineTool, READ_ONLY_HINTS } from "../tool";

const topicOut = z.object({
  id: z.number(),
  label: z.string(),
  chapter: z.string().nullable(),
  exam_weight_pct: z.number().describe("Share of past-exam questions on this topic, in %."),
  times_in_exams: z.number().describe("Past exams (one per exam session, mock exams excluded) in which this topic comes up."),
  times_in_my_teacher_exams: z.number().nullable().describe("Of those, the exams of the student's own teacher (the course's teachers); null when it cannot be told."),
  status: z.enum(["never", "seen", "due", "ok"]).describe("never = never seen; seen = in a sheet the student declared done before Cortex (mark_sheets_done), never measured; due = review due now; ok = up to date."),
  mastery: z.number().nullable().describe("Smoothed mastery score 0-10 (null = never practised)."),
});

const output = z.object({
  course: courseRef,
  analyzed: z.boolean().describe("false = the course material has not been analysed yet (no programme)."),
  exam: z.object({
    date: z.string().nullable(), days_left: z.number().nullable(),
    format: z.string().nullable().describe("The exam's composition as Cortex knows it (e.g. 12 multiple-choice + 3 open questions, 62 points) and where it comes from; null when unknown."),
  }),
  stats: z.object({
    topics: z.number(), practised: z.number(), mastered: z.number(), due_now: z.number(),
    coverage_pct: z.number().describe("% of exam weight practised at least once."),
    mastery_pct: z.number().describe("% of exam weight mastered (weighted by score)."),
  }),
  spaced_repetition: z.object({ concepts: z.number(), due: z.number() }),
  exams: z.object({ counted: z.number(), my_teacher: z.number().nullable(), mock: z.number() }).describe(
    "Past exams behind times_in_exams: counted sessions (a statement, its solutions and its versions are one), those of the student's teacher (null when unknown), and mock exams (listed apart, never counted).",
  ),
  next_topic: topicOut.nullable().describe("The single highest-priority topic to work on now."),
  then: z.array(topicOut).describe("The next topics by priority."),
  chapters: z.array(z.object({ seq: z.number(), lecture: z.number().nullable(), title: z.string(), topics: z.number(), topics_seen_in_exams: z.number() })),
  topics: z.array(topicOut).describe("Topics ranked by priority (exam weight × gap × review due)."),
  uncovered_themes: z.array(z.object({ kind: z.enum(["series", "chapter", "section"]), title: z.string() })).describe(
    "Exercise series, course chapters and chapter sections that no topic covers: themes of the syllabus missing from the exam map. Empty when everything is covered or when it cannot be checked.",
  ),
  truncated: z.boolean(),
  app_link: z.string(),
});

type TopicOut = z.infer<typeof topicOut>;

function topicOf(t: ProgramOverview["topics"][number], chapters: ProgramOverview["chapters"], seen: ReadonlySet<number>): TopicOut {
  const ch = t.chapterId == null ? undefined : chapters.find((c) => c.id === t.chapterId);
  return {
    id: t.id,
    label: clip(t.label, 200),
    chapter: ch ? clip(ch.title, 160) : null,
    exam_weight_pct: t.examWeight,
    times_in_exams: timesFallen(t),
    times_in_my_teacher_exams: t.myExamsFallen ?? null,
    // Vue dans une série faite avant Cortex : pas une pratique mesurée (maîtrise, couverture et rang ne bougent pas).
    status: t.status === "never" && seen.has(t.id) ? "seen" : t.status,
    mastery: t.mastery,
  };
}

const MAX_TOPICS = 40;

export default defineTool({
  name: "get_study_plan",
  title: "Get my study plan",
  description:
    "Returns where the student stands in a course's programme: exam countdown, coverage and mastery weighted by how often each topic appears in past exams, " +
    "topics due for review, the course chapters (usable as chapter in generate_mock_exam) and a prioritised list of what to work on next. Read-only and free.",
  kind: "read",
  annotations: READ_ONLY_HINTS,
  userSummary: "getStudyPlan",
  input: z.object({ course: courseArg }),
  output,
  async run({ course }, ctx) {
    return ctx.inCourse(course, async (c) => {
      let ov: ProgramOverview = { topics: [], chapters: [], planOk: false, stats: { total: 0, covered: 0, mastered: 0, due: 0, coveragePct: 0, masteryPct: 0 }, uncovered: [], falls: EMPTY_FALLS };
      try { ov = await programOverview(); } catch { /* cours pas encore analysé : programme vide */ }
      let seen: ReadonlySet<number> = new Set();
      try { seen = await topicsSeenBefore(ov.topics); } catch { /* rien de déclaré */ }
      let sched = { total: 0, due: 0 };
      try { sched = await scheduleStats(); } catch { /* pas de planning */ }
      // rankTopics applique la règle de nextTopic() (lib/next-up) sans recalculer tout le programme.
      const ranked = rankTopics(ov.topics);
      const next = ranked[0] ?? null;
      const nu = next ? toNextUp(next, ov.chapters) : null;
      const byId = new Map(ov.topics.map((t) => [t.id, t]));
      // Même format que l'examen blanc (lib/exam-format) : composition et barème écrits par le code.
      const format = await resolveExamFormat().catch((e) => { reportFormatFailure("format_resolve", e); return null; });
      return {
        course: courseRefOf(c),
        analyzed: ov.stats.total > 0,
        exam: { date: c.examDate ?? null, days_left: daysUntil(c.examDate), format: format?.kind ? examFormatOf(format).summary : null },
        stats: {
          topics: ov.stats.total, practised: ov.stats.covered, mastered: ov.stats.mastered, due_now: ov.stats.due,
          coverage_pct: ov.stats.coveragePct, mastery_pct: ov.stats.masteryPct,
        },
        spaced_repetition: { concepts: sched.total, due: sched.due },
        exams: { counted: ov.falls.counted, my_teacher: ov.falls.myCounted, mock: ov.falls.sessions.filter((x) => x.mock && x.exercises > 0).length },
        next_topic: nu && byId.get(nu.id) ? topicOf(byId.get(nu.id)!, ov.chapters, seen) : null,
        then: upNext(ov, next?.id ?? null).map((u) => byId.get(u.id)).filter((t): t is NonNullable<typeof t> => !!t).map((t) => topicOf(t, ov.chapters, seen)),
        chapters: ov.chapters.slice(0, 40).map((ch) => ({
          seq: ch.seq, lecture: ch.lectureNo, title: clip(ch.title, 160), topics: ch.notionCount, topics_seen_in_exams: ch.fallenCount,
        })),
        topics: ranked.slice(0, MAX_TOPICS).map((t) => topicOf(t, ov.chapters, seen)),
        uncovered_themes: ov.uncovered.slice(0, 40).map((u) => ({ kind: u.kind, title: clip(u.title, 160) })),
        truncated: ranked.length > MAX_TOPICS,
        app_link: `${ctx.appOrigin}/programme?course=${encodeURIComponent(c.id)}`,
      };
    });
  },
  summarize: (o) => {
    if (!o.analyzed) return `${o.course.label}: the syllabus has not been analysed yet. Add the course materials (add_course_source, past exams first), then run prepare_course.`;
    const countdown = (o.exam.days_left !== null ? ` The exam is in ${o.exam.days_left} day(s).` : "") + (o.exam.format ? ` Exam format: ${o.exam.format}.` : "");
    // Aucun libellé de notion ici : ils viennent des documents du cours et restent dans le bloc de données.
    const gaps = o.uncovered_themes.length ? ` ${o.uncovered_themes.length} series, chapter(s) or section(s) of the syllabus have no topic yet (uncovered_themes).` : "";
    return `${o.course.label}: ${o.stats.coverage_pct}% coverage, ${o.stats.mastery_pct}% mastery, ${o.stats.due_now} of ${o.stats.topics} topic(s) due for review.${countdown}${gaps}`;
  },
});
