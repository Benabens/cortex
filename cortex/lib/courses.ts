import path from "node:path";
import type { CourseRow } from "@/db/courses-store";
import type { AnnalesGenre, AnswerMode, DeclaredFormat, DocumentRule } from "@/lib/exam-format";

/** Modes de réponse reconnus en base (copie de ANSWER_MODES : lib/exam-format importe ce module). */
const STORED_ANSWER_MODES: readonly unknown[] = ["single", "multiple", "mixed"] satisfies AnswerMode[];
const STORED_DOCUMENT_RULES: readonly unknown[] = ["none", "notes", "open"] satisfies DocumentRule[];
const STORED_GENRES: readonly unknown[] = ["final", "midterm"] satisfies AnnalesGenre[];

/**
 * COUCHE D'ACCÈS AUX COURS (« les cours en base »).
 *
 * Un cours n'est plus un enregistrement figé en TypeScript : il vit dans la table
 * `courses` du store GLOBAL et appartient à un utilisateur (cf. db/courses-store).
 * Ce module en est la façade : un CACHE mémoire, alimenté depuis la base, plus les
 * quelques dérivations (chemins, libellé de prompt) que le moteur consomme.
 *
 * POURQUOI LE CACHE EST SYNCHRONE — `getCourse()` est appelé au cœur du moteur
 * (rendu LaTeX, composition, vérification, profils). Le rendre `async` obligerait
 * à rendre async la construction des prompts, donc à en changer l'ordre d'exécution :
 * c'est exactement ce que l'invariant de non-régression interdit. Le cache est donc
 * lu de façon synchrone et rempli :
 *   - sqlite (dev, CI, tests) : à la demande, en lecture directe (better-sqlite3 est
 *     synchrone) — aucune cérémonie, développement à coût nul préservé ;
 *   - postgres (produit) : explicitement par `await ensureCoursesLoaded()` au
 *     démarrage du serveur (instrumentation.ts), du worker et des scripts, puis
 *     rafraîchi à chaque écriture.
 * Cache froid en postgres ⇒ erreur EXPLICITE, jamais un repli silencieux.
 */

export type CourseConfig = {
  id: string;
  /** Propriétaire du cours (identifiant du compte). */
  ownerUserId: string;
  /** Libellé long (UI). */
  name: string;
  /** Libellé court pour le sélecteur (ex. « CS-202 »). */
  short: string;
  /** Code affiché sur la garde / dans les prompts (ex. « CS-202 »). */
  examCode: string;
  /** Matière (ex. « Computer Systems »). */
  examName: string;
  /** Type d'examen (ex. « Final Exam »). */
  examKind: string;
  /** Établissement (ex. « EPFL »). */
  university: string;
  /** Les lignes institutionnelles de la garde. */
  universityLines: string[];
  /** Faculté (garde). */
  faculty: string;
  /** Enseignant·es. */
  profs: string[];
  /** Langue de la matière (code ISO court) ; "" = pas encore détectée (cours créé sans langue). */
  language: string;
  /** Profil curaté (lib/profiles/…) ou null → profil générique dérivé de l'ADN. */
  profileId: string | null;
  /** Durée d'examen saisie sur la fiche (minutes) ; null = non saisie, jamais de défaut caché. */
  durationMin: number | null;
  /** Date de l'examen (ISO, optionnel) — alimente le compte à rebours du dashboard. */
  examDate?: string;
  /** Format d'examen DÉCLARÉ par l'étudiant (null = rien de déclaré) — cf. lib/exam-format. */
  examFormat: DeclaredFormat | null;
  /** Archivé (update_course) : masqué de list_courses et du point du semestre, toujours joignable par son id ou son code. */
  archived?: boolean;
  /** Provenance de examDate quand la fiche l'a écrite (déduite, confirmée) ; absente = dite par l'étudiant. */
  examDateMeta?: { provenance: string; at: string };
  /** Description libre du format écrite par la fiche (courses.X.exam.format) ; le générateur suit examFormat. */
  examFormatNote?: { value: string; provenance: string; at: string };
  createdAt: string;
  /**
   * Chemins HISTORIQUES stockés en base (cs-202 = data/cortex.db, data/refs…).
   * Absents pour un cours créé depuis l'interface : ses chemins sont alors
   * DÉRIVÉS sous data/u/<propriétaire>/<cours>/ — deux comptes ne partagent
   * jamais un dossier, même si leurs cours portaient le même nom.
   */
  paths?: {
    dbFile: string;
    refsRel: string;
    examsRel: string;
    uploadsRel: string;
    contentRel: string;
  };
};

