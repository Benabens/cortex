import { FAKE_COURSE_ID, LEGACY_COURSES, legacyCoursesFor, type LegacyCourse } from "../lib/courses-legacy";
import crypto from "node:crypto";
import { authAll, authRun, authSqlite, authGet, authTx, type AuthTx } from "./auth-store";
import { dbDriverName, nowStr } from "./q";
import { OWNER_USER } from "./context";
import { UserFacingError, userError } from "../lib/i18n/user-error";

/**
 * STORE DES COURS — table `courses` du store GLOBAL (pas par tenant).
 *
 * Un cours appartient à un UTILISATEUR, pas à un schéma de cours : il doit donc
 * vivre là où vivent les comptes (data/auth.db en sqlite, schéma `public` en
 * postgres), et non dans `t_<user>_<cours>` qui n'existe qu'une fois le cours
 * connu. Le couple (utilisateur, cours) continue de nommer le tenant : mettre
 * les cours en base NE DÉPLACE AUCUNE DONNÉE existante.
 *
 * Deux voies d'accès, volontairement :
 *  - ASYNC (les deux dialectes) — la voie normale, via db/auth-store ;
 *  - SYNC (sqlite uniquement) — better-sqlite3 est synchrone, ce qui permet à
 *    `getCourse()` de rester SYNCHRONE (il est appelé au cœur du moteur, dans
 *    des chemins que l'on ne peut pas rendre async sans toucher aux prompts).
 *    En postgres, le cache est chargé explicitement (cf. lib/courses.ts).
 */

export type CourseRow = {
  id: string;
  owner_user_id: string;
  name: string;
  short: string;
  code: string | null;
  exam_name: string | null;
  exam_kind: string | null;
  university: string | null;
  university_lines: string | null; // JSON
  faculty: string | null;
  teachers: string | null; // JSON
  language: string;
  profile_id: string | null;
  duration_min: number | null;
  exam_date: string | null;
  /** Chemins HISTORIQUES (cs-202, algo, ml…). NULL → dérivés du propriétaire. */
  db_file: string | null;
  refs_rel: string | null;
  exams_rel: string | null;
  uploads_rel: string | null;
  content_rel: string | null;
  created_at: string;
  /** Format d'examen déclaré (JSON, cf. lib/exam-format DeclaredFormat) ; NULL = rien de déclaré. */
  exam_format?: string | null;
  /** Archivé (update_course) : quand ; NULL = actif. Le cours reste joignable, seules les listes le masquent. */
  archived_at?: string | null;
  /** Provenance de exam_date quand elle vient de la fiche (JSON {provenance, at}) ; NULL = dite (app, outil). */
  exam_date_meta?: string | null;
  /** Description libre du format venue de la fiche (JSON {value, provenance, at}) ; le générateur suit exam_format. */
  exam_format_note?: string | null;
};

export class CourseCreationLimitError extends UserFacingError {
  constructor(error: ReturnType<typeof userError>) {
    super(error, 409);
    this.name = "CourseCreationLimitError";
  }
}

const COLUMNS = [
  "id", "owner_user_id", "name", "short", "code", "exam_name", "exam_kind",
  "university", "university_lines", "faculty", "teachers", "language",
  "profile_id", "duration_min", "exam_date", "db_file", "refs_rel",
  "exams_rel", "uploads_rel", "content_rel", "created_at", "exam_format", "archived_at",
  "exam_date_meta", "exam_format_note",
] as const;

const SELECT_ALL = `SELECT ${COLUMNS.join(", ")} FROM courses ORDER BY created_at, id`;

// ───────────────────────────── lecture ─────────────────────────────

/** Tous les cours (tous propriétaires confondus) — la couche d'accès filtre. */
export async function readCourses(): Promise<CourseRow[]> {
  return authAll<CourseRow>(SELECT_ALL);
}

