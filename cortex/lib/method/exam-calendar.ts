import { slugify } from "@/lib/course-create";
import { listCoursesOf } from "@/lib/courses";
import { looksLikeExam, matchCourse, parseIcs, type CalEvent } from "./ics";
import { getProfile, isProfileCourseId, patchProfile, profileCourses, profileCoursesFor, type ProfilePatch } from "./profile";

/**
 * DATES D'EXAMEN DEPUIS UN CALENDRIER (B14, méthode) — un fichier .ics (export du calendrier
 * d'examens de l'établissement) devient des champs `courses.<id>.exam.*` de la fiche, en
 * provenance `deduced` : l'assistant les fait confirmer par l'étudiant. Une date dite ou
 * confirmée n'est jamais remplacée (règle de patchProfile, rendue dans `kept`).
 * Cours candidats : ceux de la fiche (identifiant, nom, code, cours Cortex relié) et les cours
 * Cortex du compte qui n'y sont pas encore : ils y entrent, reliés par `cortex_course` (D10).
 */

export type CalendarImport = {
  events_read: number;
  matched: Array<{ course: string; date: string; time: string | null; room: string | null; duration_min: number | null; summary: string }>;
  unmatched: Array<{ summary: string; date: string; time: string | null; reason: "no_course" | "earlier_event_same_course" }>;
  changed: string[];
  kept: string[];
};

/** Un cours candidat : `link` = le cours Cortex à relier dans la fiche (absent : il y est déjà). */
type Candidate = { id: string; names: string[]; link?: { cortexCourse: string; name: string | null } };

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

/** Heure telle que la fiche la garde : heure murale du calendrier, avec son fuseau quand il est connu. */
function wallTime(e: CalEvent): string | null {
  if (!e.time) return null;
  if (e.tz === "UTC") return `${e.time} UTC`;
  return e.tz ? `${e.time} (${e.tz})` : e.time;
}

export async function importExamCalendar(userId: string, ics: string, opts: { timezone?: string; allEvents?: boolean } = {}): Promise<CalendarImport> {
  const profile = await getProfile(userId);
  const timezone = validZone(opts.timezone) ?? validZone(profile.fields["student.timezone"]?.value);
  const events = parseIcs(ics, { timezone });
  const considered = (opts.allEvents ? events : events.filter(looksLikeExam)).slice(0, MAX_EVENTS);

  const candidates = new Map<string, Candidate>();
  for (const c of profileCourses(profile)) {
    candidates.set(c.id, { id: c.id, names: [c.id, c.name, c.code, c.cortexCourse].filter((x): x is string => !!x) });
  }
  for (const c of listCoursesOf(userId)) {
    if (profileCoursesFor(profile, c).size) continue;
    const id = slugify(c.examCode || c.name || c.id).slice(0, 40).replace(/-+$/, "");
    if (!isProfileCourseId(id) || candidates.has(id)) continue;
    candidates.set(id, { id, names: [c.examCode, c.name].filter((x): x is string => !!x), link: { cortexCourse: c.examCode || c.id, name: c.name || null } });
  }

  const latest = new Map<string, CalEvent>();
  const unmatched: CalendarImport["unmatched"] = [];
  for (const e of considered) {
    const id = matchCourse(e, [...candidates.values()]);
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
    const deduced = (k: string, value: string | number) => patch.push({ key: `courses.${id}.${k}`, value, provenance: "deduced" });
    deduced("exam.date", e.date);
    const time = wallTime(e);
    if (time) deduced("exam.time", time);
    if (e.location) deduced("exam.room", e.location.slice(0, 600));
    if (e.durationMin) deduced("exam.duration_min", Math.round(e.durationMin));
    const link = candidates.get(id)?.link;
    if (link) {
      deduced("cortex_course", link.cortexCourse);
      if (link.name) deduced("name", link.name.slice(0, 600));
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
