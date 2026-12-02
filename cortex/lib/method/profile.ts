import { authGet, authRun } from "@/db/auth-store";
import { nowStr } from "@/db/q";
import { slugify } from "@/lib/course-create";

/**
 * FICHE ÉTUDIANT (B0, méthode) — ce que l'assistant sait de l'étudiant, par compte (table globale
 * `student_profiles`, une ligne JSON). Remplie pendant l'onboarding en posant des questions une ou
 * deux à la fois, ou par déduction (emploi du temps lu sur la plateforme) à faire confirmer.
 *
 * Une fiche = des champs plats « section.clé » (« courses.<cours>.exam.date »), chacun avec sa
 * PROVENANCE (declared : dit par l'étudiant ; deduced : déduit par l'agent, jamais sûr ; confirmed :
 * déduit puis confirmé) et sa date. Les clés possibles sont fixées ici (PROFILE_KEYS) : génériques,
 * aucune université ni plateforme nommée.
 */

export const PROVENANCES = ["declared", "deduced", "confirmed"] as const;
export type Provenance = (typeof PROVENANCES)[number];
export type FieldValue = string | number | boolean;
export type ProfileField = { value: FieldValue; provenance: Provenance; at: string };
export type Profile = { fields: Record<string, ProfileField>; updated_at: string | null };

/** Clés permises par section. `courses.<cours>.` est suivi d'une clé de COURSE_KEYS. */
export const PROFILE_KEYS = {
  student: ["first_name", "language", "university", "program", "year", "semester", "semester_start", "semester_end", "holidays", "exam_session_start", "exam_session_end", "timezone"],
  work: ["rhythm", "weekly_availability", "hint_level", "figures", "session_length_min", "notes"],
  tech: ["assistants", "local_folder", "night_task", "onboarding_steps_done", "onboarding_started_at", "calendar_file"],
} as const;
export const COURSE_KEYS = [
  "name", "code", "cortex_course", "teacher", "credits", "status", "lectures_schedule", "exercises_schedule", "series_release", "series_correction", "grade_goal",
  "sources.platform_type", "sources.platform_url", "sources.archive", "sources.forum", "sources.official_page", "sources.calendar", "sources.collected",
  "exam.date", "exam.time", "exam.room", "exam.duration_min", "exam.format", "exam.grading", "exam.penalty", "exam.allowed_documents",
  "exam.calculator", "exam.weight", "exam.rules",
] as const;
export const COURSE_STATUSES = ["enrolled", "audit", "dropped"];

const MAX_VALUE_CHARS = 600;
const MAX_FIELDS = 600;
const COURSE_SLUG = /^[a-z0-9][a-z0-9-]{0,39}$/;

/** Identifiant de cours valable dans `courses.<id>.` (minuscules, chiffres, tirets, 40 caractères). */
export const isProfileCourseId = (id: string): boolean => COURSE_SLUG.test(id);

export class ProfileError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = "ProfileError";
  }
}

/** Clé valide (sinon un message qui dit quoi faire), normalisée en minuscules. */
export function checkKey(raw: string): { key: string } | { error: string } {
  const key = raw.trim();
  const [section, ...rest] = key.split(".");
  if (section === "courses") {
    const [slug, ...field] = rest;
    if (!slug || !COURSE_SLUG.test(slug)) return { error: `"${key}": after courses. put a short lowercase id of the course (letters, digits, dashes), e.g. courses.course-1.exam.date.` };
    if (!(COURSE_KEYS as readonly string[]).includes(field.join("."))) return { error: `"${key}": unknown course field; use one of ${COURSE_KEYS.join(", ")}.` };
    return { key };
  }
  const keys = (PROFILE_KEYS as Record<string, readonly string[]>)[section];
  if (!keys || rest.length !== 1 || !keys.includes(rest[0])) {
    return { error: `"${key}": unknown field; use student.*, work.*, tech.* (${Object.entries(PROFILE_KEYS).map(([s, k]) => k.map((x) => `${s}.${x}`).join(", ")).join("; ")}) or courses.<course>.<field>.` };
  }
  return { key };
}

export async function getProfile(userId: string): Promise<Profile> {
  const r = await authGet<{ data: string; updated_at: string }>(`SELECT data, updated_at FROM student_profiles WHERE user_id = ?`, userId);
  if (!r) return { fields: {}, updated_at: null };
  try {
    return { fields: JSON.parse(r.data) as Record<string, ProfileField>, updated_at: r.updated_at };
  } catch {
    return { fields: {}, updated_at: r.updated_at };
  }
}

export type ProfilePatch = Array<{ key: string; value: FieldValue | null; provenance: Provenance }>;

/**
 * Applique des changements : `value: null` efface le champ. Tout ou rien : une clé ou une valeur
 * invalide refuse le patch entier (l'assistant corrige et renvoie). Un champ « confirmed » ne
 * redevient pas « deduced » par une simple déduction : il faut que l'étudiant le redise.
 */