/** Lecture SYNCHRONE (sqlite seulement) — renvoie null si le dialecte ne s'y prête pas. */
export function readCoursesSync(): CourseRow[] | null {
  const db = authSqlite();
  if (!db) return null;
  return db.prepare(SELECT_ALL).all() as CourseRow[];
}

// ───────────────────────── version du catalogue ─────────────────────────

/**
 * Le cache de lib/courses vit dans CHAQUE processus (serveur web, worker, script).
 * Un cours écrit ailleurs (scripts/review-account.ts dans le conteneur, un autre
 * worker) doit y apparaître sans redémarrage : chaque écriture de ce module pose
 * une nouvelle version, et lib/courses recharge quand l'empreinte change.
 */
const VERSION_KEY = "courses_version";

/** Nouvelle version du catalogue (dans la transaction de l'écriture quand il y en a une). */
export async function touchCourses(tx?: Pick<AuthTx, "run">): Promise<void> {
  const sql = `INSERT INTO app_meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value`;
  const value = `${Date.now()}-${crypto.randomUUID()}`;
  if (tx) await tx.run(sql, VERSION_KEY, value);
  else await authRun(sql, VERSION_KEY, value);
}

/**
 * Empreinte du catalogue : version + nombre de cours + dernière création. Le
 * nombre et la date rattrapent une écriture SQL directe qui oublierait la version
 * (ajout ou suppression) ; la version porte les modifications.
 */
export async function coursesFingerprint(): Promise<string> {
  const r = await authGet<{ v: string | null; n: number | string; m: string | null }>(
    `SELECT (SELECT value FROM app_meta WHERE key = ?) v, count(*) n, max(created_at) m FROM courses`, VERSION_KEY,
  );
  return `${r?.v ?? ""}|${Number(r?.n ?? 0)}|${r?.m ?? ""}`;
}

// ───────────────────────────── écriture ─────────────────────────────

function insertSql(): string {
  const cols = COLUMNS.join(", ");
  const marks = COLUMNS.map(() => "?").join(", ");
  return `INSERT INTO courses (${cols}) VALUES (${marks})`;
}

function insertParams(r: CourseRow): (string | number | null)[] {
  return COLUMNS.map((c) => r[c] ?? null);
}

const UNLIMITED = /^(off|unlimited)$/i;

function creationLimit(name: string, fallback: number): number | null {
  const raw = process.env[name]?.trim();
  if (raw && UNLIMITED.test(raw)) return null;
  const parsed = raw === undefined || raw === "" ? fallback : Number(raw);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : fallback;
}

async function isOwner(tx: AuthTx, userId: string): Promise<boolean> {
  const explicit = process.env.CORTEX_OWNER_USER_ID?.trim();
  if (explicit && explicit === userId) return true;
  const email = process.env.CORTEX_OWNER_EMAIL?.trim();
  if (!email) return false;
  const owner = await tx.get<{ id: string }>(`SELECT id FROM users WHERE lower(email) = lower(?)`, email);
  return owner?.id === userId;
}

/**
 * Point d'insertion unique des cours créés par un compte. Le verrou par compte,
 * les deux vérifications et les deux écritures partagent la même transaction :
 * deux requêtes simultanées ne peuvent donc jamais gagner la dernière place.
 */
