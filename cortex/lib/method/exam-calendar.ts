import { slugify } from "@/lib/course-create";
import { listCoursesOf } from "@/lib/courses";
import { looksLikeExam, matchCourse, parseIcs, type CourseRef } from "./ics";
import { getProfile, patchProfile, profileCoursesFor, type ProfilePatch } from "./profile";

/**
 * DATES D'EXAMEN DEPUIS UN CALENDRIER (B14, méthode) — un fichier .ics (export du calendrier
 * d'examens de l'établissement) devient des champs `courses.<id>.exam.*` de la fiche, en
 * provenance `deduced` : l'assistant les fait confirmer par l'étudiant. Une date dite ou
 * confirmée n'est jamais remplacée (règle de patchProfile, rendue dans `kept`).
 * Cours candidats : ceux de la fiche (identifiant, nom, code, cours Cortex relié) et les cours
 * Cortex du compte qui n'y sont pas encore (ils y entrent, reliés par `cortex_course`).
 */

export type CalendarImport = {
  events_read: number;
  matched: Array<{ course: string; date: string; time: string | null; room: string | null; duration_min: number | null; summary: string }>;
  unmatched: Array<{ summary: string; date: string; time: string | null; reason: "no_course" | "earlier_event_same_course" }>;
  changed: string[];
  kept: string[];
};

const COURSE_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const MAX_EVENTS = 300;

function validZone(tz: unknown): string | undefined {
  if (typeof tz !== "string" || !tz.trim()) return undefined;
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz.trim() });
    return tz.trim();
  } catch {
    return undefined;
  }
}

export async function importExamCalendar(userId: string, ics: string, opts: { timezone?: string; allEvents?: boolean } = {}): Promise<CalendarImport> {
  const profile = await getProfile(userId);
  const timezone = validZone(opts.timezone) ?? validZone(profile.fields["student.timezone"]?.value);
  const events = parseIcs(ics, { timezone });
  const considered = (opts.allEvents ? events : events.filter(looksLikeExam)).slice(0, MAX_EVENTS);

  const refs = new Map<string, CourseRef & { cortex?: string }>();
  for (const [key, f] of Object.entries(profile.fields)) {
    const m = /^courses\.([^.]+)\.(name|code|cortex_course)$/.exec(key);
    const id = m?.[1] ?? /^courses\.([^.]+)\./.exec(key)?.[1];
    if (!id) continue;
    const ref = refs.get(id) ?? { id, names: [id] };
    if (m) ref.names.push(String(f.value));
    refs.set(id, ref);
  }
  for (const c of listCoursesOf(userId)) {
    if (profileCoursesFor(profile, c).size) continue;
    const id = slugify(c.examCode || c.name || c.id).slice(0, 40).replace(/-+$/, "");
    if (!COURSE_ID.test(id) || refs.has(id)) continue;
    refs.set(id, { id, names: [c.examCode, c.name].filter((x): x is string => !!x), cortex: c.examCode || c.id });
  }

  const latest = new Map<string, (typeof considered)[number]>();
  const unmatched: CalendarImport["unmatched"] = [];
  for (const e of considered) {
    const id = matchCourse(e, [...refs.values()]);
    if (!id) {
      unmatched.push({ summary: e.summary, date: e.date, time: e.time, reason: "no_course" });
      continue;
    }
    const before = latest.get(id);
    if (before) unmatched.push({ summary: before.summary, date: before.date, time: before.time, reason: "earlier_event_same_course" });
    latest.set(id, e);
  }

  const patch: ProfilePatch = [];
  const matched: CalendarImport["matched"] = [];
  for (const [id, e] of latest) {
    const set = (k: string, value: string | number) => patch.push({ key: `courses.${id}.${k}`, value, provenance: "deduced" });
    set("exam.date", e.date);
    if (e.time) set("exam.time", e.tz && e.tz !== "UTC" ? `${e.time} (${e.tz})` : e.tz === "UTC" ? `${e.time} UTC` : e.time);
    if (e.location) set("exam.room", e.location.slice(0, 600));
    if (e.durationMin) set("exam.duration_min", Math.round(e.durationMin));
    const ref = refs.get(id)!;
    if (ref.cortex) {
      set("cortex_course", ref.cortex);
      if (ref.names[1]) set("name", ref.names[1].slice(0, 600));
    }
    matched.push({ course: id, date: e.date, time: e.time, room: e.location || null, duration_min: e.durationMin, summary: e.summary });
  }
  const changed: string[] = [];
  const kept: string[] = [];
  for (let i = 0; i < patch.length; i += 40) {
    const r = await patchProfile(userId, patch.slice(i, i + 40));
    changed.push(...r.changed);
    kept.push(...r.kept);
  }
  return { events_read: events.length, matched, unmatched: unmatched.slice(0, 60), changed, kept };
}
