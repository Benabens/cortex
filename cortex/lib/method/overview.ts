import { runWithCourse } from "@/db/client";
import { runWithUser } from "@/db/context";
import { listCoursesOf, type CourseConfig } from "@/lib/courses";
import { attemptsSummary, listSheets } from "./exercises";
import { listNotes } from "./notes";
import { courseFieldsFor, getProfile, profileCourses, profileCoursesFor, type FieldValue, type Profile } from "./profile";

/**
 * LE POINT DU SEMESTRE (B18) — toutes les matières du compte, sans modèle : date d'examen et jours
 * restants (fiche), retard réel (dernier exercice travaillé, semaines de cours non couvertes par les
 * notes), heures encore nécessaires, risque, points d'examen par heure, et un « aujourd'hui » de 3 lignes.
 *
 * Les estimations sont des règles simples et dites (le résultat les nomme) :
 * - heures nécessaires = feuilles pas encore travaillées × HOURS_PER_SHEET ;
 * - risque = heures nécessaires face aux heures disponibles d'ici l'examen (`work.weekly_availability`
 *   × semaines restantes, partagées entre les matières encore à passer) : > 100 % élevé, > 70 % moyen ;
 * - points par heure = poids du cours (crédits, sinon 1) × part des feuilles pas encore travaillées ÷
 *   heures nécessaires : un score pour classer où une heure rapporte le plus, pas une note prédite.
 * Le rythme déclaré (`work.rhythm`) est rendu tel quel pour que l'assistant le respecte.
 */

export const HOURS_PER_SHEET = 3;
const DAY_MS = 86_400_000;

export type Risk = "high" | "medium" | "low" | "unknown";
export type CourseOverview = {
  course: { cortex_id: string | null; profile_id: string | null; name: string; code: string | null };
  exam: { date: string | null; days_left: number | null };
  sheets: { total: number; worked: number; missed_exercises: number; next_sheet: { id: number; title: string } | null } | null;
  last_exercise: { sheet_id: number; exercise: number; on: string; days_ago: number } | null;
  weeks: { current: number | null; covered: number | null; behind: number | null };
  hours_needed: number | null;
  risk: Risk;
  points_per_hour: number | null;
  credits: number | null;
  grade_goal: string | null;
};
export type SemesterOverview = {
  day: string; semester_week: number | null; rhythm: string | null; weekly_hours: number | null;
  rules: { hours_per_sheet: number };
  courses: CourseOverview[];
  today: string[];
};

const dayNum = (s: string) => Math.floor(Date.parse(`${s.slice(0, 10)}T00:00:00Z`) / DAY_MS);
const isDay = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v) && !Number.isNaN(Date.parse(v.slice(0, 10)));
const num = (v: FieldValue | undefined): number | null => {
  const m = v === undefined ? null : /(\d+(?:[.,]\d+)?)/.exec(String(v));
  return m ? Number(m[1].replace(",", ".")) : null;
};
const str = (v: FieldValue | undefined) => (v === undefined || v === "" ? null : String(v));

/** Ce que le cours Cortex sait de son travail : feuilles, tentatives, semaine la plus avancée des notes de cours. */
async function cortexSide(): Promise<{ sheets: Array<{ id: number; title: string }>; worked: Set<number>; missed: number; last: { sheet_id: number; n: number; at: string } | null; covered: number | null }> {
  const [sheets, att, notes] = await Promise.all([listSheets(), attemptsSummary(), listNotes()]);
  const weeks = notes.filter((n) => n.type === "cours" && n.semaine != null).map((n) => n.semaine!);
  return { sheets, worked: att.workedSheets, missed: att.missed, last: att.last, covered: weeks.length ? Math.max(...weeks) : null };
}

function fieldsOfProfileCourse(p: Profile, id: string): Record<string, FieldValue> {
  const out: Record<string, FieldValue> = {};
  for (const [k, f] of Object.entries(p.fields)) {
    const m = /^courses\.([^.]+)\.(.+)$/.exec(k);
    if (m && m[1] === id) out[m[2]] = f.value;
  }
  return out;
}