export async function insertCourse(row: CourseRow): Promise<void> {
  await authTx(async (tx) => {
    if (dbDriverName() === "postgres") {
      await tx.run(`SELECT pg_advisory_xact_lock(hashtext(?))`, `course-creation:${row.owner_user_id}`);
    }

    if (!(await isOwner(tx, row.owner_user_id))) {
      const maxCourses = creationLimit("MAX_COURSES_PER_USER", 20);
      if (maxCourses !== null) {
        const current = await tx.get<{ n: number }>(
          `SELECT count(*) n FROM courses WHERE owner_user_id = ?`, row.owner_user_id,
        );
        if (Number(current?.n ?? 0) >= maxCourses) {
          throw new CourseCreationLimitError(userError("course_count_limit", { max: maxCourses }));
        }
      }

      const hourly = creationLimit("MAX_COURSES_CREATED_PER_HOUR", 10);
      if (hourly !== null) {
        const recent = await tx.get<{ n: number }>(
          `SELECT count(*) n FROM course_creation_events WHERE user_id = ? AND created_at >= ?`,
          row.owner_user_id, nowStr(-3_600_000),
        );
        if (Number(recent?.n ?? 0) >= hourly) {
          throw new CourseCreationLimitError(userError("course_hourly_creation_limit", { max: hourly }));
        }
      }
    }

    await tx.run(insertSql(), ...insertParams(row));
    await tx.run(
      `INSERT INTO course_creation_events (course_id, user_id, created_at) VALUES (?, ?, ?)`,
      row.id, row.owner_user_id, nowStr(),
    );
    await touchCourses(tx);
  });
}

/**
 * Insertion de MIGRATION : tolérante au conflit d'identifiant. Plusieurs process
 * peuvent amorcer la base en même temps (le build Next lance plusieurs workers,
 * et en production le serveur et le worker de jobs démarrent ensemble) : le
 * second ne doit pas échouer, il doit constater que la ligne est déjà là.
 */
async function insertCourseIfAbsent(row: CourseRow): Promise<void> {
  await authRun(`${insertSql()} ON CONFLICT (id) DO NOTHING`, ...insertParams(row));
}

/** Champs modifiables depuis l'interface (le slug et le propriétaire, eux, ne bougent pas). */
export type CoursePatch = Partial<
  Pick<CourseRow, "name" | "short" | "code" | "exam_name" | "university" | "university_lines" | "teachers" | "language" | "exam_date" | "duration_min" | "exam_format" | "archived_at" | "exam_date_meta" | "exam_format_note">
>;

export async function updateCourseRow(id: string, ownerUserId: string, patch: CoursePatch): Promise<number> {
  const entries = Object.entries(patch).filter(([, v]) => v !== undefined);
  if (!entries.length) return 0;
  const set = entries.map(([k]) => `${k} = ?`).join(", ");
  const params = entries.map(([, v]) => v as string | number | null);
  const rows = await authAll<{ id: string }>(
    `UPDATE courses SET ${set} WHERE id = ? AND owner_user_id = ? RETURNING id`,
    ...params, id, ownerUserId,
  );
  if (rows.length) await touchCourses();
  return rows.length;
}

/**
 * Textes libres de format écrits par la fiche (`exam_format_note`) sur les cours de ce compte qui n'ont pas de
 * format structuré : la colonne brute, pour une écriture gardée par writeNoteFormat.
 */
export async function pendingFormatNotes(ownerUserId: string): Promise<Array<{ id: string; note: string }>> {
  return authAll<{ id: string; note: string }>(
    `SELECT id, exam_format_note AS note FROM courses WHERE owner_user_id = ? AND exam_format IS NULL AND exam_format_note IS NOT NULL ORDER BY id`,
    ownerUserId,
  );
}

/**
 * Écrit sur le cours ce qu'a donné son texte libre de format (lib/method/format-note), SEULEMENT s'il n'a
 * toujours pas de format structuré et que ce texte n'a pas changé pendant l'appel au modèle : un format posé
 * entre-temps (app, update_course, set_exam_format, nouveau texte) l'emporte. Rend 1 si la ligne est écrite.
 */
export async function writeNoteFormat(id: string, ownerUserId: string, note: string, patch: Pick<CoursePatch, "exam_format" | "exam_format_note">): Promise<number> {
  const entries = Object.entries(patch).filter(([, v]) => v !== undefined);
  if (!entries.length) return 0;
  const rows = await authAll<{ id: string }>(
    `UPDATE courses SET ${entries.map(([k]) => `${k} = ?`).join(", ")}
     WHERE id = ? AND owner_user_id = ? AND exam_format IS NULL AND exam_format_note = ? RETURNING id`,
    ...entries.map(([, v]) => v as string | null), id, ownerUserId, note,
  );
  if (rows.length) await touchCourses();
  return rows.length;
}

