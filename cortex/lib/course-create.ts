import { listCourses } from "@/lib/courses";
import type { CoursePatch, CourseRow } from "@/db/courses-store";
import { nowStr } from "@/db/q";
import { isCalendarDate } from "@/lib/exam-date";
import { InvalidFormatError, LANGUAGES, parseDeclaredFormat, type DeclaredFormat } from "@/lib/exam-format";
import { UserFacingError, type UserError } from "@/lib/i18n/user-error";

/**
 * CRÉATION D'UN COURS depuis l'interface — validation des champs et fabrication
 * du slug. Isolé de la route pour être testable sans HTTP.
 */

export type CourseInput = {
  name?: unknown;
  code?: unknown;
  university?: unknown;
  teachers?: unknown;
  language?: unknown;
  examDate?: unknown;
  durationMin?: unknown;
  /** Format d'examen déclaré (facultatif) : seule source de format d'un cours sans annale. */
  examFormat?: unknown;
};

export class InvalidCourseError extends UserFacingError {
  constructor(error: UserError) { super(error, 400); this.name = "InvalidCourseError"; }
}

const LANGS = new Set<string>(LANGUAGES);

/** Format déclaré validé, sérialisé pour la colonne `exam_format` (null = rien de déclaré). */
export function declaredFormatColumn(input: unknown): string | null {
  let f: DeclaredFormat | null;
  try {
    f = parseDeclaredFormat(input);
  } catch (e) {
    if (e instanceof InvalidFormatError) throw new InvalidCourseError(e);
    throw e;
  }
  return f ? JSON.stringify(f) : null;
}

/** Identifiants réservés : ils serviraient de segment d'URL ou de dossier. */
const RESERVED = new Set(["new", "nouveau", "api", "admin", "cours", "u", "data", "refs", "exams", "uploads"]);

/** Champ d'un cours, nommé dans la langue du lecteur par le dictionnaire (errors.course_field_*). */
export type CourseField = "name" | "code" | "university" | "language" | "examDate";

function str(v: unknown, field: CourseField, { max, required = false }: { max: number; required?: boolean }): string {
  if (v === undefined || v === null) {
    if (required) throw new InvalidCourseError({ code: "course_field_required", params: { field } });
    return "";
  }
  if (typeof v !== "string") throw new InvalidCourseError({ code: "course_field_must_be_text", params: { field } });
  const s = v.trim().replace(/\s+/g, " ");
  noTexCommand(s, field);
  if (required && s.length < 2) throw new InvalidCourseError({ code: "course_field_too_short", params: { field } });
  if (s.length > max) throw new InvalidCourseError({ code: "course_field_too_long", params: { field, max } });
  return s;
}

/**
 * Ces champs vont dans l'en-tête des PDF d'examen. Ils y sont échappés au rendu (lib/qcm-latex,
 * lib/exam-latex) ; refuser l'antislash, seul caractère qui ouvre une commande LaTeX, est la
 * seconde barrière (audit du 14/11/2026, 🔴 1). Rien n'est échappé ici : la valeur stockée
 * est aussi celle que l'app affiche.
 */
export function noTexCommand(s: string, field: CourseField | "teacher"): void {
  if (s.includes("\\")) throw new InvalidCourseError({ code: "course_tex_command_forbidden", params: { field } });
}

/** Liste d'enseignant·es : tableau JSON ou saisie libre séparée par des virgules. */
export function parseTeachers(v: unknown): string[] {
  const raw = Array.isArray(v) ? v.map((x) => String(x)) : typeof v === "string" ? v.split(",") : [];
  const out = raw.map((s) => s.trim().replace(/\s+/g, " ")).filter(Boolean).slice(0, 12);
  for (const t of out) {
    if (t.length > 60) throw new InvalidCourseError({ code: "course_teacher_name_too_long" });
    noTexCommand(t, "teacher");
  }
  return out;
}

const SLUG_MAX = 40;

/** Le slug entier, sans limite de longueur. */
const fullSlug = (raw: string): string => raw
  .normalize("NFD")
  .replace(/[\u0300-\u036f]/g, "") // accents
  .toLowerCase()
  .replace(/[^a-z0-9]+/g, "-")
  .replace(/^-+|-+$/g, "");