export const DEFAULT_COURSE = "cs-202";

/** Identifiant de cours inconnu — 404 explicite, jamais un repli sur cs-202. */
export class UnknownCourseError extends Error {
  readonly courseId: string;
  constructor(courseId: string) {
    super(`Cours inconnu : « ${courseId} ».`);
    this.name = "UnknownCourseError";
    this.courseId = courseId;
  }
}

// ─────────────────────────────── cache ───────────────────────────────

const CACHE = new Map<string, CourseConfig>();
let loaded = false;
let loading: Promise<void> | null = null;
/** Empreinte du catalogue lue avec le contenu du cache (db/courses-store, coursesFingerprint). */
let seenFingerprint: string | null = null;
let checkedAt = 0;
let checking: Promise<void> | null = null;
/** Une relecture d'empreinte au plus par seconde depuis ensureCoursesLoaded. */
const RECHECK_MS = 1000;

function parseList(raw: string | null | undefined, fallback: string[]): string[] {
  if (!raw) return fallback;
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v.map(String) : fallback;
  } catch {
    return fallback;
  }
}

/**
 * Format déclaré stocké en JSON. Validé à l'écriture (lib/exam-format
 * parseDeclaredFormat) ; ici, une ligne illisible vaut « rien de déclaré »
 * plutôt qu'une erreur au chargement de tous les cours.
 */
function parseExamFormat(raw: string | null | undefined): DeclaredFormat | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Record<string, unknown>;
    if (!v || typeof v !== "object" || typeof v.kind !== "string") return null;
    const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : null);
    return {
      kind: v.kind as DeclaredFormat["kind"],
      questionCount: num(v.questionCount),
      ...(v.kind === "mixed" && Number.isInteger(v.openCount) && (v.openCount as number) > 0 ? { openCount: v.openCount as number } : {}),
      durationMin: num(v.durationMin),
      language: typeof v.language === "string" ? v.language : null,
      ...(STORED_ANSWER_MODES.includes(v.answerMode) ? { answerMode: v.answerMode as AnswerMode } : {}),
      ...(STORED_DOCUMENT_RULES.includes(v.documents) ? { documents: v.documents as DocumentRule } : {}),
      ...(STORED_GENRES.includes(v.genre) ? { genre: v.genre as AnnalesGenre } : {}),
    };
  } catch {
    return null;
  }
}

function parseJson<T>(raw: string | null | undefined): T | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as unknown;
    return v && typeof v === "object" ? (v as T) : null;
  } catch {
    return null;
  }
}