export async function deleteCourseRow(id: string, ownerUserId: string): Promise<number> {
  const rows = await authAll<{ id: string }>(
    `DELETE FROM courses WHERE id = ? AND owner_user_id = ? RETURNING id`,
    id, ownerUserId,
  );
  if (rows.length) await touchCourses();
  return rows.length;
}

// ───────────────────── migration du catalogue historique ─────────────────────

/**
 * Propriétaire des cours historiques. JAMAIS codé en dur — dans l'ordre :
 *  1. `CORTEX_OWNER_USER_ID` (identifiant exact) ;
 *  2. `CORTEX_OWNER_EMAIL` → `users.email` ;
 *  3. le registre `tenants` : l'utilisateur qui possède DÉJÀ le tenant du cours
 *     (c'est lui qui a les données — c'est la preuve la plus forte) ;
 *  4. `owner` (dev mono-utilisateur, comportement historique).
 */
async function resolveOwner(courseId: string): Promise<string> {
  const explicit = process.env.CORTEX_OWNER_USER_ID?.trim();
  if (explicit) return explicit;
  const email = process.env.CORTEX_OWNER_EMAIL?.trim();
  if (email) {
    const hit = await authAll<{ id: string }>(
      `SELECT id FROM users WHERE lower(email) = lower(?)`, email,
    ).catch(() => []);
    if (hit[0]?.id) return hit[0].id;
  }
  const owners = await authAll<{ user_id: string }>(
    `SELECT DISTINCT user_id FROM tenants WHERE course = ?`, courseId,
  ).catch(() => []);
  if (owners.length === 1) return owners[0].user_id;
  return OWNER_USER;
}

function resolveOwnerSync(courseId: string): string {
  const explicit = process.env.CORTEX_OWNER_USER_ID?.trim();
  if (explicit) return explicit;
  const db = authSqlite();
  if (!db) return OWNER_USER;
  const email = process.env.CORTEX_OWNER_EMAIL?.trim();
  if (email) {
    try {
      const hit = db.prepare(`SELECT id FROM users WHERE lower(email) = lower(?)`).get(email) as { id?: string } | undefined;
      if (hit?.id) return hit.id;
    } catch { /* table users absente : on continue */ }
  }
  try {
    const owners = db.prepare(`SELECT DISTINCT user_id FROM tenants WHERE course = ?`).all(courseId) as { user_id: string }[];
    if (owners.length === 1) return owners[0].user_id;
  } catch { /* registre absent */ }
  return OWNER_USER;
}

/** Ligne `courses` d'un cours du catalogue historique — chemins d'origine PRÉSERVÉS. */
function legacyRow(c: LegacyCourse, ownerUserId: string, createdAt: string): CourseRow {
  return {
    id: c.id,
    owner_user_id: ownerUserId,
    name: c.name,
    short: c.short,
    code: c.examCode,
    exam_name: c.examName,
    exam_kind: c.examKind,
    university: c.university,
    university_lines: JSON.stringify(c.universityLines),
    faculty: c.faculty,
    teachers: JSON.stringify(c.profs),
    language: "fr",
    profile_id: c.profileId,
    duration_min: c.durationMin,
    exam_date: c.examDate ?? null,
    // Les chemins historiques sont STOCKÉS : c'est ce qui garantit qu'après
    // migration, cs-202 lit toujours data/cortex.db, data/refs, data/exams…
    db_file: c.dbFile,
    refs_rel: c.refsRel,
    exams_rel: c.examsRel,
    uploads_rel: c.uploadsRel,
    content_rel: c.contentRel,
    created_at: createdAt,
  };
}

export type MigrationReport = { created: string[]; kept: string[]; skipped: string[] };

/**
 * MARQUEUR de migration. Sans lui, un propriétaire qui supprime tous ses cours
 * les verrait RÉAPPARAÎTRE au rechargement suivant (table vide = « jamais
 * migrée »). La migration ne doit s'exécuter qu'une fois par base.
 */
