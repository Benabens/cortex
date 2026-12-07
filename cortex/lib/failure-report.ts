import crypto from "node:crypto";
import { currentCourse, hasCourseContext } from "@/db/client";
import { currentUser } from "@/db/context";
import { tryGetCourse } from "@/lib/courses";
import { currentJob } from "@/lib/billing/usage-context";
import { claimOnce, forgetClaims, settleClaim } from "@/lib/claim-once";
import type { IngestReport } from "@/lib/ingest-report";
import { alertDue, captureError, errorTrackingActive, markReported, trackPendingCapture } from "@/lib/observability";
import { SPEND_CODES, shortfallCauseOf } from "@/lib/shortfall-cause";

/**
 * ÉCHEC QUI TOUCHE UN ÉTUDIANT → SENTRY, avec un vocabulaire fixe (décision du 25/11/2026 : Ben
 * est prévenu sans aller voir lui-même). Chaque site d'échec appelle reportFailure une fois ;
 * Sentry regroupe par (nature, type de job, code d'erreur) — jamais par message, qui varie d'un
 * cours à l'autre et peut en citer le contenu.
 *
 * Ce qui part : des étiquettes techniques et une empreinte de compte. Ce qui ne part jamais :
 * e-mail, identifiant de compte, nom ou contenu de cours (le message de l'exception est une
 * phrase fixe fabriquée ici ; le détail reste dans le journal du job).
 *
 * Dans un job : au plus UN événement par job et par groupe Sentry (nature et code), même si la
 * panne est vue par plusieurs endroits du code ou par le worker repris après une coupure (limite
 * de #17). La clé est réclamée dans la base partagée (lib/claim-once) avant l'envoi ; hors job
 * (route, connecteur), rien ne change.
 */
export type FailureKind =
  /** Job en échec définitif (worker) : l'étudiant n'a rien reçu. */
  | "job_failed"
  /** Job abandonné par la réconciliation : worker mort, tentatives épuisées. */
  | "job_abandoned"
  /** Examen livré incomplet : des questions manquent, remboursées au prorata. */
  | "exam_incomplete"
  /** PDF de l'examen non compilé même après le repli : seule la version web reste. */
  | "pdf_failed"
  /** PDF du corrigé non compilé : l'étudiant ne reçoit pas le corrigé en PDF. */
  | "answer_key_pdf_failed"
  /** Remboursement de crédits dû mais pas appliqué (exception) : l'étudiant a payé pour rien. */
  | "refund_failed"
  /** Fichiers d'un cours illisibles à l'ingestion. */
  | "ingest_files_failed"
  /** Appel au modèle en échec après les relances, hors job (aide synchrone, connecteur). */
  | "llm_failed"
  /** Étape de contrôle sautée en cours de job (relecture, vérification) : livré, mais moins vérifié. */
  | "generation_degraded"
  /** Extraits de cours indisponibles (recherche, lecture du corpus, OCR) : l'étudiant reçoit moins de matière, ou moins contrôlée. */
  | "sources_failed"
  /** Format d'examen non lu (détection, lecture des supports), ou génération refusée faute de format (format_required). */
  | "format_failed";

export type FailureReport = {
  failure: FailureKind;
  level: "error" | "warning";
  /** Code d'erreur de l'app (clé de `errors.*`) ou de LlmError ; stable, sans paramètre. */
  code: string;
  /** Sinon : le job du process (worker), s'il y en a un. */
  jobType?: string;
  /** Sinon : déduit du cours courant. */
  courseKind?: CourseKind;
  /** Étiquettes techniques en plus (compteurs, oui/non) : jamais de texte libre. */
  extra?: Record<string, string>;
  /** L'exception d'origine, quand elle existe : relevée plus haut (route, outil MCP), elle ne refait pas d'événement. */
  exception?: unknown;
  /** Le job touché, quand ce n'est pas celui du process (réconciliation, serveur) ; sinon le job courant. */
  jobId?: number | string;
};

export type CourseKind = "curated" | "generic" | "unknown";

/** Domaine, comme les autres alertes de l'app (lib/storage-quota, lib/backup-schedule) : `area`. */
const AREA: Record<FailureKind, string> = {
  job_failed: "jobs", job_abandoned: "jobs", exam_incomplete: "jobs", pdf_failed: "pdf", answer_key_pdf_failed: "pdf",
  refund_failed: "billing", ingest_files_failed: "ingest", llm_failed: "llm", generation_degraded: "jobs",
  sources_failed: "sources", format_failed: "format",
};

/**
 * Refus voulus qui finissent un job : plafonds de dépense, cours sans support. L'étudiant n'a
 * rien, mais Cortex a fait ce qu'il doit (et rembourse) : avertissement, pas erreur.
 */
const REFUSAL_CODES = new Set(["llm_global_spend_cap", "llm_user_spend_cap", "llm_reservation_spend_cap", "job_corpus_missing"]);