export async function semesterOverview(userId: string, day = new Date().toISOString().slice(0, 10)): Promise<SemesterOverview> {
  const profile = await getProfile(userId);
  const g = (k: string) => profile.fields[k]?.value;
  const today = dayNum(day);
  const start = g("student.semester_start");
  const semesterWeek = isDay(start) && today >= dayNum(start) ? Math.floor((today - dayNum(start)) / 7) + 1 : null;
  const weeklyHours = num(g("work.weekly_availability"));

  type Row = Omit<CourseOverview, "risk" | "points_per_hour"> & { status: string | null };
  const rows: Row[] = [];
  const linked = new Set<string>();
  const base = (fields: Record<string, FieldValue>) => {
    const date = isDay(fields["exam.date"]) ? String(fields["exam.date"]).slice(0, 10) : null;
    return {
      exam: { date, days_left: date ? dayNum(date) - today : null },
      credits: num(fields.credits), grade_goal: str(fields.grade_goal), status: str(fields.status),
    };
  };
  for (const c of listCoursesOf(userId) as CourseConfig[]) {
    const ids = profileCoursesFor(profile, c);
    ids.forEach((id) => linked.add(id));
    const fields = courseFieldsFor(profile, c);
    const side = await runWithUser(userId, () => runWithCourse(c.id, cortexSide)).catch(() => null);
    const next = side?.sheets.find((s) => !side.worked.has(s.id)) ?? null;
    const lastOn = side?.last ? side.last.at.slice(0, 10) : null;
    rows.push({
      course: { cortex_id: c.id, profile_id: [...ids][0] ?? null, name: str(fields.name) ?? c.name ?? c.id, code: str(fields.code) ?? c.examCode ?? null },
      ...base(fields),
      sheets: side ? { total: side.sheets.length, worked: side.sheets.filter((s) => side.worked.has(s.id)).length, missed_exercises: side.missed, next_sheet: next } : null,
      last_exercise: side?.last && lastOn ? { sheet_id: side.last.sheet_id, exercise: side.last.n, on: lastOn, days_ago: today - dayNum(lastOn) } : null,
      weeks: { current: semesterWeek, covered: side?.covered ?? null, behind: semesterWeek != null && side?.covered != null ? Math.max(0, semesterWeek - side.covered) : null },
      hours_needed: side ? side.sheets.filter((s) => !side.worked.has(s.id)).length * HOURS_PER_SHEET : null,
    });
  }
  // Matières de la fiche sans cours Cortex : dans le point, avec ce que la fiche en dit.
  for (const pc of profileCourses(profile)) {
    if (linked.has(pc.id)) continue;
    const fields = fieldsOfProfileCourse(profile, pc.id);
    rows.push({
      course: { cortex_id: null, profile_id: pc.id, name: pc.name ?? pc.code ?? pc.id, code: pc.code },
      ...base(fields), sheets: null, last_exercise: null,
      weeks: { current: semesterWeek, covered: null, behind: null }, hours_needed: null,
    });
  }
  const active = rows.filter((r) => r.status !== "dropped" && (r.exam.days_left == null || r.exam.days_left >= 0));

  // Heures disponibles d'ici chaque examen, partagées entre les matières encore à passer à cette date.
  const courses: CourseOverview[] = active.map((row) => {
    const r: Omit<Row, "status"> & { status?: string | null } = { ...row };
    delete r.status;
    let risk: Risk = "unknown";
    if (r.hours_needed != null && r.exam.days_left != null && weeklyHours != null) {
      const sharing = Math.max(1, active.filter((o) => o.exam.days_left == null || o.exam.days_left >= r.exam.days_left!).length);
      const available = (weeklyHours * r.exam.days_left) / 7 / sharing;
      const load = r.hours_needed / Math.max(available, 0.5);
      risk = load > 1 ? "high" : load > 0.7 ? "medium" : "low";
    }
    const gap = r.sheets && r.sheets.total ? (r.sheets.total - r.sheets.worked) / r.sheets.total : null;
    const pph = gap != null && r.hours_needed ? Math.round(((r.credits ?? 1) * gap * 100) / r.hours_needed) / 100 : null;
    return { ...r, risk, points_per_hour: pph };
  });
  const order: Record<Risk, number> = { high: 0, medium: 1, low: 2, unknown: 3 };
  courses.sort((a, b) => order[a.risk] - order[b.risk] || (b.points_per_hour ?? -1) - (a.points_per_hour ?? -1) || (a.exam.days_left ?? 9999) - (b.exam.days_left ?? 9999));

  return {
    day, semester_week: semesterWeek, rhythm: str(g("work.rhythm")), weekly_hours: weeklyHours,
    rules: { hours_per_sheet: HOURS_PER_SHEET },
    courses,
    today: courses.slice(0, 3).map(todayLine),
  };
}

/** Une ligne d'action concrète pour aujourd'hui, avec l'outil qui la fait. */
function todayLine(c: CourseOverview): string {
  const name = c.course.code ? `${c.course.code} ${c.course.name}` : c.course.name;
  const d = c.exam.days_left;
  if (d != null && d <= 3) return `${name}: exam in ${d} day(s) — a mock exam (generate_mock_exam) and the top 5 of the error log.`;
  if (!c.sheets) return `${name}: not on Cortex yet — create the course and collect its materials (onboarding role).`;
  if (!c.sheets.total) return `${name}: no exercise sheet on Cortex — collect this week's sheet and its solution (request_upload).`;
  if (c.sheets.next_sheet) return `${name}: next sheet #${c.sheets.next_sheet.id} — prepare it (prepare_series), then exercise 1 (get_exercise).`;
  if (c.sheets.missed_exercises) return `${name}: every sheet started — redo the ${c.sheets.missed_exercises} missed exercise(s) without the solution.`;
  return `${name}: sheets done — practise on past exams (generate_mock_exam).`;
}