const MIGRATED_KEY = "courses_migrated_at";

export async function coursesMigrated(): Promise<boolean> {
  const r = await authAll<{ value: string }>(`SELECT value FROM app_meta WHERE key = ?`, MIGRATED_KEY).catch(() => []);
  return r.length > 0;
}

function coursesMigratedSync(): boolean {
  const db = authSqlite();
  if (!db) return false;
  try {
    return !!db.prepare(`SELECT value FROM app_meta WHERE key = ?`).get(MIGRATED_KEY);
  } catch {
    return false;
  }
}

/**
 * La migration est-elle active ? Par défaut OUI : le catalogue historique EST
 * l'ancien registre de cours, et rien ne doit être perdu.
 * `CORTEX_MIGRATE_LEGACY_COURSES=0` permet à une installation neuve de démarrer
 * sur une base réellement vide (aucune matière préfabriquée).
 */
function migrationEnabled(): boolean {
  return process.env.CORTEX_MIGRATE_LEGACY_COURSES !== "0";
}

/**
 * MIGRATION IDEMPOTENTE du catalogue historique vers la base.
 * Ne touche JAMAIS une ligne existante : un cours déjà en base est « kept ».
 * AUCUNE donnée de cours n'est déplacée — seules des métadonnées apparaissent,
 * et les chemins d'origine (data/cortex.db, data/refs…) sont recopiés tels quels.
 */
export async function migrateLegacyCourses(): Promise<MigrationReport> {
  if (!migrationEnabled()) {
    return { created: [], kept: [], skipped: LEGACY_COURSES.map((c) => c.id) };
  }
  if (await coursesMigrated()) {
    return { created: [], kept: (await readCourses()).map((r) => r.id), skipped: [] };
  }
  const existing = new Set((await readCourses()).map((r) => r.id));
  const report: MigrationReport = { created: [], kept: [], skipped: [] };
  const at = nowStr();
  for (const c of legacyCoursesFor()) {
    if (existing.has(c.id)) { report.kept.push(c.id); continue; }
    await insertCourseIfAbsent(legacyRow(c, await resolveOwner(c.id), at));
    report.created.push(c.id);
  }
  if (report.created.length) await touchCourses();
  await authRun(
    `INSERT INTO app_meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO NOTHING`,
    MIGRATED_KEY, at,
  );
  return report;
}

/** Même migration, voie synchrone (sqlite) — utilisée par l'amorçage de lib/courses. */
export function migrateLegacyCoursesSync(): MigrationReport {
  const db = authSqlite();
  const report: MigrationReport = { created: [], kept: [], skipped: [] };
  if (!db) return report;
  if (!migrationEnabled()) {
    report.skipped = LEGACY_COURSES.map((c) => c.id);
    return report;
  }
  if (coursesMigratedSync()) {
    report.kept = (readCoursesSync() ?? []).map((r) => r.id);
    return report;
  }
  const existing = new Set((readCoursesSync() ?? []).map((r) => r.id));
  const at = nowStr();
  const stmt = db.prepare(`${insertSql()} ON CONFLICT (id) DO NOTHING`);
  const mark = db.prepare(`INSERT INTO app_meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO NOTHING`);
  const rows = legacyCoursesFor().filter((c) => !existing.has(c.id));
  report.kept = legacyCoursesFor().filter((c) => existing.has(c.id)).map((c) => c.id);
  // Transaction : inserts + marqueur d'un seul bloc, sinon deux process qui
  // amorcent la base en parallèle laisseraient une migration à moitié faite.
  db.transaction(() => {
    for (const c of rows) stmt.run(...insertParams(legacyRow(c, resolveOwnerSync(c.id), at)));
    mark.run(MIGRATED_KEY, at);
  })();
  report.created = rows.map((c) => c.id);
  return report;
}