/** Niveau de l'échec d'un job selon son code : un refus voulu n'est pas une panne. */
export function jobFailureLevel(code: string): "error" | "warning" {
  return REFUSAL_CODES.has(code) ? "warning" : "error";
}

/**
 * Empreinte anonyme d'un compte : HMAC par une clé du serveur, pour qu'une liste d'e-mails
 * hachés ne la retrouve pas. Même compte → même empreinte : Sentry compte les étudiants touchés.
 */
export function userHash(userId: string): string {
  return secretHash(`sentry-user:${userId}`).slice(0, 12);
}

/** HMAC par le secret du serveur : sans lui, l'empreinte ne se retrouve pas depuis l'identifiant. */
function secretHash(s: string): string {
  const key = process.env.AUTH_SECRET?.trim() || "cortex-local-sans-secret";
  return crypto.createHmac("sha256", key).update(s).digest("hex");
}

/** Cours à profil curaté (lib/profiles) ou générique ; inconnu hors contexte de cours. */
export function courseKindOf(courseId?: string): CourseKind {
  // Sans contexte, currentCourse() rend cs-202 par défaut : ce serait « curated » à tort.
  if (courseId === undefined && !hasCourseContext()) return "unknown";
  try {
    const c = tryGetCourse(courseId ?? currentCourse());
    return !c ? "unknown" : c.profileId ? "curated" : "generic";
  } catch {
    return "unknown";
  }
}

/** Code réduit à un jeton sûr : un code ne doit jamais devenir un canal pour du texte. */
function token(s: string | undefined, fallback = "none"): string {
  const t = (s ?? "").toLowerCase().replace(/[^a-z0-9_.:-]+/g, "_").slice(0, 48);
  return t || fallback;
}

/**
 * Envoie l'événement (no-op sans SENTRY_DSN). Ne lève jamais. Dans un job, l'envoi attend la
 * réclamation de sa clé : la promesse se résout une fois l'événement parti ou écarté, et
 * flushErrorTracking l'attend aussi (un worker qui sort ne le perd pas).
 */
export function reportFailure(f: FailureReport): Promise<void> {
  try {
    const code = token(f.code);
    // Même vocabulaire partout : la réservation d'une aide dit « assist_drill », le job « drill ».
    const jobType = token((f.jobType ?? currentJob()?.type)?.replace(/^assist_/, ""), "-");
    const tags: Record<string, string> = {};
    // Les étiquettes en plus d'abord : elles ne peuvent pas écraser les étiquettes de base.
    for (const [k, v] of Object.entries(f.extra ?? {})) tags[token(k)] = token(v);
    Object.assign(tags, {
      area: AREA[f.failure],
      failure: f.failure,
      job_type: jobType,
      course_kind: f.courseKind ?? courseKindOf(),
      error_code: code,
      user_hash: userHash(currentUser()),
    });
    markReported(f.exception);
    const what = jobType === "-" ? f.failure : `${f.failure} (${jobType})`;
    const send = () => captureError(new Error(`Échec étudiant : ${what}, code ${code}`), tags, {
      level: f.level,
      fingerprint: ["cortex", f.failure, jobType, code],
    });
    const jobId = f.jobId ?? currentJob()?.id;
    if (jobId == null || jobId === "" || !errorTrackingActive()) {
      send();
      return Promise.resolve();
    }
    const key = jobFailureKey(jobId, f.failure, code);
    // Déjà vue par ce process : la base n'est pas relue.
    if (!alertDue(key, JOB_DEDUP_TTL_MS)) return Promise.resolve();
    const sent = firstForJob(key).then((first) => { if (first) send(); });
    trackPendingCapture(sent);
    return sent;
  } catch {
    /* le suivi d'erreurs ne doit jamais casser le chemin d'exécution */
    return Promise.resolve();
  }
}

/** Durée de vie du dédoublonnage par job : bien plus que la vie d'un job, reprises comprises. */
const JOB_DEDUP_TTL_MS = 24 * 3600_000;
const JOB_DEDUP_PREFIX = "failure-report:";

/**
 * Clé d'un échec de job : le job dans son tenant (compte × cours, haché par le secret du serveur :
 * ni e-mail ni nom de cours dans la base), la nature et le code — un groupe Sentry.
 */
function jobFailureKey(jobId: number | string, failure: FailureKind, code: string): string {
  const job = secretHash(`failure-job:${currentUser()}\0${hasCourseContext() ? currentCourse() : "-"}\0${jobId}`).slice(0, 24);
  return `${JOB_DEDUP_PREFIX}${job}:${failure}:${code}`;
}

/**
 * Premier signalement de la clé, tous process confondus (lib/claim-once) ? Les clés de plus de
 * JOB_DEDUP_TTL_MS sont oubliées d'abord, au plus une fois par heure et par process (un worker par
 * job : une fois par job). Base injoignable : oui — l'alerte part, bornée à une par process, plutôt
 * que de se perdre avec la panne qu'elle signale.
 */