export async function patchProfile(userId: string, patch: ProfilePatch): Promise<{ profile: Profile; changed: string[]; kept: string[] }> {
  const errors: string[] = [];
  const clean: ProfilePatch = [];
  for (const p of patch) {
    const k = checkKey(p.key);
    if ("error" in k) { errors.push(k.error); continue; }
    if (!(PROVENANCES as readonly string[]).includes(p.provenance)) { errors.push(`"${p.key}": provenance must be declared, deduced or confirmed.`); continue; }
    if (typeof p.value === "string" && p.value.length > MAX_VALUE_CHARS) { errors.push(`"${p.key}": ${MAX_VALUE_CHARS} characters at most.`); continue; }
    if (k.key.endsWith(".status") && p.value !== null && !COURSE_STATUSES.includes(String(p.value))) { errors.push(`"${p.key}": status is enrolled, audit or dropped.`); continue; }
    clean.push({ ...p, key: k.key });
  }
  if (errors.length) throw new ProfileError("invalid_input", errors.slice(0, 5).join(" "));
  const now = nowStr();
  const current = await getProfile(userId);
  const fields = { ...current.fields };
  const changed: string[] = [];
  const kept: string[] = [];
  for (const p of clean) {
    const cur = fields[p.key];
    if (p.value === null) {
      if (cur) { delete fields[p.key]; changed.push(p.key); }
      continue;
    }
    // Même valeur : rien de neuf (rejouable), et une déduction ne rétrograde pas une valeur dite ou confirmée.
    if (cur && cur.value === p.value && (cur.provenance === p.provenance || p.provenance === "deduced")) continue;
    if (cur && cur.provenance !== "deduced" && p.provenance === "deduced") { kept.push(p.key); continue; }
    fields[p.key] = { value: p.value, provenance: p.provenance, at: now };
    changed.push(p.key);
  }
  if (Object.keys(fields).length > MAX_FIELDS) throw new ProfileError("invalid_input", `A profile keeps ${MAX_FIELDS} fields at most.`);
  await authRun(
    `INSERT INTO student_profiles (user_id, data, updated_at) VALUES (?,?,?) ON CONFLICT (user_id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`,
    userId, JSON.stringify(fields), now,
  );
  return { profile: { fields, updated_at: now }, changed, kept };
}

/** Résumé court pour start_session : une ligne par champ, les déductions signalées « to confirm ». */
/**
 * Identifiants `courses.<id>` de la fiche qui désignent ce cours Cortex. L'assistant choisit
 * l'identifiant pendant l'onboarding, souvent avant que le cours existe chez Cortex : il le
 * relie ensuite par le champ `cortex_course`. Un même nom (code ou id passés par slugify) relie aussi.
 */
export function profileCoursesFor(p: Profile, course: { id: string; examCode?: string | null }): Set<string> {
  const names = new Set([course.id, course.examCode ?? ""].map(slugify).filter(Boolean));
  const ids = new Set<string>();
  for (const [k, f] of Object.entries(p.fields)) {
    const m = /^courses\.([^.]+)\.(.+)$/.exec(k);
    if (m && (names.has(m[1]) || (m[2] === "cortex_course" && names.has(slugify(String(f.value)))))) ids.add(m[1]);
  }
  return ids;
}

/** Les cours de la fiche : identifiant, nom, code et cours Cortex relié quand la fiche les donne. */
export function profileCourses(p: Profile): Array<{ id: string; name: string | null; code: string | null; cortexCourse: string | null }> {
  const byId = new Map<string, { id: string; name: string | null; code: string | null; cortexCourse: string | null }>();
  for (const [k, f] of Object.entries(p.fields)) {
    const m = /^courses\.([^.]+)\.(.+)$/.exec(k);
    if (!m) continue;
    const c = byId.get(m[1]) ?? { id: m[1], name: null, code: null, cortexCourse: null };
    if (m[2] === "name") c.name = String(f.value);
    if (m[2] === "code") c.code = String(f.value);
    if (m[2] === "cortex_course") c.cortexCourse = String(f.value);
    byId.set(m[1], c);
  }
  return [...byId.values()];
}

/** Champs `courses.<id>.*` de la fiche (clé sans le préfixe) pour les cours de la fiche liés à ce cours Cortex. */
export function courseFieldsFor(p: Profile, course: { id: string; examCode?: string | null }): Record<string, FieldValue> {
  return fieldsOfProfileCourses(p, profileCoursesFor(p, course));
}

/** Champs `courses.<id>.*` de la fiche (clé sans le préfixe) pour ces cours de la fiche. */
export function fieldsOfProfileCourses(p: Profile, ids: ReadonlySet<string>): Record<string, FieldValue> {
  const out: Record<string, FieldValue> = {};
  for (const [k, f] of Object.entries(p.fields)) {
    const m = /^courses\.([^.]+)\.(.+)$/.exec(k);
    if (m && ids.has(m[1])) out[m[2]] = f.value;
  }
  return out;
}

/** Champs `exam.*` de la fiche (clé sans `exam.`) pour ce cours Cortex. */
export function examFieldsFor(p: Profile, course: { id: string; examCode?: string | null }): Record<string, FieldValue> {
  return Object.fromEntries(Object.entries(courseFieldsFor(p, course)).filter(([k]) => k.startsWith("exam.")).map(([k, v]) => [k.slice(5), v]));
}

/** Fiche résumée, un champ par ligne ; avec `courses`, seuls ces cours-là parmi les champs `courses.*`. */
export function profileSummary(p: Profile, courses?: Set<string>): string {
  const keys = Object.keys(p.fields).sort().filter((k) => !courses || !k.startsWith("courses.") || courses.has(k.split(".")[1]));
  if (!keys.length) return "Empty profile: run the onboarding (start_session role onboarding) to fill it, a question or two at a time.";
  return keys.map((k) => {
    const f = p.fields[k];
    return `${k}: ${String(f.value)}${f.provenance === "deduced" ? " (deduced, to confirm)" : ""}`;
  }).join("\n");
}