/** Le dialecte courant permet-il la voie synchrone ? */
export function syncCapable(): boolean {
  return dbDriverName() === "sqlite";
}

/**
 * Retire le cours FACTICE (« Quantitative Oenology ») s'il est VIDE — aucun
 * item ingéré chez son propriétaire. Il avait été créé en production par la
 * migration du catalogue historique. Idempotent ; ne touche à rien d'autre ;
 * un cours factice qui contient des données est laissé en place.
 */
export async function removeEmptyFakeCourse(opts: { countRows?: () => Promise<number> } = {}): Promise<{ removed: boolean; reason?: string }> {
  const rows = await readCourses();
  const fake = rows.find((r) => r.id === FAKE_COURSE_ID);
  if (!fake) return { removed: false, reason: "absent" };
  const { dbDriverName } = await import("./q");
  const pg = dbDriverName() === "postgres";
  // Postgres : ouvrir le cours (runWithCourse) AMORCE son schéma tenant ; on
  // compte donc DIRECTEMENT dans le schéma enregistré, toutes tables confondues.
  // Un cours jamais ouvert (pas de ligne tenants) n'a rien à compter.
  const tenant = pg
    ? await authGet<{ schema_name: string }>(`SELECT schema_name FROM tenants WHERE user_id = ? AND course = ?`, fake.owner_user_id, FAKE_COURSE_ID)
    : undefined;
  const countRows = opts.countRows ?? (async (): Promise<number> => {
    if (pg) {
      if (!tenant) return 0;
      const tables = await authAll<{ table_name: string }>(
        `SELECT table_name FROM information_schema.tables WHERE table_schema = ? AND table_type = 'BASE TABLE'`, tenant.schema_name,
      );
      let total = 0;
      for (const t of tables) {
        const r = await authGet<{ n: number | string }>(`SELECT count(*) n FROM "${tenant.schema_name}"."${t.table_name}"`);
        total += Number(r?.n ?? 0);
      }
      return total;
    }
    // sqlite : la base du cours est un fichier ; absent = vide, sinon toutes ses tables.
    const fs = await import("node:fs");
    const { courseDbPath } = await import("../lib/courses");
    if (!fs.existsSync(courseDbPath(FAKE_COURSE_ID))) return 0;
    const { runWithUser } = await import("./context");
    const { runWithCourse } = await import("./client");
    const { q } = await import("./q");
    return runWithUser(fake.owner_user_id, () => runWithCourse(FAKE_COURSE_ID, async () => {
      const tables = await q.all<{ name: string }>(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`);
      let total = 0;
      for (const t of tables) total += Number((await q.get<{ n: number }>(`SELECT count(*) n FROM "${t.name}"`))?.n ?? 0);
      return total;
    }));
  });
  let items: number;
  try {
    items = await countRows();
  } catch (e) {
    // Dans le doute, on NE supprime RIEN : une purge ratée se rejoue au boot suivant.
    const message = e instanceof Error ? e.message : String(e);
    console.warn(`[courses] cours factice : comptage impossible (${message}) — conservé`);
    return { removed: false, reason: `erreur de comptage : ${message}` };
  }
  if (items > 0) return { removed: false, reason: `${items} ligne(s) présente(s) : conservé` };
  await authRun(`DELETE FROM courses WHERE id = ?`, FAKE_COURSE_ID);
  await touchCourses();
  if (tenant) {
    await authRun(`DROP SCHEMA IF EXISTS "${tenant.schema_name}" CASCADE`);
    await authRun(`DELETE FROM tenants WHERE user_id = ? AND course = ?`, fake.owner_user_id, FAKE_COURSE_ID);
    const { forgetTenant } = await import("./driver-postgres");
    forgetTenant(fake.owner_user_id, FAKE_COURSE_ID);
    const { forgetSchemaMemo } = await import("./q");
    forgetSchemaMemo(fake.owner_user_id, FAKE_COURSE_ID);
  }
  return { removed: true, reason: tenant ? undefined : "jamais ouvert" };
}