/**
 * Slug ASCII, sans accent ni ponctuation — il devient un segment de chemin et de schéma SQL. Coupé net à 40
 * caractères : NE PAS changer cette coupe, des chemins rangés en dépendent (préparations de série payées,
 * figures, kit de révision).
 */
export function slugify(raw: string): string {
  return fullSlug(raw).slice(0, SLUG_MAX).replace(/-+$/g, "");
}

/**
 * Id d'un nouveau cours : comme slugify, mais coupé à la fin d'un mot (retour d'un agent du 16/12 :
 * « …-pour-la-phy ») ; un seul mot plus long que la limite est coupé faute de mieux.
 */
export function courseIdSlug(raw: string): string {
  const s = fullSlug(raw);
  if (s.length <= SLUG_MAX) return s;
  const end = s.slice(0, SLUG_MAX + 1).lastIndexOf("-");
  return (end > 0 ? s.slice(0, end) : s.slice(0, SLUG_MAX)).replace(/-+$/g, "");
}

/**
 * Slug LIBRE. L'unicité est GLOBALE, pas seulement par utilisateur : l'id d'un
 * cours nomme aussi son dossier sur disque et son schéma Postgres. Deux comptes
 * qui choisissent le même intitulé obtiennent donc deux identifiants distincts.
 */
export function uniqueSlug(base: string, taken: Set<string>): string {
  const root = base || "cours";
  if (!taken.has(root) && !RESERVED.has(root)) return root;
  for (let n = 2; n <= 50; n++) {
    const candidate = `${root}-${n}`;
    if (!taken.has(candidate)) return candidate;
  }
  // Repli : suffixe aléatoire court (collision massive = intitulé très répandu).
  let s = "";
  do {
    s = `${root}-${Math.random().toString(36).slice(2, 8)}`;
  } while (taken.has(s));
  return s;
}

/** Abréviation pour le sélecteur quand aucun code d'examen n'est donné. */
function shortLabel(name: string, code: string): string {
  if (code) return code;
  const words = name.split(/\s+/).filter(Boolean);
  if (words.length === 1) return words[0].slice(0, 10);
  return words.map((w) => w[0].toUpperCase()).join("").slice(0, 5);
}

/**
 * Valide l'entrée et fabrique la ligne à insérer. Les chemins restent NULL :
 * un cours créé ici est rangé sous son propriétaire (cf. lib/courses coursePaths),
 * jamais dans un dossier partagé.
 */
export function buildCourseRow(input: CourseInput, ownerUserId: string): CourseRow {
  const name = str(input.name, "name", { max: 80, required: true });
  const code = str(input.code, "code", { max: 24 });
  const university = str(input.university, "university", { max: 80 });
  const teachers = parseTeachers(input.teachers);
  // Langue absente ou « auto » : chaîne vide, la langue se détecte sur les annales puis les
  // supports (lib/exam-format). Avant le 16/11/2026, un cours sans langue était en français.
  const rawLanguage = str(input.language, "language", { max: 5 }).toLowerCase();
  const language = rawLanguage === "auto" ? "" : rawLanguage;
  if (language && !LANGS.has(language)) {
    throw new InvalidCourseError({ code: "course_language_unknown", params: { language, supported: LANGUAGES.join(", ") } });
  }

  const examDate = str(input.examDate, "examDate", { max: 10 });
  if (examDate && !isCalendarDate(examDate)) {
    throw new InvalidCourseError({ code: "course_exam_date_invalid" });
  }
  // Non saisie → null : la durée de l'épreuve vient alors du format (annale, déclaration), jamais
  // d'un 180 par défaut imprimé sur la garde (audit 3, P1-3).
  const durationMin = input.durationMin === undefined || input.durationMin === null || input.durationMin === ""
    ? null
    : Number(input.durationMin);
  if (durationMin !== null && (!Number.isFinite(durationMin) || durationMin < 15 || durationMin > 600)) {
    throw new InvalidCourseError({ code: "course_duration_invalid" });
  }

  const taken = new Set(listCourses().map((c) => c.id));
  // Le slug vient du NOM (« Analyse 3 » → « analyse-3 ») ; un nom trop long pour tenir en entier prend le
  // code quand il y en a un (« phys-441 » plutôt que six mots tronqués) ; sans nom utilisable, le code.
  const base = fullSlug(name).length > SLUG_MAX && courseIdSlug(code) ? courseIdSlug(code) : courseIdSlug(name) || courseIdSlug(code);
  const id = uniqueSlug(base, taken);

  return {
    id,
    owner_user_id: ownerUserId,
    name,
    short: shortLabel(name, code),
    code: code || null,
    exam_name: name,
    exam_kind: "Examen final",
    university: university || null,
    university_lines: JSON.stringify(university ? [university] : []),
    faculty: null,
    teachers: JSON.stringify(teachers),
    language,
    // Aucun profil curaté : le moteur dérive le format de l'ADN des annales
    // importées (lib/profiles/generic) — c'est le chemin par défaut du produit.
    profile_id: null,
    duration_min: durationMin === null ? null : Math.round(durationMin),
    exam_date: examDate || null,
    db_file: null,
    refs_rel: null,
    exams_rel: null,
    uploads_rel: null,
    content_rel: null,
    created_at: nowStr(),
    exam_format: declaredFormatColumn(input.examFormat),
  };
}