async function firstForJob(key: string): Promise<boolean> {
  try {
    if (alertDue("failure-report:forget-claims")) await forgetClaims(JOB_DEDUP_PREFIX, JOB_DEDUP_TTL_MS);
    const claim = await claimOnce(key);
    if (claim.state !== "won") return false;
    await settleClaim(key, claim.token, `sent ${new Date().toISOString()}`);
    return true;
  } catch {
    return true;
  }
}

/**
 * Fichiers illisibles à l'ingestion : l'étudiant le voit sur sa page, mais une régression du
 * lecteur se lirait ici chez tous à la fois. Un PDF chiffré ou sans texte est un fait du fichier,
 * pas une panne : pas d'alerte. Un événement par ingestion, jamais de nom de fichier.
 */
export function reportIngestProblems(report: IngestReport | null | undefined, jobType: string): Promise<void> {
  const unreadable = report?.files.filter((f) => f.status === "unreadable").length ?? 0;
  if (!unreadable) return Promise.resolve();
  return reportFailure({ failure: "ingest_files_failed", level: "warning", code: "unreadable", jobType, extra: { files_unreadable: String(unreadable) } });
}

/** PDF du corrigé non compilé (exam-latex, qcm-latex) : l'examen est livré, le corrigé PDF manque. */
export function reportAnswerKeyPdfFailure(): Promise<void> {
  return reportFailure({ failure: "answer_key_pdf_failed", level: "warning", code: "answer_key_pdf" });
}

/**
 * Cause d'une exception, jamais son message : le vocabulaire des examens incomplets pour le modèle
 * (llm_timeout, llm_bad_output…, lib/shortfall-cause), sinon un code d'erreur en forme de code
 * (SQLSTATE 42P01, SQLITE_ERROR, ENOENT). Un `code` d'une autre forme, venu d'une librairie, ne part pas.
 */
function causeOf(exception: unknown): string {
  const llm = shortfallCauseOf(exception);
  if (llm !== "unknown" && llm !== "llm_unexpected") return llm;
  const code = (exception as { code?: unknown } | null)?.code;
  return typeof code === "string" && /^[A-Z0-9_]{2,32}$/.test(code) ? code : "unknown";
}

/**
 * Panne d'un site qui se répète à chaque requête (recherche d'extraits, lecture du corpus) : un
 * événement par heure, par site et par cause, dans ce process — le serveur web ; un worker (un
 * process par job) en envoie un par job au plus. `step` : nom de site fixe.
 */
function reportSiteFailure(failure: "sources_failed" | "format_failed", step: string, exception?: unknown): Promise<void> {
  const code = (exception as { code?: unknown } | null)?.code;
  // Job annulé par l'étudiant, plafond de dépense atteint : des arrêts voulus, pas des pannes.
  if (code === "ABORTED" || (typeof code === "string" && SPEND_CODES.has(code))) return Promise.resolve();
  const cause = causeOf(exception);
  if (!alertDue(`failure:${failure}:${step}:${cause}`)) return Promise.resolve();
  return reportFailure({ failure, level: "warning", code: step, extra: { cause }, exception });
}

/**
 * Extraits de cours indisponibles : recherche plein texte, lecture du corpus, OCR d'une page.
 * L'appelant garde son repli (liste vide) ; Sentry n'apprend que le site et le code de l'erreur.
 */
export function reportSourceFailure(step: string, exception?: unknown): Promise<void> {
  return reportSiteFailure("sources_failed", step, exception);
}

/** Format d'examen non lu : supports illisibles, lecture des indices par le modèle en échec. */
export function reportFormatFailure(step: string, exception?: unknown): Promise<void> {
  return reportSiteFailure("format_failed", step, exception);
}

/**
 * Génération refusée faute de format connu (format_required) : une réponse prévue, mais un
 * étudiant bloqué. Un événement par étudiant et par porte (web, connecteur) et par heure : Sentry
 * compte les étudiants touchés, un client qui reboucle n'en fait pas cent.
 */
export function reportFormatRequired(origin: "web" | "mcp"): Promise<void> {
  try {
    if (!alertDue(`failure:format_required:${origin}:${userHash(currentUser())}`)) return Promise.resolve();
  } catch { /* hors contexte de compte : pas de bridage par étudiant */ }
  return reportFailure({ failure: "format_failed", level: "warning", code: "format_required", extra: { origin } });
}

/**
 * Étape de contrôle sautée en cours de job parce que l'appel au modèle a échoué : le résultat
 * part quand même, moins vérifié. `step` est un nom de site fixe (jamais un message).
 */
export function reportDegraded(step: string, exception?: unknown): Promise<void> {
  const code = (exception as { code?: unknown } | null)?.code;
  // Job annulé par l'étudiant : l'appel en vol s'arrête, ce n'est pas une étape sautée.
  if (code === "ABORTED") return Promise.resolve();
  return reportFailure({
    failure: "generation_degraded", level: "warning", code: step,
    extra: { cause: typeof code === "string" ? code : "unknown" }, exception,
  });
}
