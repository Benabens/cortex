import * as z from "zod/v4";
import { dueConcepts } from "@/lib/schedule";
import { weaknessesFromNotes } from "@/lib/method/notes-weaknesses";
import { listWeaknesses, weaknessesByTheme } from "@/lib/weaknesses";
import { clip } from "../content";
import { courseArg, courseRef, courseRefOf } from "../schemas";
import { defineTool, READ_ONLY_HINTS } from "../tool";

const output = z.object({
  course: courseRef,
  total: z.number(),
  weak_points: z.array(z.object({
    id: z.number(),
    topic: z.string(),
    theme: z.string().nullable(),
    severity: z.number().describe("1 (minor) to 3 (serious)."),
    times_seen: z.number(),
    description: z.string(),
    source: z.string(),
    logged_at: z.string().nullable(),
  })),
  by_theme: z.array(z.object({ theme: z.string(), count: z.number(), avg_severity: z.number() })),
  from_notes: z.object({
    path: z.string().describe("The student's own file read as the error log (the name from the student profile, or guessed)."),
    source: z.enum(["profile", "usual", "guessed"]),
    total: z.number().describe("Every weak point written in that file, whatever the limit."),
    items: z.array(z.object({ rule: z.string(), section: z.string().nullable().describe("The heading it is written under.") })),
  }).nullable().describe("Weak points read in the student's error-log file (free text or strict format), most costly first; null when Cortex has no copy of the file."),
  due_for_review: z.array(z.string()).describe("Concepts due now in spaced repetition (never tested or overdue)."),
  app_link: z.string(),
});

export default defineTool({
  name: "get_weak_points",
  title: "Get my weak points",
  description:
    "Returns the student's tracked weak points for a course, most serious first (topic, theme, severity, the note explaining the gap), " +
    "grouped by theme, plus the weak points written in the student's own error-log file (from_notes: faiblesses.md…) and the concepts due for spaced-repetition review. Read-only and free.",
  kind: "read",
  annotations: READ_ONLY_HINTS,
  userSummary: "getWeakPoints",
  input: z.object({
    course: courseArg,
    limit: z.number().int().min(1).max(50).optional().describe("Maximum weak points returned (default 20)."),
  }),
  output,
  async run({ course, limit }, ctx) {
    return ctx.inCourse(course, async (c) => {
      const all = (await listWeaknesses()).filter((w) => w.topic && w.topic !== "(\u00e0 analyser)");
      const sorted = [...all].sort((a, b) => b.severity - a.severity || (b.timesSeen ?? 0) - (a.timesSeen ?? 0) || String(b.loggedAt ?? "").localeCompare(String(a.loggedAt ?? "")));
      const fromNotes = await weaknessesFromNotes({ max: limit ?? 20 });
      return {
        course: courseRefOf(c),
        total: all.length,
        weak_points: sorted.slice(0, limit ?? 20).map((w) => ({
          id: w.id,
          topic: clip(w.topic, 200),
          theme: w.theme,
          severity: w.severity,
          times_seen: w.timesSeen ?? 1,
          description: clip(w.description, 600),
          source: w.source,
          logged_at: w.loggedAt,
        })),
        by_theme: (await weaknessesByTheme()).slice(0, 15).map((t) => ({ theme: clip(t.theme, 120), count: t.count, avg_severity: t.avgSeverity })),
        from_notes: fromNotes ? { ...fromNotes, items: fromNotes.items.map((i) => ({ rule: clip(i.rule, 200), section: i.section && clip(i.section, 120) })) } : null,
        due_for_review: (await dueConcepts(10)).map((s) => clip(s, 160)),
        app_link: `${ctx.appOrigin}/faiblesses?course=${encodeURIComponent(c.id)}`,
      };
    });
  },
  summarize: (o) => {
    const notes = o.from_notes?.total ? ` ${o.from_notes.total} more written in ${o.from_notes.path}.` : "";
    return o.total
      ? `${o.course.label}: ${o.total} tracked weak point(s), including ${o.weak_points.filter((w) => w.severity >= 3).length} serious one(s).${notes}`
      : o.from_notes?.total ? `${o.course.label}: none tracked by Cortex, ${o.from_notes.total} written in ${o.from_notes.path}.` : `${o.course.label}: no weak points are tracked yet.`;
  },
});