/**
 * MODIFICATION d'un cours (page du cours, outil update_course) : les champs donnés, validés comme à la création ;
 * un champ absent ne bouge pas, une date ou un format vide (null, "") l'efface. Jette InvalidCourseError.
 */
export function coursePatchOf(body: Record<string, unknown>): CoursePatch {
  const patch: CoursePatch = {};
  const text = (v: unknown, max: number, field: CourseField): string => {
    if (typeof v !== "string") throw new InvalidCourseError({ code: "course_field_must_be_text", params: { field } });
    const s = v.trim().replace(/\s+/g, " ");
    noTexCommand(s, field);
    if (s.length > max) throw new InvalidCourseError({ code: "course_field_too_long", params: { field, max } });
    return s;
  };
  if (body.name !== undefined) {
    const name = text(body.name, 80, "name");
    if (name.length < 2) throw new InvalidCourseError({ code: "course_name_too_short" });
    patch.name = name;
    patch.exam_name = name;
  }
  if (body.code !== undefined) {
    const code = text(body.code, 24, "code");
    patch.code = code || null;
    patch.short = code || undefined;
  }
  if (body.university !== undefined) {
    const uni = text(body.university, 80, "university");
    patch.university = uni || null;
    patch.university_lines = JSON.stringify(uni ? [uni] : []);
  }
  if (body.teachers !== undefined) patch.teachers = JSON.stringify(parseTeachers(body.teachers));
  if (body.examDate !== undefined) {
    const d = body.examDate === null ? "" : text(body.examDate, 10, "examDate");
    if (d && !isCalendarDate(d)) throw new InvalidCourseError({ code: "course_exam_date_expected" });
    patch.exam_date = d || null;
    // Dite par l'étudiant (page du cours, update_course) : plus la provenance d'une date venue de la fiche.
    patch.exam_date_meta = null;
  }
  // Format d'examen déclaré : objet {kind, questionCount, openCount (mixte), durationMin, language}, ou null pour l'effacer.
  if (body.examFormat !== undefined) {
    patch.exam_format = declaredFormatColumn(body.examFormat);
    // Le format structuré dit (app, update_course) remplace la description libre venue de la fiche.
    patch.exam_format_note = null;
  }
  if (body.durationMin !== undefined) {
    const n = Number(body.durationMin);
    if (!Number.isFinite(n) || n < 15 || n > 600) throw new InvalidCourseError({ code: "course_duration_expected" });
    patch.duration_min = Math.round(n);
  }
  // Archiver (true) ou désarchiver (false) : la page des cours et update_course, même écriture (16/12).
  if (body.archived !== undefined) {
    if (typeof body.archived !== "boolean") throw new InvalidCourseError({ code: "course_archived_expected" });
    patch.archived_at = body.archived ? nowStr() : null;
  }
  return patch;
}
