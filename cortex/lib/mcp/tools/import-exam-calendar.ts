import * as z from "zod/v4";
import { importExamCalendar } from "@/lib/method/exam-calendar";
import { defineTool } from "../tool";
import { methodToolError, requireMethodTool } from "./method-errors";

const output = z.object({
  events_read: z.number(),
  matched: z.array(z.object({
    course: z.string().describe("Course id in the student profile (courses.ID.*)."),
    date: z.string(), time: z.string().nullable(), room: z.string().nullable(), duration_min: z.number().nullable(), summary: z.string(),
  })).describe("Exam events recorded in the profile as deduced: each needs the student's confirmation."),
  unmatched: z.array(z.object({ summary: z.string(), date: z.string(), time: z.string().nullable(), reason: z.enum(["no_course", "earlier_event_same_course"]) })),
  changed: z.array(z.string()),
  kept: z.array(z.string()).describe("Fields NOT changed: the student had declared or confirmed them."),
});

export default defineTool({
  name: "import_exam_calendar",
  title: "Import exam dates from a calendar (.ics)",
  description:
    "Reads an exam calendar in iCalendar format (.ics text, e.g. the exam schedule exported from the institution) and records each exam it can " +
    "match to a course of the student profile or of Cortex as deduced fields courses.ID.exam.{date,time,room,duration_min}; dates the student " +
    "declared or confirmed are kept (kept). Only exam-like events unless all_events. Times are wall-clock times in the calendar's zone, or in " +
    "timezone (default: student.timezone of the profile) for UTC times. Free of credits; part of the method (Pro plan or lifetime access).",
  kind: "write",
  // Remplace des champs déduits de la fiche (jamais un champ dit ou confirmé) ; rejouable.
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  userSummary: "importExamCalendar",
  input: z.object({
    ics: z.string().min(1).max(200_000).describe("Content of the .ics file."),
    timezone: z.string().max(64).optional().describe("IANA time zone (e.g. Europe/Paris) to read UTC times in."),
    all_events: z.boolean().optional().describe("true: every event, not only those that look like exams."),
  }),
  output,
  async run(args, ctx) {
    await requireMethodTool(ctx.principal.userId);
    try {
      return await importExamCalendar(ctx.principal.userId, args.ics, { timezone: args.timezone, allEvents: args.all_events });
    } catch (e) {
      throw methodToolError(e);
    }
  },
  // Titres, salles et descriptions viennent du calendrier : ils restent dans le bloc de données.
  summarize: (o) => [
    `${o.events_read} event(s) read; ${o.matched.length} exam(s) recorded as deduced, to confirm with the student: ${o.matched.map((m) => `${m.course} ${m.date}`).join(", ") || "none"}.`,
    o.kept.length ? `Kept (declared or confirmed): ${o.kept.join(", ")}.` : "",
    o.unmatched.length ? `${o.unmatched.length} event(s) not matched to a course.` : "",
  ].filter(Boolean).join("\n"),
});