/** Même code de cours à la ponctuation près (« CS 250 », « cs-250 », « CS_250 ») : un code désigne un seul cours. */
export function sameCourseCode(a: string | null | undefined, b: string | null | undefined): boolean {
  const norm = (s: string | null | undefined) => (s ?? "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^\p{L}\p{N}]+/gu, "");
  return !!norm(a) && norm(a) === norm(b);
}

/** Ligne de base → config consommée par le moteur. */
export function rowToConfig(r: CourseRow): CourseConfig {
  const name = r.name;
  const cfg: CourseConfig = {
    id: r.id,
    ownerUserId: r.owner_user_id,
    name,
    short: r.short || r.code || r.id,
    examCode: r.code ?? "",
    examName: r.exam_name ?? name,
    examKind: r.exam_kind ?? "Final Exam",
    university: r.university ?? "",
    universityLines: parseList(r.university_lines, r.university ? [r.university] : []),
    faculty: r.faculty ?? "",
    profs: parseList(r.teachers, []),
    // "" = à détecter (cours créé sans langue, cf. lib/exam-format) ; absente (cours historique) = français.
    language: r.language ?? "fr",
    profileId: r.profile_id ?? null,
    durationMin: r.duration_min ?? null,
    examFormat: parseExamFormat(r.exam_format),
    createdAt: r.created_at,
  };
  if (r.exam_date) cfg.examDate = r.exam_date;
  if (r.archived_at) cfg.archived = true;
  const meta = parseJson<{ provenance?: unknown; at?: unknown }>(r.exam_date_meta);
  if (meta && typeof meta.provenance === "string") cfg.examDateMeta = { provenance: meta.provenance, at: String(meta.at ?? r.created_at) };
  const note = parseJson<{ value?: unknown; provenance?: unknown; at?: unknown }>(r.exam_format_note);
  if (note && typeof note.value === "string" && note.value) cfg.examFormatNote = { value: note.value, provenance: String(note.provenance ?? "declared"), at: String(note.at ?? r.created_at) };
  // Un cours historique a ses cinq chemins en base ; un cours créé depuis
  // l'interface n'en a aucun (dérivation). Un mélange serait une ligne corrompue.
  if (r.db_file && r.refs_rel && r.exams_rel && r.uploads_rel && r.content_rel) {
    cfg.paths = {
      dbFile: r.db_file,
      refsRel: r.refs_rel,
      examsRel: r.exams_rel,
      uploadsRel: r.uploads_rel,
      contentRel: r.content_rel,
    };
  }
  return cfg;
}

function fillCache(rows: CourseRow[]): void {
  CACHE.clear();
  for (const r of rows) CACHE.set(r.id, rowToConfig(r));
  loaded = true;
}

/** Store lazy — `require` volontaire : évite un cycle d'initialisation lib ⇄ db. */
function store(): typeof import("@/db/courses-store") {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require("../db/courses-store") as typeof import("@/db/courses-store");
}

/**
 * Amorçage SYNCHRONE (sqlite uniquement) : un poste de dev / la CI retrouvent
 * cs-202 & co sans aucune commande préalable. La migration du catalogue
 * historique est protégée par un marqueur en base — elle ne s'exécute qu'une
 * fois, et ne ressuscite donc jamais un cours supprimé volontairement.
 */
function hydrateSync(): boolean {
  const s = store();
  if (!s.syncCapable()) return false;
  s.migrateLegacyCoursesSync();
  const rows = s.readCoursesSync();
  if (!rows) return false;
  fillCache(rows);
  return true;
}

/**
 * Charge le cache depuis la base au premier appel ; ensuite, le revalide (au
 * plus une fois par seconde) : un cours créé, modifié ou supprimé par un AUTRE
 * processus (script dans le conteneur, worker) apparaît sans redémarrage.
 */
export async function ensureCoursesLoaded(): Promise<void> {
  if (loaded) return revalidateCourses();
  if (!loading) loading = reloadCourses().finally(() => { loading = null; });
  return loading;
}

/** Recharge le cache depuis la base (après une écriture, ou au boot). */
export async function reloadCourses(): Promise<void> {
  const s = store();
  // Migration du catalogue historique : idempotente et marquée en base (elle ne
  // s'exécute qu'une fois, cf. db/courses-store), donc sûre à appeler ici.
  await s.migrateLegacyCourses();
  // Empreinte lue AVANT les lignes : une écriture entre les deux laisse une
  // empreinte différente, donc un nouveau rechargement au contrôle suivant.
  const fp = await s.coursesFingerprint().catch(() => null);
  fillCache(await s.readCourses());
  seenFingerprint = fp;
  checkedAt = Date.now();
}

/**
 * Recharge le cache si le catalogue a changé en base depuis la dernière lecture.
 * `force` ignore l'intervalle minimal (cours demandé mais inconnu). Une base
 * illisible garde le cache tel quel : mieux vaut un cache un peu vieux qu'aucun.
 */
export async function revalidateCourses(force = false): Promise<void> {
  if (!loaded) return ensureCoursesLoaded();
  if (!force && Date.now() - checkedAt < RECHECK_MS) return;
  if (checking) return checking;
  checking = (async () => {
    try {
      const fp = await store().coursesFingerprint();
      checkedAt = Date.now();
      if (fp !== seenFingerprint) await reloadCourses();
    } catch (e) {
      console.warn(`[courses] revalidation impossible (${e instanceof Error ? e.message : String(e)}) : cache conservé`);
    }
  })().finally(() => { checking = null; });
  return checking;
}

/**
 * Serveur web : revalide en continu, pour les pages qui lisent le cache de façon
 * synchrone (getCourse, listCoursesOf) sans passer par ensureCoursesLoaded.
 */
export function watchCourses(intervalMs = 5000): () => void {
  const t = setInterval(() => { void revalidateCourses(true); }, intervalMs);
  t.unref?.();
  return () => clearInterval(t);
}

/** Vide le cache (tests, bascule de dialecte). */
export function resetCoursesCache(): void {
  CACHE.clear();
  loaded = false;
  seenFingerprint = null;
  checkedAt = 0;
}

function cache(): Map<string, CourseConfig> {
  if (!loaded) hydrateSync();
  return CACHE;
}

// ─────────────────────────────── lecture ───────────────────────────────

/** Config d'un cours, ou undefined si inconnu. */
export function tryGetCourse(id?: string | null): CourseConfig | undefined {
  const c = cache();
  if (!id) return c.get(DEFAULT_COURSE);
  return c.get(id);
}

/**
 * Config d'un cours. Identifiant inconnu → ERREUR EXPLICITE.
 * (Auparavant, tout identifiant inconnu retombait silencieusement sur
 * cs-202 : un compte pouvait donc se voir servir la matière d'un autre.)
 */
export function getCourse(id?: string | null): CourseConfig {
  const hit = tryGetCourse(id);
  if (!hit) {
    if (!loaded) {
      throw new Error(
        "Cache des cours non chargé : appelle `await ensureCoursesLoaded()` au démarrage (voir lib/courses.ts)."
      );
    }
    throw new UnknownCourseError(id || DEFAULT_COURSE);
  }
  return hit;
}

export function courseExists(id?: string | null): boolean {
  return !!id && cache().has(id);
}

/** id de cours valide (sinon le défaut) — conservé pour les scripts qui valident une entrée. */
export function normalizeCourse(id?: string | null): string {
  return id && cache().has(id) ? id : DEFAULT_COURSE;
}

export function listCourses(): CourseConfig[] {
  return [...cache().values()];
}

export function listCourseIds(): string[] {
  return [...cache().keys()];
}

/** Cours d'un utilisateur — la seule liste qu'une interface a le droit de montrer. */
export function listCoursesOf(userId: string): CourseConfig[] {
  return listCourses().filter((c) => c.ownerUserId === userId);
}

/**
 * Les cours où l'on CHOISIT (sélecteur et page des cours de l'app, list_courses, point du semestre,
 * start_session) : sans les cours archivés, qui restent joignables par leur id ou leur code.
 */
export function activeCoursesOf(userId: string): CourseConfig[] {
  return listCoursesOf(userId).filter((c) => !c.archived);
}

/** Un utilisateur peut-il accéder à ce cours ? (propriétaire uniquement) */
export function ownsCourse(userId: string, courseId?: string | null): boolean {
  const c = tryGetCourse(courseId);
  return !!c && c.ownerUserId === userId;
}

/**
 * Libellé du cours pour les PROMPTS LLM — dérivé du cours ACTIF, jamais codé en
 * dur. Ex. « Computer Systems (CS-202, EPFL) ».
 */
export function courseLabel(id?: string | null): string {
  const c = getCourse(id);
  const meta = [c.examCode, c.university].filter(Boolean).join(", ");
  return meta ? `${c.examName} (${meta})` : c.examName;
}

// ─────────────────────────────── chemins ───────────────────────────────

// Racine des données mutables (DB sqlite, refs, exams, uploads). CORTEX_DATA_DIR
// permet de la déplacer sur un volume persistant en prod (Railway) ; non posée
// (dev, CI) → ./data, comportement historique inchangé.
const DATA = process.env.CORTEX_DATA_DIR
  ? path.resolve(process.env.CORTEX_DATA_DIR)
  : path.join(process.cwd(), "data");

/** Racine data effective (./data ou CORTEX_DATA_DIR) — partagée avec le store auth. */
export function dataRoot(): string {
  return DATA;
}

export type CoursePaths = {
  dbPath: string;
  refsDir: string;
  examsDir: string;
  uploadsDir: string;
  contentRoot: string;
};

/**
 * ISOLATION DISQUE PAR UTILISATEUR.
 *
 * Les ids d'examens sont SÉQUENTIELS PAR TENANT : sans préfixe utilisateur, le
 * premier examen de chaque user s'appellerait `exam-1.pdf` dans le MÊME dossier.
 * On isole donc les artefacts PRODUITS ou PERSONNELS (exams/, uploads/) dans
 * `data/u/<user>/…` dès que le mode multi-utilisateur est actif.
 *
 * Restent PARTAGÉS pour les cours HISTORIQUES (voulu) : le corpus du cours, sa
 * base et sa bibliothèque d'annales (`refs/`) — c'est le matériel du cours.
 * Un cours CRÉÉ depuis l'interface, lui, est entièrement rangé sous le dossier
 * de son propriétaire : il n'appartient qu'à lui.
 */
function multiUser(): boolean {
  return process.env.AUTH_ENABLED === "1" || (process.env.DB_DRIVER ?? "sqlite") === "postgres";
}

/** Normalisation d'un identifiant d'utilisateur en segment de chemin (= schéma PG). */
function slug(userId: string): string {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { userSlug } = require("../db/context") as typeof import("@/db/context");
  return userSlug(userId) || "owner";
}

/** Sous-dossier d'artefacts du user COURANT ("" en mono-user historique). */
function userScope(): string {
  if (!multiUser()) return "";
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { currentUser } = require("../db/context") as typeof import("@/db/context");
  return path.join("u", slug(currentUser()));
}

/** Racine d'un cours créé depuis l'interface : data/u/<propriétaire>/<cours>/. */
function ownedRoot(c: CourseConfig): string {
  return path.join(DATA, "u", slug(c.ownerUserId), c.id);
}

/** Chemins ABSOLUS d'un cours. cs-202 mono-user = exactement les chemins historiques. */
export function coursePaths(id?: string | null): CoursePaths {
  const c = getCourse(id);
  if (!c.paths) {
    const root = ownedRoot(c);
    return {
      dbPath: path.join(root, `${c.id}.db`),
      refsDir: path.join(root, "refs"),
      examsDir: path.join(root, "exams"),
      uploadsDir: path.join(root, "uploads"),
      contentRoot: path.join(root, "content"),
    };
  }
  const scope = userScope();
  return {
    dbPath: path.join(DATA, c.paths.dbFile),
    refsDir: path.join(DATA, c.paths.refsRel),
    examsDir: path.join(DATA, scope, c.paths.examsRel),
    uploadsDir: path.join(DATA, scope, c.paths.uploadsRel),
    contentRoot: path.resolve(process.cwd(), c.paths.contentRel),
  };
}

/** Chemin absolu de la DB d'un cours (utilisé par db/client). */
export function courseDbPath(id?: string | null): string {
  return coursePaths(id).dbPath;
}
