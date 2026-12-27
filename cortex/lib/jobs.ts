import { currentCourse, runWithCourse } from "@/db/client";
import { currentUser, runWithUser } from "@/db/context";
import { dbDriverName, q, nowStr, type SqlParam } from "@/db/q";
import { inc, log, observe } from "@/lib/metrics";
import { trackLoopsEvent } from "@/lib/loops";
import { trackGenerationCompleted, trackGenerationStarted } from "@/lib/analytics/events";
import { currentChannel } from "@/lib/analytics/channel";
import { examsDir } from "@/lib/paths";
import { spawn } from "node:child_process";
import { killProcessGroup } from "@/lib/process-group";
import { isDraining, trackStart, trackWorker, type TrackedWorker } from "@/lib/drain";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { storage } from "@/lib/storage";
import type { IngestReport } from "@/lib/ingest-report";
import type { JobError, JobStepInfo } from "@/lib/i18n/job-text";
import { stageTracker, type StageInfo } from "@/lib/job-stage";
import { genLightEnabled } from "@/lib/verif-switches";
import { UserFacingError, userError, type UserError } from "@/lib/i18n/user-error";
import { reportFailure, jobFailureLevel } from "@/lib/failure-report";
import { asShortfallCause, missingBucket, type ShortfallCause } from "@/lib/shortfall-cause";

/**
 * Jobs de génération en ARRIÈRE-PLAN, découplés de la requête HTTP.
 * La route crée un job + lance un worker détaché ; l'UI poll l'avancement.
 * Le worker (scripts/run-job.ts) écrit ici après chaque étape → survit au reload.
 */
export type JobStatus = "queued" | "running" | "verifying" | "compiling" | "done" | "error" | "canceled";
/**
 * « drill » et « check » : des aides (prix d'une aide) lancées par le connecteur, exécutées en job pour ne
 * pas faire attendre le client (lib/drill-job, lib/check-job).
 */
export const JOB_TYPES = ["exam", "exercise", "ingest", "blueprint", "lab-exercise", "qcm", "format", "prepare", "drill", "check", "series"] as const;
export type JobType = (typeof JOB_TYPES)[number];
export const isJobType = (s: unknown): s is JobType => typeof s === "string" && (JOB_TYPES as readonly string[]).includes(s);

/** Aides du connecteur exécutées en job : file à part, sans fichiers du cours, jamais relancées par « réessayer ». */
export const ASSIST_JOB_TYPES: readonly JobType[] = ["drill", "check"];
/** Marque, dans la cible d'une aide en job, celles lancées par l'app web : elles ont leur suivi (pastille, fin notifiée). */
export const ASSIST_FROM_WEB = { from: "web" } as const;
function assistFromWeb(target: string | null): boolean {
  try { return (JSON.parse(target ?? "{}") as { from?: unknown }).from === ASSIST_FROM_WEB.from; } catch { return false; }
}

/**
 * Aide en job en échec (drill, check) : la cause LISIBLE est rangée (celle que la route synchrone
 * montrait : « fournisseur surchargé », « réponse illisible »…), avec ce qui a été rendu ; la phrase
 * brute du fournisseur reste au journal du job, jamais affichée.
 */
export async function assistJobFailed(jobId: number, error: unknown, backCenti: number): Promise<{ message: string; info: JobError }> {
  const { jobErrorOf, withCreditsBack } = await import("@/lib/i18n/job-text");
  const { errorText } = await import("@/lib/i18n/user-error");
  const cause = jobErrorOf(error);
  const info: JobError = backCenti > 0 ? { ...cause, creditsBackCenti: backCenti } : cause;
  const message = withCreditsBack(errorText("fr", cause), backCenti, "fr");
  await setJob(jobId, { status: "error", error: message, errorInfo: info });
  await logJob(jobId, "ERREUR : " + ((error as Error)?.message || String(error)));
  return { message, info };
}
/** Examen blanc généré par l'étudiant (QCM ou composé) — pour l'événement marketing `first_mock_exam`. */
export const MOCK_EXAM_JOB_TYPES: readonly JobType[] = ["qcm", "exam"];
export type Job = {
  id: number;
  type: JobType;
  target: string | null;
  status: JobStatus;
  currentStep: string | null;
  progress: number;
  resultPath: string | null;
  resultId: number | null;
  error: string | null;
  /** L'erreur sans langue (code stable), quand le worker la connaît ; cf. lib/i18n/job-text. */
  errorInfo: JobError | null;
  /** L'étape sans langue, quand elle porte une information (fin incomplète, reprise). */
  stepInfo: JobStepInfo | null;
  log: { t: string; msg: string }[];
  /** Ingestion (ingest, prepare) : le sort de chaque fichier ; null pour les autres jobs. */
  report: IngestReport | null;
  pid: number | null;
  createdAt: string;
  updatedAt: string;
};

export async function ensureJobsSchema(): Promise<void> {
  await q.ensureTable("jobs");
  // Colonnes de durabilité — rattrapage pour les DB existantes.
  try { await q.ensureColumns("jobs", ["attempts", "max_attempts", "heartbeat_at", "checkpoint_json", "worker_id", "credit_ref", "report_json", "ordered", "error_json", "step_json", "via", "started_at"]); } catch {}
}
// (pas d'appel top-level : la table jobs est créée à la demande dans la DB du cours courant)

export async function createJob(type: JobType, target?: string): Promise<number> {
  await ensureJobsSchema();
  const id = await q.insert(
    `INSERT INTO jobs (type, target, status, current_step, progress, via) VALUES (?,?,'queued','En file…',0,?)`,
    type, target ?? null, currentChannel(),
  );
  trackGenerationStarted(type, false);
  return id;
}

/**
 * Sérialise, dans la transaction en cours, les créations d'un même type de job dans un même cours.
 * Sans verrou, deux transactions READ COMMITTED voient toutes deux « aucun job actif » et insèrent
 * chacune le leur : 4 clics simultanés avaient lancé 3 examens identiques (audit generation-ux du
 * 24/11). SQLite sérialise déjà les transactions (mutex par connexion). Le verrou tombe au COMMIT.
 */
async function lockJobCreation(type: JobType): Promise<void> {
  if (dbDriverName() === "postgres") await q.run(`SELECT pg_advisory_xact_lock(hashtext(?))`, `cortex:job:${currentUser()}:${currentCourse()}:${type}`);
}

/**
 * Création EXCLUSIVE (anti double-exécution) : re-vérifie le job actif du même
 * type DANS une transaction (le check `activeJob` des routes est un TOCTOU —
 * deux POST concurrents pouvaient spawner 2 workers). Renvoie le job existant
 * si un run du même type est déjà actif. `costCenti` : ce que CETTE création a
 * débité (0 pour un job existant réutilisé, le propriétaire ou sans facturation).
 */
export async function createJobExclusive(type: JobType, target?: string): Promise<{ id: number; existing: boolean; costCenti: number }> {
  await ensureJobsSchema();
  const activeSql = `SELECT id FROM jobs WHERE status IN ${ACTIVE_STATES} AND type = ? ORDER BY id DESC LIMIT 1`;
  const already = await q.get<{ id: number }>(activeSql, type);
  if (already) return { id: already.id, existing: true, costCenti: 0 };

  // POINT UNIQUE de la comptabilité de génération : UNE réservation atomique —
  // rafale, quota du jour, places en cours, solde — AVANT que le job n'existe.
  // Un refus ne laisse aucune ligne : rien à démarrer, rien qu'un second POST
  // puisse prendre pour un job « existant » et lancer sans débit. La référence
  // du débit est générée ici et portée par le job (colonne credit_ref) pour le
  // remboursement. `ingest` ne coûte rien. No-op sans garde-fou actif (dev €0).
  const user = currentUser();
  const course = currentCourse();
  // Cours en cours de suppression : rien ne démarre (le worker recréerait un schéma vide).
  const { isCourseDeleting } = await import("@/lib/course-deletion");
  if (await isCourseDeleting(user, course)) throw new ReservationRefused(409, userError("course_deleting_generation_refused"));
  let ref: string | null = null;
  let ingestRef: string | null = null;
  let costCenti = 0;
  if (type === "ingest") {
    // Import : gratuit, mais borné par jour et par compte (audit fuites B3) ; sa file est à part.
    const { reserveIngest } = await import("@/lib/billing/reserve");
    ingestRef = `ingest:${user}:${course}:${crypto.randomUUID()}`;
    let r: Awaited<ReturnType<typeof reserveIngest>>;
    try {
      r = await reserveIngest(ingestRef);
    } catch (e) {
      log("error", "jobs.reservation_failed", { message: e instanceof Error ? e.message.slice(0, 200) : String(e) });
      throw new ReservationRefused(503, userError("ingest_reservation_unavailable"));
    }
    if (!r.ok) throw new ReservationRefused(r.status, r);
  } else {
    const { reserveGeneration } = await import("@/lib/billing/reserve");
    ref = `job:${user}:${course}:${crypto.randomUUID()}`;
    let r: Awaited<ReturnType<typeof reserveGeneration>>;
    try {
      r = await reserveGeneration({ bucket: "gen", kind: type, costCenti: costForJob(type, target), ref, jobSlot: true });
    } catch (e) {
      // Erreur technique du store (pas un refus) : pas de génération gratuite sur erreur DB.
      // Détail (requête, chemin du store) dans les logs seulement — jamais à l'étudiant.
      const msg = e instanceof Error ? e.message.slice(0, 200) : String(e);
      log("error", "jobs.reservation_failed", { message: msg });
      throw new ReservationRefused(503, userError("billing_reservation_unavailable"));
    }
    if (!r.ok) throw new ReservationRefused(r.status, r);
    costCenti = r.costCenti;
  }

  // Insertion EXCLUSIVE : le job actif du même type est re-vérifié DANS la
  // transaction (deux POST concurrents pouvaient spawner 2 workers). Si un
  // autre job a été créé pendant la réservation, celle-ci est rendue.
  const res = await q.tx(async () => {
    await lockJobCreation(type);
    const active = await q.get<{ id: number }>(activeSql, type);
    if (active) return { id: active.id, existing: true };
    const id = await q.insert(
      `INSERT INTO jobs (type, target, status, current_step, progress, credit_ref, via) VALUES (?,?,'queued','En file…',0,?,?)`,
      type, target ?? null, ref, currentChannel(),
    );
    return { id, existing: false };
  });
  if (res.existing && ref) await releaseReservation(type, ref, user);
  if (res.existing && ingestRef) {
    const { releaseQuotaEvent } = await import("@/lib/billing/reserve");
    await releaseQuotaEvent(user, ingestRef);
  }
  trackGenerationStarted(type, res.existing);
  return { ...res, costCenti: res.existing ? 0 : costCenti };
}

/**
 * Insertion d'un job dont la réservation est déjà faite par l'appelant (aide en job,
 * lib/drill-job : le prix d'une aide réservé comme une aide, pas comme une génération). Le job actif
 * concurrent est re-vérifié dans la transaction ; s'il existe, l'appelant rend sa réservation.
 * `exclusive` : « all », un job actif du type à la fois ; « assistant », une aide d'assistant (MCP) à
 * la fois, celles de l'app à côté ; « none », chaque demande a son job (aides de l'app : une par
 * notion, par réponse, comme la route synchrone d'avant).
 */
export async function insertReservedJob(type: JobType, target: string, ref: string, exclusive: "all" | "assistant" | "none" = "all"): Promise<{ id: number; existing: boolean }> {
  await ensureJobsSchema();
  const res = await q.tx(async () => {
    await lockJobCreation(type);
    if (exclusive !== "none") {
      const rows = await q.all<{ id: number; target: string | null }>(`SELECT id, target FROM jobs WHERE status IN ${ACTIVE_STATES} AND type = ? ORDER BY id DESC`, type);
      const active = rows.find((r) => exclusive === "all" || !assistFromWeb(r.target));
      if (active) return { id: active.id, existing: true };
    }
    const id = await q.insert(
      `INSERT INTO jobs (type, target, status, current_step, progress, credit_ref, via) VALUES (?,?,'queued','En file…',0,?,?)`,
      type, target, ref, currentChannel(),
    );
    return { id, existing: false };
  });
  trackGenerationStarted(type, res.existing);
  return res;
}

/** Rend une réservation qui n'a finalement servi à rien (course perdue à l'insertion) : crédit, place en cours et génération du jour. */
async function releaseReservation(type: JobType, ref: string, user: string): Promise<void> {
  try {
    const { refundGeneration } = await import("@/lib/billing/credits");
    const { releaseJobSlot, releaseQuotaEvent } = await import("@/lib/billing/reserve");
    await refundGeneration(type, ref, user);
    await releaseJobSlot(user, ref);
    await releaseQuotaEvent(user, ref);
  } catch {
    reportFailure({ failure: "refund_failed", level: "error", code: "release_reservation", jobType: type });
  }
}

/**
 * REVENDIQUE le démarrage d'un job : un seul appelant obtient `true` (UPDATE
 * conditionnel). Sans cela, deux startWorker concurrents sur un même job en
 * file — deux POST qui reçoivent le même « existing », la pompe et une route —
 * lançaient deux workers : double coût pour un seul paiement. worker_id porte
 * dès lors ce démarrage (`run`, cf. newWorkerRun) ; une remise en file le remet à
 * NULL, ou à DEFERRED quand elle attend le conteneur suivant (lib/drain).
 * Le battement part d'ici : le PID, posé juste après le spawn, est inconnu des
 * autres conteneurs, qui prenaient pour mort un worker en train de charger.
 */
export async function claimJobStart(jobId: number, run = newWorkerRun()): Promise<boolean> {
  const now = nowStr();
  const r = await q.run(
    `UPDATE jobs SET worker_id = ?, heartbeat_at = ?, updated_at = ? WHERE id = ? AND status = 'queued' AND (worker_id IS NULL OR worker_id = '' OR worker_id IN ('${DEFERRED}', '${WAITING}'))`,
    run, now, now, jobId,
  );
  return r.changes === 1;
}

/**
 * Le conteneur où tourne ce process. Deux conteneurs partagent la base pendant un déploiement : un
 * PID ne se teste et ne se tue que sur le sien. Stable au redémarrage du serveur dans un même
 * déploiement (Railway) ou sur la même machine : les workers morts s'y voient à leur PID. Lu une
 * fois par process : le nom de machine d'un Mac change avec le réseau, ses workers seraient étrangers.
 */
export function workerHost(): string {
  const { CORTEX_WORKER_HOST, RAILWAY_DEPLOYMENT_ID, RAILWAY_REPLICA_ID } = process.env;
  return proc.__cortexWorkerHost ??= CORTEX_WORKER_HOST || [RAILWAY_DEPLOYMENT_ID, RAILWAY_REPLICA_ID || os.hostname()].filter(Boolean).join(":");
}
/** (tests) ce process joue un autre conteneur ; null : relu de l'environnement. */
export function setWorkerHostForTests(host: string | null): void {
  if (host) proc.__cortexWorkerHost = host; else delete proc.__cortexWorkerHost;
}

/** Identité d'UN démarrage de worker, « <conteneur>#<uuid> », gardée dans worker_id tant qu'il tient le job. */
export function newWorkerRun(): string {
  return `${workerHost()}#${crypto.randomUUID()}`;
}

/** Conteneur d'un worker_id ; null pour une ligne d'avant (« spawn », PID) ou sans worker. */
function hostOfRun(workerId: string | null): string | null {
  const at = workerId?.lastIndexOf("#") ?? -1;
  return at > 0 ? workerId!.slice(0, at) : null;
}

/** Le worker peut-il être jugé et arrêté d'ici, par son PID ? (ligne d'avant : supposé oui, comme avant) */
function runsHere(workerId: string | null): boolean {
  const host = hostOfRun(workerId);
  return host === null || host === workerHost();
}

type Guard = { sql: string; args: SqlParam[] };

/**
 * Ce process est le worker de ce job (un job par process, scripts/run-job.ts) ; absent côté serveur
 * web. Sur globalThis : une seule barrière, même si le module est chargé deux fois.
 */
const proc = globalThis as { __cortexOwnJob?: { id: number; run: string | null; closing: boolean }; __cortexWorkerHost?: string };

/** Déclare le job du process. `run` absent : worker lancé à la main ou par la version d'avant. */
export function bindWorkerRun(id: number, run: string | null): void {
  proc.__cortexOwnJob = { id, run, closing: false };
}
/** Le job dont ce process est le worker, ou null. */
export function ownJobId(): number | null {
  return proc.__cortexOwnJob?.id ?? null;
}
export function unbindWorkerRunForTests(): void { delete proc.__cortexOwnJob; }

/**
 * BARRIÈRE : le worker n'écrit que sur un job qu'il tient encore, ni annulé, ni remis en file, ni
 * repris par un autre. Une fois sa propre fin en cours d'écriture (`closing`), l'état terminal est
 * le sien. Vide pour tout autre process.
 */
function ownerGuard(id: number): Guard {
  const own = proc.__cortexOwnJob;
  if (own?.id !== id) return { sql: "", args: [] };
  const states = own.closing ? "status <> 'canceled'" : `status IN ${ACTIVE_STATES}`;
  return own.run ? { sql: ` AND worker_id = ? AND ${states}`, args: [own.run] } : { sql: ` AND ${states}`, args: [] };
}

/** Schéma du cours disparu (cours ou compte supprimé depuis un autre conteneur) : plus rien à tenir. */
function tenantGone(e: unknown): boolean {
  const err = e as { code?: string; message?: string } | null;
  return err?.code === "42P01" || err?.code === "3F000" || /no such table/.test(err?.message ?? "");
}

/** Le worker tient-il encore son job ? Toujours vrai pour un process qui n'en est pas le worker. */
export async function ownsJob(id: number): Promise<boolean> {
  if (proc.__cortexOwnJob?.id !== id) return true;
  const g = ownerGuard(id);
  try {
    return !!(await q.get<{ id: number }>(`SELECT id FROM jobs WHERE id = ?${g.sql}`, id, ...g.args));
  } catch (e) {
    if (tenantGone(e)) return false;
    throw e;
  }
}

/**
 * DÉFENSE EN PROFONDEUR CÔTÉ WORKER : le cours reçu en argument doit encore
 * appartenir à l'utilisateur du job (cours supprimé ou transféré entre la
 * réservation et l'exécution). Sinon le job passe en erreur SANS remboursement
 * (la réservation était légitime au moment du paiement) et rien n'est généré.
 * Renvoie true si le worker peut continuer.
 */
export async function assertJobCourseOwned(jobId: number, course: string): Promise<boolean> {
  const { ensureCoursesLoaded, ownsCourse, courseExists } = await import("@/lib/courses");
  const { isCourseDeleting } = await import("@/lib/course-deletion");
  await ensureCoursesLoaded();
  const user = currentUser();
  if (ownsCourse(user, course) && !(await isCourseDeleting(user, course))) return true;
  const msg = `Cours « ${course} » inaccessible pour ce compte (supprimé ou transféré), génération annulée.`;
  // Cours SUPPRIMÉ (ou en suppression) : n'écrire nulle part — toute requête
  // sur le tenant recréerait un schéma vide. Transféré à un autre compte : on
  // marque le job en erreur dans le tenant qui existe encore.
  if (!courseExists(course) || (await isCourseDeleting(user, course))) {
    console.error(`[jobs] ${msg}`);
    return false;
  }
  try {
    await setJob(jobId, { status: "error", error: msg, errorInfo: userError("job_course_unavailable") });
    await logJob(jobId, msg);
  } catch { /* la base du cours peut avoir disparu avec lui */ }
  return false;
}

/** Refus de réservation (solde, quota, places) — la route le rend tel quel (402/429). */
export class ReservationRefused extends UserFacingError {
  constructor(status: number, error: UserError) {
    super(error, status);
    this.name = "ReservationRefused";
  }
}

/**
 * Coût en centièmes d'un job, PROPORTIONNEL à sa taille quand la route en
 * expose une (composeur) : un prix fixe pour une taille libre permettait de
 * demander 40 QCM ou 12 exercices pour le prix d'un mock standard.
 *  - qcm : 1 unité = le mock standard (20 QCM + 3 ouvertes, une ouverte
 *    comptant double → 26 équivalents) ; au-delà, une unité par tranche ;
 *  - exam : 8 exercices inclus, puis chaque tranche de 4 au prix de 4 exercices de la base (la
 *    moitié du tarif, arrondie au crédit supérieur) : depuis Opus 5.5, un exercice coûte autant
 *    au-delà de 8 qu'en deçà ; « 1 crédit par tranche » datait d'un examen à 6 crédits.
 * Sans target (défauts du moteur) = tarif de base ; CREDITS_COST_JSON reste la base.
 */
const QCM_UNIT_EQUIV = 20 + 2 * 3;
export function costForJob(type: JobType, target?: string | null): number {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { creditCost, CENTI } = require("@/lib/billing/credits") as typeof import("@/lib/billing/credits");
  // Préparation d'une feuille (méthode B16) : au tarif de la préparation de cours (D9 les range
  // ensemble), sans nouvelle ligne dans la grille des prix.
  const base = creditCost(type === "series" ? "prepare" : type);
  let t: Record<string, unknown> = {};
  try { t = target ? JSON.parse(target) : {}; } catch { /* target texte simple */ }
  if (type === "qcm") {
    const count = typeof t.count === "number" ? t.count : 20;
    const open = typeof t.openCount === "number" ? t.openCount : 3;
    const units = Math.max(1, Math.ceil((count + 2 * open) / QCM_UNIT_EQUIV));
    return base * units;
  }
  if (type === "exam") {
    const count = typeof t.count === "number" ? t.count : 0;
    const perFour = CENTI * Math.ceil(base / 2 / CENTI);
    return count > 8 ? base + perFour * Math.ceil((count - 8) / 4) : base;
  }
  return base;
}

/**
 * Composition QCM couverte par `paidCenti` (audit fuites I4) : un job « exam »
 * qui tombe sur un format QCM (format changé après le devis, ancien job) ne
 * produit pas plus que son prix — au moins une unité, les ouvertes gardées
 * d'abord (elles portent le format), puis autant de QCM que la place le permet.
 */
export function qcmCompositionFor(paidCenti: number, count: number, open: number): { count: number; open: number } {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { creditCost } = require("@/lib/billing/credits") as typeof import("@/lib/billing/credits");
  const unit = creditCost("qcm");
  if (!(unit > 0)) return { count, open };
  const max = Math.max(1, Math.floor(paidCenti / unit)) * QCM_UNIT_EQUIV;
  if (count + 2 * open <= max) return { count, open };
  const o = Math.min(open, Math.floor((max - 1) / 2));
  return { count: Math.max(1, Math.min(count, max - 2 * o)), open: o };
}

// ─────────────── Checkpointing durable ───────────────
// Un job long persiste sa progression PAR UNITÉ (lot/thème/question) en DB :
// après un crash/redémarrage, la reprise repart du dernier point, sans doublon.

/** Faux : rien n'a été écrit, ce worker ne tient plus le job (ownerGuard). */
export async function saveJobCheckpoint(id: number, data: unknown): Promise<boolean> {
  const g = ownerGuard(id);
  const r = await q.run(`UPDATE jobs SET checkpoint_json = ?, updated_at = ? WHERE id = ?${g.sql}`,
    data === null || data === undefined ? null : JSON.stringify(data), nowStr(), id, ...g.args);
  return r.changes === 1;
}

export async function loadJobCheckpoint<T>(id: number): Promise<T | null> {
  const r = await q.get<{ checkpoint_json: string | null }>(`SELECT checkpoint_json FROM jobs WHERE id = ?`, id);
  if (!r?.checkpoint_json) return null;
  try { return JSON.parse(r.checkpoint_json) as T; } catch { return null; }
}

/** Le point de reprise d'un job, sous la forme que lisent les générateurs (lib/qcm-checkpoint). */
export function jobCheckpointStore(id: number): { load(): Promise<unknown>; save(data: unknown): Promise<void> } {
  return { load: () => loadJobCheckpoint<unknown>(id), save: async (data) => { await saveJobCheckpoint(id, data); } };
}

/** Départ d'une tentative (scripts/run-job.ts, à chaque démarrage du worker, reprise comprise) : la durée lue par la console santé. */
export async function markJobStarted(id: number): Promise<void> {
  await ensureJobsSchema();
  const g = ownerGuard(id);
  await q.run(`UPDATE jobs SET started_at = ? WHERE id = ?${g.sql}`, nowStr(), id, ...g.args);
}

/**
 * Battement de cœur du worker (posé toutes les ~30 s, cf. scripts/run-job.ts). Faux : le job n'est
 * plus à lui (annulé ou clos ailleurs, remis en file, repris par un autre worker), il doit s'arrêter.
 */
export async function heartbeatJob(id: number): Promise<boolean> {
  const g = ownerGuard(id);
  const own = proc.__cortexOwnJob;
  const run = own?.id === id ? own.run : null;
  if (run) {
    try {
      const r = await q.run(`UPDATE jobs SET heartbeat_at = ? WHERE id = ?${g.sql}`, nowStr(), id, ...g.args);
      if (r.changes === 0 && !own?.closing) return false;
    } catch (e) {
      if (tenantGone(e)) return false;
      throw e;
    }
  } else {
    await q.run(`UPDATE jobs SET heartbeat_at = ?, worker_id = ? WHERE id = ?`, nowStr(), `${process.pid}`, id);
  }
  const { heartbeatQueuedJob } = await import("@/lib/job-queue");
  await heartbeatQueuedJob(currentUser(), currentCourse(), id);
  return true;
}

const TERMINAL_STATES: readonly JobStatus[] = ["done", "error", "canceled"];

/**
 * L'étape lisible de chaque phrase écrite par le worker (lib/job-stage). Un suivi par job, dans
 * le process qui l'écrit : il garde l'étape et le compteur d'une phrase à l'autre. La promesse
 * est mise en cache tout de suite, pour que des étapes émises sans await gardent leur ordre.
 */
const stageTrackers = new Map<number, Promise<((step: string) => StageInfo | null) | null>>();
async function stageOf(id: number, step: string): Promise<StageInfo | null> {
  let tracker = stageTrackers.get(id);
  if (!tracker) {
    // Le process web n'écrit que des étapes de service (annulation, reprise) : borne la mémoire.
    if (stageTrackers.size > 200) stageTrackers.clear();
    tracker = q.get<{ type: string }>(`SELECT type FROM jobs WHERE id = ?`, id).then((r) => (r ? stageTracker(r.type, genLightEnabled()) : null)).catch(() => null);
    stageTrackers.set(id, tracker);
  }
  const track = await tracker;
  return track ? track(step) : null;
}

/**
 * Écrit sur un job. Rend faux si rien n'a été écrit : job déjà terminé autrement, plus tenu par ce
 * worker (ownerGuard), ou `guard` de l'appelant non remplie ; l'appelant ne rembourse ni ne livre alors rien.
 */
export async function setJob(id: number, fields: Partial<{ status: JobStatus; currentStep: string; progress: number; resultPath: string; resultId: number; ordered: number; error: string; pid: number; errorInfo: JobError; stepInfo: JobStepInfo | null; workerId: null }>, guard: Guard = { sql: "", args: [] }): Promise<boolean> {
  const map: Record<string, string> = { workerId: "worker_id", status: "status", currentStep: "current_step", progress: "progress", resultPath: "result_path", resultId: "result_id", ordered: "ordered", error: "error", pid: "pid", errorInfo: "error_json", stepInfo: "step_json" };
  // Une étape écrite sans sa forme sans langue prend son étape lisible (lib/job-stage), sinon
  // efface la précédente : elle ne la décrit plus.
  const fieldsWithStep = fields.currentStep !== undefined && !("stepInfo" in fields) ? { ...fields, stepInfo: await stageOf(id, fields.currentStep) } : fields;
  const sets: string[] = [];
  const vals: (string | number | null)[] = [];
  for (const [k, v] of Object.entries(fieldsWithStep)) {
    if (v === undefined) continue;
    sets.push(`${map[k]} = ?`);
    vals.push(v !== null && typeof v === "object" ? JSON.stringify(v) : v);
  }
  if (!sets.length) return false;
  sets.push(`updated_at = ?`);
  vals.push(nowStr());
  // Un job TERMINÉ ne se rouvre pas : les étapes des générations ne sont pas toujours
  // attendues (onStep appelé sans await), et une progression arrivée en retard écrasait
  // « done, 100 % » (préparation affichée finie à 98 %, 27/10/2026). Un état terminal ne se
  // réécrit que par lui-même (sa phrase, son résultat) : un « done » tardif n'écrase pas « canceled ».
  const finishing = !!fields.status && TERMINAL_STATES.includes(fields.status);
  const open = `status NOT IN (${TERMINAL_STATES.map((st) => `'${st}'`).join(", ")})`;
  const g = ownerGuard(id); // lue avant `closing` : la fin s'écrit sur un job encore actif (ou déjà clos par nous)
  if (finishing && proc.__cortexOwnJob?.id === id) proc.__cortexOwnJob.closing = true;
  const r = await q.run(
    `UPDATE jobs SET ${sets.join(", ")} WHERE id = ?${finishing ? ` AND (${open} OR status = ?)` : ` AND ${open}`}${g.sql}${guard.sql}`,
    ...vals, id, ...(finishing ? [fields.status!] : []), ...g.args, ...guard.args,
  );
  if (r.changes === 0) return false;
  // État terminal : la place « génération en cours » du compte est libérée, et celle de l'instance.
  if (finishing) {
    stageTrackers.delete(id);
    const { releaseJob } = await import("@/lib/job-queue");
    await releaseJob(currentUser(), currentCourse(), id);
    try {
      const row = await q.get<{ credit_ref: string | null }>(`SELECT credit_ref FROM jobs WHERE id = ?`, id);
      if (row?.credit_ref) {
        const { releaseJobSlot } = await import("@/lib/billing/reserve");
        await releaseJobSlot(currentUser(), row.credit_ref);
      }
    } catch { /* best-effort */ }
  }
  // Métriques : durée d'un job à son état terminal.
  if (fields.status && ["done", "error", "canceled"].includes(fields.status)) {
    try {
      const j = await q.get<{ type: string; created_at: string }>(`SELECT type, created_at FROM jobs WHERE id = ?`, id);
      if (j) {
        inc("cortex_jobs_total", { type: j.type, status: fields.status });
        // Lu à part : une base d'avant la colonne (job créé avant le déploiement) ne doit pas sauter les métriques.
        const via = await q.get<{ via: string | null }>(`SELECT via FROM jobs WHERE id = ?`, id).catch(() => null);
        trackGenerationCompleted(j.type, fields.status, via?.via ?? null);
        const ms = Date.now() - new Date(j.created_at + "Z").getTime();
        if (Number.isFinite(ms) && ms >= 0) observe("cortex_job_duration_ms", ms, { type: j.type });
      }
      // Premier examen blanc RÉUSSI de ce cours (qcm ou composé) : pas de colonne user_id sur
      // `jobs` (table scopée au cours courant) → « premier » s'entend par cours, pas par compte.
      if (fields.status === "done" && j && MOCK_EXAM_JOB_TYPES.includes(j.type as JobType)) {
        const prior = await q.get<{ n: number }>(`SELECT COUNT(*) AS n FROM jobs WHERE type = ? AND status = 'done' AND id != ?`, j.type, id);
        if ((prior?.n ?? 0) === 0) void trackLoopsEvent({ userId: currentUser() }, "first_mock_exam", { type: j.type }).catch(() => {});
      }
    } catch { /* métrique best-effort */ }
  }
  return true;
}

export async function logJob(id: number, msg: string): Promise<void> {
  // Transactionnel : les onStep sont émis sans await (fire-and-forget) —
  // sans tx, deux logJob concurrents relisaient le même tableau et s'écrasaient
  // mutuellement (entrées perdues, cf. race read-modify-write historique).
  // En Postgres (READ COMMITTED) la transaction ne suffit pas : sans verrou de
  // ligne, deux écritures relisent le même tableau et l'une efface l'autre
  // (job 8 de CS-290 : la moitié des étapes perdues, dont la cause d'un échec).
  const lock = dbDriverName() === "postgres" ? " FOR UPDATE" : "";
  await q.tx(async () => {
    const row = await q.get<{ log_json: string }>(`SELECT log_json FROM jobs WHERE id = ?${lock}`, id);
    let arr: { t: string; msg: string }[] = [];
    try { arr = JSON.parse(row?.log_json ?? "[]"); } catch {}
    arr.push({ t: new Date().toISOString(), msg });
    if (arr.length > 60) arr = arr.slice(-60);
    const g = ownerGuard(id);
    await q.run(`UPDATE jobs SET log_json = ?, updated_at = ? WHERE id = ?${g.sql}`, JSON.stringify(arr), nowStr(), id, ...g.args);
  });
}

/** Helper combiné : met à jour étape+progress et logue. */
export async function reportJob(id: number, step: string, progress: number, status?: JobStatus): Promise<void> {
  await setJob(id, { currentStep: step, progress, ...(status ? { status } : {}) });
  await logJob(id, step);
}

/** Le rapport par fichier de la dernière ingestion du cours courant (job d'ingestion ou de préparation), ou null. */
export async function lastIngestReport(): Promise<IngestReport | null> {
  await ensureJobsSchema();
  const row = await q.get<{ report_json: string }>(`SELECT report_json FROM jobs WHERE report_json IS NOT NULL ORDER BY id DESC LIMIT 1`);
  try { return row ? (JSON.parse(row.report_json) as IngestReport) : null; } catch { return null; }
}

/** Range le rapport par fichier d'une ingestion sur son job (lu par l'interface et par MCP). */
export async function setJobReport(id: number, report: IngestReport): Promise<void> {
  await ensureJobsSchema();
  const g = ownerGuard(id);
  await q.run(`UPDATE jobs SET report_json = ?, updated_at = ? WHERE id = ?${g.sql}`, JSON.stringify(report), nowStr(), id, ...g.args);
}

type JobRow = {
  id: number; type: JobType; target: string | null; status: JobStatus; current_step: string | null;
  progress: number; result_path: string | null; result_id: number | null; error: string | null;
  log_json: string | null; report_json: string | null; pid: number | null; created_at: string; updated_at: string;
  error_json?: string | null; step_json?: string | null;
};

function parsed<T>(json: string | null | undefined): T | null {
  try { return json ? (JSON.parse(json) as T) : null; } catch { return null; }
}

function rowToJob(r: JobRow): Job {
  let log: { t: string; msg: string }[] = [];
  try { log = JSON.parse(r.log_json ?? "[]"); } catch {}
  let report: IngestReport | null = null;
  try { report = r.report_json ? JSON.parse(r.report_json) : null; } catch {}
  return {
    id: r.id, type: r.type, target: r.target, status: r.status, currentStep: r.current_step,
    progress: r.progress, resultPath: r.result_path, resultId: r.result_id, error: r.error,
    errorInfo: parsed<JobError>(r.error_json), stepInfo: parsed<JobStepInfo>(r.step_json),
    log, report, pid: r.pid, createdAt: r.created_at, updatedAt: r.updated_at,
  };
}

/** Le process `pid` est-il encore vivant ? (signal 0 = test d'existence, ne tue rien). */
function isPidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (e: unknown) { return (e as NodeJS.ErrnoException)?.code === "EPERM"; }
}

/** La référence de débit a été émise pour ce compte et ce cours (createJobExclusive : job:<user>:<course>:<uuid>). */
function refIssuedTo(ref: string | null, user: string, course: string): boolean {
  const prefix = `job:${user}:${course}:`;
  return !!ref && ref.startsWith(prefix) && !ref.slice(prefix.length).includes(":");
}

const ACTIVE_STATES = "('queued','running','verifying','compiling')";
/**
 * worker_id d'un job en file qui attend le conteneur suivant : créé ou repris pendant un arrêt
 * gracieux, ou remis en file à son échéance. Sa réservation de crédits a déjà eu lieu ; la pompe le
 * démarre au prochain boot, et la réconciliation ne le prend pas pour un spawn raté.
 */
const DEFERRED = "deferred";
/**
 * worker_id d'un job en file qui attend une place de l'instance (lib/job-queue, MAX_GLOBAL_JOBS) :
 * sa réservation est faite, la distribution le démarre à son tour. Pas un spawn raté non plus.
 */
const WAITING = "waiting";
const DEFERRED_MSG = "Mise à jour du serveur : le job démarre dans quelques minutes.";
const HANDOFF_MSG = "Mise à jour du serveur : reprise automatique dans quelques minutes, progression conservée.";
const ZOMBIE_MSG = "Worker interrompu (process arrêté), la génération ne tournait plus. Relance.";
/**
 * worker_id d'un job retiré à son worker par une annulation qui livre (cancelJob) : la barrière se
 * ferme avant le décompte des questions, et ce n'est pas un job à redémarrer.
 */
const CANCELING = "canceling";
/**
 * Un worker vivant qui n'a plus de heartbeat depuis ce délai est considéré bloqué. Même délai pour
 * un worker d'un AUTRE conteneur, jugé à son seul battement : muet, il peut encore travailler.
 */
const STALL_MS = 15 * 60_000;
/**
 * Avec un volume attaché, Railway ne démarre un conteneur qu'après l'arrêt du précédent : aucun autre
 * ne peut être vivant, un worker étranger muet est mort. Sans volume, deux conteneurs se chevauchent.
 */
const foreignLimitMs = () => (process.env.RAILWAY_VOLUME_MOUNT_PATH ? HEARTBEAT_FRESH_MS : STALL_MS);
/**
 * Un battement plus récent que ce délai vaut preuve de vie, même si le PID est
 * absent d'ici (battement toutes les 30 s ; marge pour un appel synchrone,
 * pdftoppm jusqu'à 60 s, qui retient la boucle d'événements).
 */
const HEARTBEAT_FRESH_MS = 5 * 60_000;
/** Sans PID, ou sans premier battement, au-delà de ce délai : le worker n'a jamais démarré. */
const SPAWN_MS = 120_000;

/**
 * ZÉRO JOB ZOMBIE, ZÉRO RUN PERDU : réconcilie les jobs « actifs » dont le worker
 * n'est plus vivant. Un battement de cœur de moins de HEARTBEAT_FRESH_MS prime sur
 * tout le reste : le worker vit, peut-être sur un autre conteneur. Sinon, un job est
 * zombie si (a) son PID est enregistré mais le process est mort,
 * (b) il est resté sans PID au-delà d'un délai franc (le worker n'a jamais démarré), ou
 * (c) son PID est « vivant » mais son heartbeat (posé toutes les 30 s par le worker) date de
 * plus de STALL_MS — worker suspendu, ou PID recyclé par l'OS.
 * Un worker d'un autre conteneur (worker_id) n'a pas de PID ici : il est zombie au bout de foreignLimitMs
 * sans battement (conteneur tué brutalement ; un arrêt gracieux, lui, remet ses jobs en file).
 *
 * Deux conteneurs réconcilient en même temps : chaque décision s'écrit SEULEMENT si la ligne n'a pas
 * bougé depuis sa lecture. Un seul remet en file ou conclut à l'échec, et lui seul journalise et rembourse.
 *
 * Un zombie n'est plus condamné — tant que attempts < max_attempts il est RE-MIS EN
 * FILE (checkpoint conservé → la reprise repart du dernier lot, sans doublon) ; la pompe
 * (pumpQueuedJobs, appelée par instrumentation + polling) relance alors un worker. Au-delà
 * du budget de tentatives → 'error' (bouton réessayer).
 */
export async function reconcileStaleJobs(): Promise<number> {
  await ensureJobsSchema();
  const rows = await q.all<{ id: number; type: string; status: string; pid: number | null; created_at: string; updated_at: string; heartbeat_at: string | null; attempts: number; max_attempts: number; credit_ref: string | null; worker_id: string | null }>(
    `SELECT id, type, status, pid, created_at, updated_at, heartbeat_at, attempts, max_attempts, credit_ref, worker_id FROM jobs WHERE status IN ${ACTIVE_STATES}`,
  );
  let fixed = 0;
  for (const r of rows) {
    let zombie = false;
    const hbAge = r.heartbeat_at ? Date.now() - new Date(r.heartbeat_at + "Z").getTime() : NaN;
    // Battement récent : le worker vit, OÙ QU'IL TOURNE — son PID n'a de sens que
    // sur son propre conteneur (déploiement sans volume, second réplica).
    // Sans PID, ce battement est celui de la revendication (claimJobStart) : jugé plus bas, sur SPAWN_MS.
    if (r.pid && Number.isFinite(hbAge) && hbAge <= HEARTBEAT_FRESH_MS) continue;
    const ageMs = Date.now() - new Date((r.updated_at || r.created_at) + "Z").getTime();
    if (r.pid) {
      if (!runsHere(r.worker_id)) zombie = (Number.isFinite(hbAge) ? hbAge : ageMs) > foreignLimitMs();
      // Lancé par un conteneur de la version d'avant (revendication sans battement) : il charge peut-être encore.
      else if (r.status === "queued" && !r.heartbeat_at && ageMs <= SPAWN_MS) continue;
      else if (!isPidAlive(r.pid)) zombie = true; // worker mort (ou ailleurs, mais muet depuis HEARTBEAT_FRESH_MS)
      else if (r.heartbeat_at) {
        // PID « vivant » mais plus aucun battement : worker suspendu ou PID recyclé.
        if (Number.isFinite(hbAge) && hbAge > STALL_MS) zombie = true;
      }
    } else if (r.status === "queued" && (r.worker_id === DEFERRED || r.worker_id === WAITING)) {
      // Différé par un arrêt gracieux, ou en file d'attente de l'instance : ce n'est pas un spawn raté.
      continue;
    } else {
      // sans PID : le worker n'a jamais démarré → zombie si plus vieux que 120 s (startWorker persiste
      // le PID immédiatement après le spawn ; 2 min sans PID = spawn échoué).
      const quietMs = Number.isFinite(hbAge) ? Math.min(ageMs, hbAge) : ageMs;
      if (Number.isFinite(quietMs) && quietMs > SPAWN_MS) zombie = true;
    }
    if (!zombie) continue;
    const unchanged: Guard = {
      sql: ` AND status = ? AND pid IS NOT DISTINCT FROM ? AND worker_id IS NOT DISTINCT FROM ? AND heartbeat_at IS NOT DISTINCT FROM ? AND updated_at IS NOT DISTINCT FROM ?`,
      args: [r.status, r.pid, r.worker_id, r.heartbeat_at, r.updated_at],
    };
    const attempts = r.attempts ?? 0;
    const maxAttempts = r.max_attempts ?? 2;
    // Jamais démarré (aucun PID, aucune tentative) : on ne le remet PAS en file —
    // la pompe lancerait un worker sans garantie que la réservation de crédits a
    // eu lieu (spawn échoué, ou réservation impossible dont la mise en erreur a
    // elle-même échoué). Erreur, remboursé si rien n'a coûté ; l'utilisateur relance.
    const neverStarted = !r.pid && attempts === 0;
    // Le propriétaire n'a aucune réservation débitée (reserveGeneration ne l'écrit
    // pas) : même exemption, même critère que la garde centrale du LLM — pour un
    // job dont la référence a été émise à SON nom (base partagée entre comptes).
    const reservationValid = r.type === "ingest"
      || (refIssuedTo(r.credit_ref, currentUser(), currentCourse()) && await (await import("@/lib/billing/owner")).isOwner())
      || await (await import("@/lib/llm/authorization")).reservationExists(r.credit_ref);
    if (attempts < maxAttempts && !neverStarted && reservationValid) {
      const msg = `Worker interrompu, reprise automatique (tentative ${attempts + 1}/${maxAttempts}), progression conservée.`;
      const stepInfo: JobStepInfo = { key: "resumed", attempt: attempts + 1, max: maxAttempts };
      const taken = await q.run(
        `UPDATE jobs SET status = 'queued', pid = NULL, heartbeat_at = NULL, worker_id = NULL, attempts = ?, current_step = ?, step_json = ?, updated_at = ? WHERE id = ?${unchanged.sql}`,
        attempts + 1, msg, JSON.stringify(stepInfo), nowStr(), r.id, ...unchanged.args,
      );
      if (taken.changes !== 1) continue; // un autre conteneur a conclu, ou le worker vient de donner signe de vie
      fixed++;
      await logJob(r.id, msg);
      const { requeueJob } = await import("@/lib/job-queue");
      await requeueJob(currentUser(), currentCourse(), r.id);
    } else {
      const error = reservationValid ? ZOMBIE_MSG : "Reprise annulée : la réservation de crédits est absente ou n’est plus valide.";
      const code = reservationValid ? "job_worker_lost" : "job_reservation_invalid";
      // worker_id vidé : un worker muet qui se réveille ne tient plus ce job (ownerGuard).
      if (!(await setJob(r.id, { status: "error", error, errorInfo: userError(code), workerId: null }, unchanged))) continue;
      fixed++;
      await logJob(r.id, error);
      // Échec définitif hors du worker (celui-ci est mort sans passer par
      // fail()) → c'est ICI qu'il faut rendre les crédits : rien n'a été livré.
      const back = await refundJobCredits({ id: r.id, type: r.type as JobType }, "failed");
      // Le worker est mort sans passer par fail() : personne d'autre ne le signalera.
      void reportFailure({ failure: "job_abandoned", level: "error", code, jobType: r.type, jobId: r.id, extra: { credits_back: back > 0 ? "yes" : "no" } });
    }
  }
  return fixed;
}

/**
 * POMPE DE REPRISE : relance un worker pour les jobs re-mis en file par la
 * réconciliation (queued, sans PID, pas tout frais). Appelée au boot + périodiquement
 * (instrumentation.ts) et par le polling des routes jobs — PAS par reconcileStaleJobs
 * (les tests de réconciliation ne doivent pas spawner de vrais workers).
 */
export async function pumpQueuedJobs(): Promise<number> {
  await ensureJobsSchema();
  if (isDraining()) return 0; // arrêt gracieux : c'est le conteneur suivant qui reprend
  const rows = await q.all<{ id: number; updated_at: string; created_at: string; worker_id: string | null }>(
    `SELECT id, updated_at, created_at, worker_id FROM jobs WHERE status = 'queued' AND pid IS NULL AND (attempts > 0 OR worker_id IN ('${DEFERRED}', '${WAITING}'))`,
  );
  let started = 0;
  for (const r of rows) {
    const ageMs = Date.now() - new Date((r.updated_at || r.created_at) + "Z").getTime();
    // Laisse le spawn initial se poser ; un job différé, lui, n'attend plus que nous.
    if (r.worker_id !== DEFERRED && r.worker_id !== WAITING && (!Number.isFinite(ageMs) || ageMs < 5_000)) continue;
    await startWorker(r.id);
    started++;
  }
  return started;
}

export async function getJob(id: number): Promise<Job | null> {
  await ensureJobsSchema();
  await reconcileStaleJobs();
  const r = await q.get<JobRow>(`SELECT * FROM jobs WHERE id = ?`, id);
  return r ? rowToJob(r) : null;
}

export async function listJobs(limit = 10): Promise<Job[]> {
  await ensureJobsSchema();
  await reconcileStaleJobs();
  return (await q.all<JobRow>(`SELECT * FROM jobs ORDER BY id DESC LIMIT ?`, limit)).map(rowToJob);
}

/** Relance un job échoué/annulé : recrée un job de MÊME type+target et redémarre un worker.
 * Exclusif : si un job du même type est déjà actif, on le renvoie au lieu d'en empiler un 2ᵉ. */
export async function retryJob(id: number, course?: string): Promise<Job | null> {
  const old = await getJob(id);
  if (!old) return null;
  // Un drill se redemande par le connecteur, avec un nouveau devis (son tarif est celui d'une aide).
  if (ASSIST_JOB_TYPES.includes(old.type)) return old;
  const { id: newId, existing } = await createJobExclusive(old.type, old.target ?? undefined);
  if (!existing) await startWorker(newId, course);
  return await getJob(newId);
}

/**
 * Lance le worker DÉTACHÉ : il survit à la requête HTTP et au rechargement de page.
 * Le `course` est passé en argv ET en env (CORTEX_COURSE) → le worker ouvre la BONNE DB.
 */
export async function startWorker(jobId: number, course?: string): Promise<void> {
  const started = trackStart(); // un arrêt gracieux attend ce démarrage (lib/drain)
  try { await startTracked(jobId, course); } finally { started(); }
}

async function startTracked(jobId: number, course?: string): Promise<void> {
  const cwd = process.cwd();
  const c = course ?? currentCourse();
  // Arrêt gracieux en cours (lib/drain) : ce conteneur ne prend plus de job. La réservation est
  // faite, le job reste en file, différé : le conteneur suivant le démarre à son boot.
  if (isDraining()) {
    await q.run(
      `UPDATE jobs SET worker_id = '${DEFERRED}', current_step = ?, step_json = NULL, updated_at = ? WHERE id = ? AND status = 'queued' AND pid IS NULL AND (worker_id IS NULL OR worker_id = '' OR worker_id = '${WAITING}')`,
      DEFERRED_MSG, nowStr(), jobId,
    );
    return;
  }
  // PLAFOND DE L'INSTANCE (lib/job-queue) : sans place libre, ou s'il n'est pas en tête de file,
  // le job attend son tour, en file. Il est démarré par la distribution quand une place se libère.
  // Les imports ont leur propre file (audit fuites B3) : ils ne prennent jamais la place d'une génération.
  const { admitJob, dispatchQueue, poolOfJobType, releaseJob, requeueJob } = await import("@/lib/job-queue");
  const jobType = (await q.get<{ type: string }>(`SELECT type FROM jobs WHERE id = ?`, jobId))?.type ?? "";
  const pool = poolOfJobType(jobType);
  const admission = await admitJob(currentUser(), c, jobId, pool);
  if (!admission.admitted) {
    const what = pool === "ingest" ? "ton import démarre" : pool === "assist" ? "ta demande démarre" : "ta génération démarre";
    const stepInfo: JobStepInfo = { key: "waiting", position: admission.position, ingest: pool === "ingest", ...(pool === "assist" ? { assist: true } : {}), ...(admission.own ? { own: true } : {}) };
    // Une place par compte dans les files des imports et des aides : attendre son PROPRE job n'est pas
    // « le serveur à pleine charge » (vu en prod le 22/11 : une correction derrière un drill du compte).
    const fr = admission.own
      ? (pool === "ingest" ? "En file : ton autre import est en cours, celui-ci démarre juste après." : "En file : ton autre aide (exercice ou correction) s'écrit, celle-ci démarre juste après, en général d'ici 1 à 2 minutes.")
      : `En file d'attente (position ${admission.position}) : le serveur est à pleine charge, ${what} dès qu'une place se libère.`;
    await q.run(
      `UPDATE jobs SET worker_id = '${WAITING}', current_step = ?, step_json = ?, updated_at = ? WHERE id = ? AND status = 'queued' AND pid IS NULL AND (worker_id IS NULL OR worker_id IN ('', '${DEFERRED}', '${WAITING}'))`,
      fr,
      JSON.stringify(stepInfo), nowStr(), jobId,
    );
    return;
  }
  // Un seul démarrage par job en file (cf. claimJobStart) : ni un job terminé,
  // ni un job déjà pris par un autre appelant ne lance de worker.
  const run = newWorkerRun();
  if (!(await claimJobStart(jobId, run))) {
    // Admis mais pas démarré : sans autre appelant qui le lance (job terminé ou disparu), la place
    // qu'il vient de prendre est rendue. Un job actif garde la sienne : c'est celle de son worker.
    const row = await q.get<{ status: string }>(`SELECT status FROM jobs WHERE id = ?`, jobId);
    if (!row || !ACTIVE_STATES.includes(`'${row.status}'`)) await releaseJob(currentUser(), c, jobId);
    return;
  }
  // Le signal d'arrêt a pu tomber pendant l'admission et la revendication : rendu à la file, différé,
  // sans tentative ni remboursement. D'ici au suivi du worker, plus aucune attente.
  if (isDraining()) {
    const back = await q.run(
      `UPDATE jobs SET worker_id = '${DEFERRED}', heartbeat_at = NULL, current_step = ?, step_json = NULL, updated_at = ? WHERE id = ? AND status = 'queued' AND worker_id = ?`,
      DEFERRED_MSG, nowStr(), jobId, run,
    );
    if (back.changes === 1) await requeueJob(currentUser(), c, jobId);
    return;
  }
  const tsxLocal = path.join(cwd, "node_modules", ".bin", "tsx");
  const useLocal = fs.existsSync(tsxLocal);
  const bin = useLocal ? tsxLocal : "npx";
  const tail = ["scripts/run-job.ts", String(jobId), c, run];
  const args = useLocal ? tail : ["tsx", ...tail];
  // CORTEX_USER : le worker détaché doit hériter du TENANT de l'appelant
  // (contexte requête = user connecté ; pompe/sweep = user du tenant balayé),
  // sinon en Postgres multi-user il écrirait dans le tenant « owner ».
  // CORTEX_JOB_TYPE : un drill démarre sans rapatrier les fichiers du cours (scripts/run-job.ts).
  const env = { ...process.env, CORTEX_COURSE: c, CORTEX_USER: currentUser(), CORTEX_JOB_TYPE: jobType, CORTEX_WORKER_HOST: workerHost() };
  const child = spawn(bin, args, { cwd, detached: true, stdio: "ignore", env });
  // Suivi jusqu'à sa sortie : un arrêt gracieux attend ce worker (lib/drain).
  const tracked: Omit<JobWorker, "pid"> = { jobId, user: env.CORTEX_USER, course: c, run };
  trackWorker(child, tracked);
  // Sa place se libère à sa sortie : le suivant de la file démarre sans attendre la pompe de 60 s.
  child.once("exit", () => { setTimeout(() => { void dispatchQueue().catch(() => {}); }, 1_000).unref(); });
  // PID persisté tout de suite (le worker le ré-écrit au démarrage) → annulable même pendant le démarrage
  if (child.pid) await setJob(jobId, { pid: child.pid }, { sql: ` AND worker_id = ?`, args: [run] });
  child.unref();
}

/** Worker suivi par le drain, avec son démarrage (worker_id). */
type JobWorker = TrackedWorker & { run?: string };

/** La commande du worker de CE job (startWorker) : ni un autre worker, ni un autre process node au même PID. */
function workerCommand(jobId: number, course: string, run: string | null): RegExp {
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`run-job\\.ts ${jobId} ${esc(course)}${run ? ` ${esc(run)}` : ""}(\\s|$)`);
}

/**
 * ÉCHÉANCE D'UN ARRÊT GRACIEUX (lib/drain) : les workers de ce conteneur qui tournent encore sont
 * arrêtés, et leurs jobs remis en file, différés, avant le SIGKILL de la plateforme. Remis par
 * nous plutôt que découverts zombies par le conteneur suivant : sans ce passage, un battement de
 * moins de 5 min les faisait croire vivants (HEARTBEAT_FRESH_MS), et un PID réattribué dans le
 * nouveau conteneur pouvait les garder « running » à jamais. Aucune tentative consommée : un
 * déploiement n'est pas un échec du job. La reprise part de son point de reprise (checkpoint_json).
 */
export async function handOffJobs(workers: JobWorker[]): Promise<number> {
  let n = 0;
  for (const w of workers) {
    // Enfant de ce process, pas encore sorti (lib/drain) : son PID ne peut pas avoir été recyclé.
    killProcessGroup(w.pid, { graceMs: 2_000 });
    // Mort constatée avant la remise en file : une écriture en vol du worker ne la recouvre pas.
    for (let t = 0; t < 30 && isPidAlive(w.pid); t++) await new Promise((r) => setTimeout(r, 100));
    await runWithUser(w.user, () => runWithCourse(w.course, async () => {
      const r = await q.run(
        `UPDATE jobs SET status = 'queued', pid = NULL, heartbeat_at = NULL, worker_id = '${DEFERRED}', current_step = ?, step_json = NULL, updated_at = ? WHERE id = ? AND status IN ${ACTIVE_STATES}${w.run ? " AND worker_id = ?" : ""}`,
        HANDOFF_MSG, nowStr(), w.jobId, ...(w.run ? [w.run] : []), // déjà repris par un autre worker : on n'y touche pas
      );
      if (r.changes === 1) {
        n++;
        await logJob(w.jobId, HANDOFF_MSG);
        const { requeueJob } = await import("@/lib/job-queue");
        await requeueJob(w.user, w.course, w.jobId);
      }
    })).catch(() => { /* tenant illisible : la réconciliation du conteneur suivant tranchera */ });
  }
  return n;
}

/**
 * Coût LLM réel d'un job (USD) : somme des lignes `llm_usage` rattachées au
 * même compte, même cours et même id — les ids de jobs sont séquentiels PAR
 * tenant, le triplet est indispensable.
 */
export async function jobLlmCostUsd(userId: string, course: string, jobId: number): Promise<number> {
  const { authGet } = await import("@/db/auth-store");
  const r = await authGet<{ total: number | string | null }>(
    `SELECT coalesce(sum(cost_usd), 0) total FROM llm_usage WHERE user_id = ? AND course = ? AND job_id = ?`,
    userId, course, String(jobId),
  );
  return Number(r?.total ?? 0);
}

/** Référence du débit d'un job : portée par le job (réservation avant insertion), sinon l'ancienne forme. */
async function jobCreditRef(jobId: number): Promise<string> {
  const { jobRef } = await import("@/lib/billing/credits");
  const row = await q.get<{ credit_ref: string | null }>(`SELECT credit_ref FROM jobs WHERE id = ?`, jobId);
  return row?.credit_ref ?? jobRef(currentUser(), currentCourse(), jobId);
}

/**
 * Ce qu'un examen QCM a déjà LIVRÉ : à la livraison progressive (onExamReady), le job reçoit
 * result_id (questions visibles sur /mock/<id>) et `ordered`, la taille commandée telle que le
 * générateur l'a résolue — format du cours compris, la cible n'en dit rien quand elle est vide.
 * Questions fermées et ouvertes comptées ensemble. null : rien de livré, ou pas un QCM.
 */
async function qcmDelivery(jobId: number): Promise<{ produced: number; requested: number } | null> {
  const row = await q.get<{ result_id: number | null; ordered: number | null }>(`SELECT result_id, ordered FROM jobs WHERE id = ?`, jobId);
  if (!row?.result_id || !row.ordered) return null;
  const requested = Number(row.ordered);
  const closed = (await q.get<{ n: number }>(`SELECT count(*) n FROM qcm_items WHERE exam_id = ?`, row.result_id))?.n ?? 0;
  const open = (await q.get<{ n: number }>(`SELECT count(*) n FROM exam_questions WHERE exam_id = ? AND source_inspiration = 'qcm-open'`, row.result_id))?.n ?? 0;
  return { produced: Number(closed) + Number(open), requested };
}

/**
 * Rend les crédits d'un job qui ne produira RIEN. Idempotent et seulement-si-
 * débité (cf. credits.ts). No-op sans facturation. Rend les centièmes rendus.
 *  - "failed" (échec définitif, zombie épuisé) : rendu EN ENTIER — l'utilisateur
 *    n'a rien reçu, l'échec est le nôtre (réponse illisible, fournisseur en panne).
 *    Si des appels ont déjà coûté, les crédits reviennent OFFERTS (credits.ts) :
 *    la dépense reste comptée et le budget lié au revenu borne la boucle « échec
 *    → remboursement → relance » (audit fuites B1). Sauf un examen QCM
 *    déjà livré (worker mort ou exception après onExamReady) : seul le manque
 *    est rendu, au prorata des questions commandées, comme une livraison incomplète.
 *  - "canceled" (annulation par l'utilisateur) : rendu SEULEMENT si le job n'a
 *    rien coûté au fournisseur — sinon générer à 95 %, annuler et recommencer
 *    offrirait des générations illimitées.
 */
export async function refundJobCredits(job: Pick<Job, "id" | "type">, why: "failed" | "canceled" = "canceled"): Promise<number> {
  if (job.type === "ingest") return 0;
  try {
    const { billingEnabled, refundGeneration, fmtCreditsBack } = await import("@/lib/billing/credits");
    if (!billingEnabled() || !(await ownsJob(job.id))) return 0; // repris ailleurs : son sort n'est plus à ce worker
    // Dépense par id de job : couvre aussi un job d'avant `llm_usage.credit_ref`.
    const spent = await jobLlmCostUsd(currentUser(), currentCourse(), job.id);
    if (why === "failed" && (job.type === "qcm" || job.type === "exam")) {
      const delivered = await qcmDelivery(job.id);
      if (delivered && delivered.requested > 0) {
        const missing = Math.max(0, delivered.requested - delivered.produced);
        if (!missing) {
          await logJob(job.id, `Crédits conservés : les ${delivered.produced} questions commandées étaient livrées avant l'échec.`).catch(() => {});
          return 0;
        }
        const back = await refundGeneration(job.type, await jobCreditRef(job.id), currentUser(), missing / delivered.requested, undefined, { afterSpend: spent > 0 });
        if (back > 0) {
          await logJob(job.id, `${fmtCreditsBack(back)} : ${delivered.produced} questions sur ${delivered.requested} livrées avant l'échec.`).catch(() => {});
        }
        return back;
      }
    }
    if (why === "canceled" && spent > 0) {
      await logJob(job.id, `Crédits conservés : le job a déjà coûté ${spent.toFixed(3)} $ d'appels au modèle.`).catch(() => {});
      return 0;
    }
    const back = await refundGeneration(job.type, await jobCreditRef(job.id), currentUser(), 1, undefined, { afterSpend: spent > 0 });
    if (back > 0) {
      await logJob(job.id, `${fmtCreditsBack(back)} : le job n'a rien produit${spent > 0 ? ` après ${spent.toFixed(3)} $ d'appels au modèle, crédits rendus offerts` : ""}.`).catch(() => {});
    }
    return back;
  } catch {
    // Jamais bloquant, mais jamais muet : un échec sans remboursement, l'étudiant a payé pour rien.
    void reportFailure({ failure: "refund_failed", level: "error", code: `refund_job_${why}`, jobType: job.type, jobId: job.id });
    return 0;
  }
}

/**
 * Examen livré INCOMPLET : rembourse au prorata des questions manquantes
 * (idempotent : un seul remboursement par débit) et rend le message à montrer
 * à l'utilisateur — null si rien ne manque. Le prorata se compte en questions,
 * QCM et ouvertes confondues : c'est ce que l'utilisateur a commandé.
 */
export async function settleShortfall(job: Pick<Job, "id" | "type">, produced: number, requested: number): Promise<string | null> {
  return (await settleShortfallDetail(job, produced, requested))?.text ?? null;
}

/** Manque d'un examen livré : la phrase française, et ce qu'elle dit sans langue (lib/i18n/job-text). */
export type Shortfall = { text: string; missing: number; requested: number; backCenti: number; cause: ShortfallCause };

/**
 * settleShortfall, avec le manque et les crédits rendus en nombres. `cause` : la panne qui a
 * empêché de combler (lib/shortfall-cause), portée par l'événement Sentry et par l'étape du job.
 */
export async function settleShortfallDetail(job: Pick<Job, "id" | "type">, produced: number, requested: number, opts: { report?: boolean; cause?: ShortfallCause } = {}): Promise<Shortfall | null> {
  const missing = Math.max(0, requested - produced);
  const cause = asShortfallCause(opts.cause);
  if (!missing || requested <= 0 || !(await ownsJob(job.id))) return null;
  const what = missing === 1
    ? `1 question sur ${requested} n'a pas pu être générée`
    : `${missing} questions sur ${requested} n'ont pas pu être générées`;
  let notice = what;
  let backCenti = 0;
  try {
    const { billingEnabled, refundGeneration, fmtCreditsBack } = await import("@/lib/billing/credits");
    // Livré en partie : le modèle a travaillé, la part rendue est offerte (credits.ts).
    const back = billingEnabled() ? await refundGeneration(job.type, await jobCreditRef(job.id), currentUser(), missing / requested, undefined, { afterSpend: true }) : 0;
    if (back > 0) {
      notice = `${what} : ${fmtCreditsBack(back)}`;
      backCenti = back;
    }
  } catch {
    // Le message reste dû ; le remboursement manqué, lui, doit se voir.
    void reportFailure({ failure: "refund_failed", level: "error", code: "refund_shortfall", jobType: job.type, jobId: job.id });
  }
  await logJob(job.id, `⚠ ${notice}.`).catch(() => {});
  // Un groupe Sentry par cause ; le manque en ordre de grandeur, en étiquette seulement (dans
  // l'empreinte, il éclaterait le regroupement), le nombre exact au journal.
  if (opts.report !== false) {
    void reportFailure({
      failure: "exam_incomplete", level: "warning", code: cause, jobType: job.type, jobId: job.id,
      extra: { cause, missing: missingBucket(missing), credits_back: backCenti > 0 ? "yes" : "no" },
    });
  }
  return { text: notice, missing, requested, backCenti, cause };
}

/**
 * ÉCHEC DÉFINITIF d'un job, écrit par son worker (scripts/run-job.ts fail) : état « error », journal,
 * remboursement (sauf `refund: false`, une aide qui a déjà appliqué sa règle), puis UN événement
 * Sentry. « skipped » : l'étudiant a annulé entre-temps, ou le job était déjà livré — cancelJob
 * a statué, rien n'est écrasé ni signalé. L'appelant sort du process (après flushErrorTracking).
 */
export async function recordJobFailure(jobId: number, msg: string, info: JobError = userError("job_failed"), opts: { refund?: boolean } = {}): Promise<"failed" | "skipped"> {
  // « done » aussi : un QCM annulé après livraison est clos par cancelJob avec ce qu'il contenait.
  try { if (["canceled", "done"].includes((await getJob(jobId))?.status ?? "")) return "skipped"; } catch {}
  let type: string | undefined;
  let written = true;
  try {
    // « exam »/« qcm » SEULEMENT : leur progression PAR PHASE (lib/progress) peut afficher
    // un pourcentage très avancé pour un échec immédiat — un lot QCM qui échoue vaut « son
    // unité faite » pour l'ETA (progress.done("QCM", 1) dans lib/qcm.ts), ce qui gonfle
    // l'avancement même à 0 question construite (constat prod 14/11, job 21 HUM-285 :
    // plafond de dépense touché en 2 s, progress_pct affiché à 99). resultId n'est posé QUE
    // par ces deux types (onExamReady) : sans lui, rien de livrable, 0 est le seul pourcentage
    // honnête. Les autres types (ingest, prepare, format, blueprint…) avancent pas à pas
    // (stepFields) : leur pourcentage à l'échec est déjà réel — ne JAMAIS l'écraser (régression
    // du 14/11 : un prepare_course qui échoue après une ingestion réussie retombait à 0 %).
    const current = await getJob(jobId);
    type = current?.type;
    const resetProgress = current && (current.type === "exam" || current.type === "qcm") && !current.resultId;
    written = await setJob(jobId, { status: "error", error: msg, errorInfo: info, ...(resetProgress ? { progress: 0 } : {}) });
    if (written) await logJob(jobId, "ERREUR : " + msg);
  } catch {}
  // Annulé, clos ou repris par un autre worker : l'échec de celui-ci ne compte plus, rien n'est rendu.
  if (!written) return "skipped";
  // Un job en ÉCHEC n'a rien livré : REMBOURSÉ en entier (idempotent — ref
  // refund:job:…, et seulement si le débit a eu lieu) ; après des appels payants,
  // en crédits offerts, que le budget lié au revenu borne. No-op sans BILLING_ENABLED.
  let back = 0;
  if (opts.refund !== false) try {
    const { fmtCreditsBack } = await import("@/lib/billing/credits");
    const j = await getJob(jobId);
    back = j ? await refundJobCredits(j, "failed") : 0;
    // Hors setJob : le job est déjà clos, et cette phrase ne doit ni le rouvrir ni recompter sa fin.
    if (back > 0) {
      const g = ownerGuard(jobId);
      await q.run(`UPDATE jobs SET error = ?, error_json = ?, updated_at = ? WHERE id = ? AND status = 'error'${g.sql}`,
        `${msg} — ${fmtCreditsBack(back)}.`, JSON.stringify({ ...info, creditsBackCenti: back }), nowStr(), jobId, ...g.args);
    }
  } catch {}
  // Un job qui échoue de nuit doit être visible. Le message du job peut citer le cours : il
  // reste au journal, l'événement ne porte que son code.
  // Une aide (refund: false) a appliqué sa propre règle de remboursement (lib/drill-job) : sans objet ici.
  const creditsBack = opts.refund === false ? "assist_rule" : back > 0 ? "yes" : "no";
  void reportFailure({ failure: "job_failed", level: jobFailureLevel(info.code), code: info.code, jobType: type, jobId, extra: { credits_back: creditsBack } });
  return "failed";
}

/**
 * PDF non compilé même après le repli : le résultat reste lisible (HTML, ou dans l'app pour un
 * QCM), le job finit « done », mais l'étudiant n'a pas son PDF. L'erreur LaTeX complète reste
 * sur le job (débogage) ; Sentry n'en reçoit que le code.
 */
export async function recordPdfFailure(jobId: number, jobType: string, texError: string): Promise<void> {
  const fallback = jobType === "qcm" ? "l'examen reste lisible dans l'app" : "repli HTML lisible";
  await setJob(jobId, { error: `Compilation LaTeX échouée — PDF indisponible, ${fallback}. Détail : ${texError.slice(0, 500)}`, errorInfo: userError("job_pdf_failed") });
  await logJob(jobId, `⚠ Erreur LaTeX : ${texError.slice(0, 300)}`);
  void reportFailure({ failure: "pdf_failed", level: "warning", code: "job_pdf_failed", jobType, jobId });
}

/** Fin d'un examen : l'étape française d'origine et sa forme sans langue (manque éventuel). */
export function doneStep(shortfall: Shortfall | null, prefix = "Terminé"): { currentStep: string; stepInfo: JobStepInfo } {
  return shortfall
    ? { currentStep: `${prefix} ⚠ ${shortfall.text}`, stepInfo: { key: "doneIncomplete", missing: shortfall.missing, requested: shortfall.requested, backCenti: shortfall.backCenti, cause: shortfall.cause } }
    : { currentStep: `${prefix} ✓`, stepInfo: { key: "done" } };
}

/**
 * Seuil d'avancement au-delà duquel une ANNULATION n'est plus remboursée : le
 * travail a réellement été facturé par le fournisseur (appels LLM déjà émis),
 * et un remboursement inconditionnel offrirait des générations illimitées
 * (générer à 95 %, annuler, recommencer). Filet supplémentaire : quel que soit
 * l'avancement, refundJobCredits ne rend rien d'une annulation si le job a déjà
 * coûté au fournisseur (un ÉCHEC, lui, est rendu, en crédits offerts après dépense).
 */
const CANCEL_REFUND_MAX_PROGRESS = 10;

/**
 * Retire le job à son worker, quel que soit son conteneur : plus aucune de ses écritures ne passe
 * (ownerGuard) et il s'arrête à son prochain battement. Null si le job s'est terminé entre-temps.
 */
async function takeFromWorker(id: number): Promise<WorkerRow | null> {
  for (let i = 0; i < 5; i++) {
    const w = await workerRow(id);
    if (!w) return null;
    const r = await q.run(`UPDATE jobs SET worker_id = '${CANCELING}' WHERE id = ? AND status IN ${ACTIVE_STATES} AND worker_id IS NOT DISTINCT FROM ?`, id, w.worker_id);
    if (r.changes === 1) return w;
    if (!ACTIVE_STATES.includes(`'${w.status}'`)) return null;
  }
  return null;
}
type WorkerRow = { status: string; pid: number | null; worker_id: string | null };
const workerRow = (id: number) => q.get<WorkerRow>(`SELECT status, pid, worker_id FROM jobs WHERE id = ?`, id);

/**
 * Tue le worker et tout son arbre (tsx re-spawne le script) : groupe via ps, sinon -pid (worker
 * détaché). Jamais un PID d'un autre conteneur : celui-là s'arrête seul, en 30 s au plus.
 */
function killWorkerHere(id: number, w: WorkerRow | null | undefined): void {
  if (!w?.pid || !runsHere(w.worker_id)) return;
  killProcessGroup(w.pid, { expectCommand: workerCommand(id, currentCourse(), hostOfRun(w.worker_id) ? w.worker_id : null) });
}

/**
 * Annule un job : statut `canceled`, puis TUE le worker pour de vrai.
 * On tue le GROUPE de processus du worker détaché → emporte aussi ses enfants
 * (`claude`, tectonic/pdflatex). Pas de génération zombie. Worker d'un autre conteneur : il voit
 * l'annulation à son battement (scripts/run-job.ts) et arrête lui-même son groupe.
 */
export async function cancelJob(id: number): Promise<Job | null> {
  const job = await getJob(id);
  if (!job) return null;
  if (["done", "error", "canceled"].includes(job.status)) return job;
  // Examen QCM déjà visible (livraison progressive, onExamReady) : c'est une livraison, pas une
  // annulation. Banc HUM-285 du 16/11 : 20 QCM vérifiés et visibles, coupure à 90 min, examen
  // effacé par cleanupPartial et aucun crédit rendu. Le worker est arrêté d'abord (il n'écrit
  // plus), puis l'examen passe prêt avec ce qu'il contient et seul le manque est rendu.
  let worker: WorkerRow | null | undefined = null;
  if (job.type === "qcm" && job.resultId) {
    worker = await takeFromWorker(id);
    if (!worker) return await getJob(id);
    killWorkerHere(id, worker);
    const delivered = await qcmDelivery(id);
    if (delivered && delivered.produced > 0) {
      await closeQcmExam(job, delivered);
      const shortfall = await settleShortfallDetail(job, delivered.produced, delivered.requested, { report: false, cause: "canceled" }); // annulé par l'étudiant : pas une panne
      await setJob(id, { status: "done", progress: 100, ...doneStep(shortfall) });
      await logJob(id, `Annulé après livraison : ${delivered.produced}/${delivered.requested} questions déjà visibles conservées, worker tué.`);
      return await getJob(id);
    }
  }
  // Terminé pendant qu'on lisait : sa fin reste, et rien n'est remboursé en plus.
  if (!(await setJob(id, { status: "canceled", currentStep: "Annulé" }))) return await getJob(id);
  worker ??= await workerRow(id);
  // Annulation AVANT tout travail facturé → crédits rendus. Au-delà, le
  // fournisseur a déjà été payé : pas de remboursement (cf. constante).
  if (job.progress <= CANCEL_REFUND_MAX_PROGRESS) {
    await refundJobCredits(job, "canceled");
  } else {
    await logJob(id, `Annulé à ${job.progress}%, la génération était déjà lancée, les crédits ne sont pas rendus.`);
  }
  killWorkerHere(id, worker);
  await cleanupPartial(job);
  await logJob(id, "Annulé par l'utilisateur, worker tué, artefacts partiels nettoyés.");
  return await getJob(id);
}

/** Examen QCM arrêté en cours de livraison : prêt tel qu'il est, résumé recompté sur la base. */
async function closeQcmExam(job: Job, delivered: { produced: number; requested: number }): Promise<void> {
  const target = (() => { try { return JSON.parse(job.target ?? "{}") as { openCount?: number }; } catch { return {}; } })();
  const openRequested = Math.max(0, Math.min(delivered.requested, Number(target.openCount ?? 0) || 0));
  const qcm = await q.get<{ n: number; v: number }>(`SELECT count(*) n, coalesce(sum(CASE WHEN verified = 1 THEN 1 ELSE 0 END), 0) v FROM qcm_items WHERE exam_id = ?`, job.resultId);
  const count = Number(qcm?.n ?? 0);
  const { qcmSummaryText, withoutVerification } = await import("@/lib/exam-summary");
  const text = qcmSummaryText({ count, requested: delivered.requested - openRequested, verified: Number(qcm?.v ?? 0), open: delivered.produced - count, openRequested });
  const summary = genLightEnabled() ? withoutVerification(text) : text;
  await q.run(`UPDATE exams SET status = 'ready', verify_summary = ? WHERE id = ?`, summary, job.resultId);
}

/** Restes d'un job tué : checkpoint de génération + examen inséré mais jamais finalisé (compile interrompue). */
async function cleanupPartial(job: Job): Promise<void> {
  if (job.type === "exam") {
    try { await storage().remove(path.join(examsDir(), ".gen-checkpoint.json")); } catch {}
  }
  try { await saveJobCheckpoint(job.id, null); } catch {}
  try {
    // un examen fini a toujours html_path ; NULL + créé après le début du job = artefact partiel de CE job
    const orphans = await q.all<{ id: number }>(
      `SELECT id FROM exams WHERE html_path IS NULL AND created_at >= ?`,
      job.createdAt,
    );
    for (const { id: examId } of orphans) {
      await q.run(`DELETE FROM exam_questions WHERE exam_id = ?`, examId);
      await q.run(`DELETE FROM exams WHERE id = ?`, examId);
      for (const suffix of ["", "-corrige"])
        for (const ext of ["tex", "pdf", "html", "log", "aux"]) {
          try { await storage().remove(path.join(examsDir(), `exam-${examId}${suffix}.${ext}`)); } catch {}
        }
    }
  } catch {}
}

/**
 * Temps restant estimé d'un job actif (lib/eta), d'après la durée des derniers jobs
 * terminés du même type dans ce cours ; null pour un job terminé.
 */
/**
 * Ce qu'une étape d'un générateur écrit sur son job. Un avancement ≤ 0 est une simple ligne de
 * journal (« ⏱ QCM : … », « régénération ciblée ») : il ne touche ni l'avancement ni l'état — il
 * faisait retomber le job à 0 % en pleine génération, et son temps restant au total.
 */
export function stepFields(s: string, p: number, status: (p: number) => JobStatus): { currentStep: string; progress?: number; status?: JobStatus } {
  return p > 0 ? { currentStep: s, progress: p, status: status(p) } : { currentStep: s };
}

/**
 * Durée médiane de chaque phase (lignes « ⏱ » du journal) des derniers jobs TERMINÉS de ce type
 * dans ce cours : les poids de l'avancement par phase (lib/progress).
 */
export async function phaseHistory(type: string, limit = 5): Promise<Record<string, number>> {
  const { phaseDurationsFromLogs } = await import("@/lib/progress");
  const rows = await q.all<{ log_json: string | null }>(`SELECT log_json FROM jobs WHERE type = ? AND status = 'done' ORDER BY id DESC LIMIT ?`, type, limit).catch(() => []);
  return phaseDurationsFromLogs(rows.map((r) => {
    try { return JSON.parse(r.log_json ?? "[]") as { msg: string }[]; } catch { return []; }
  }));
}

export async function jobEta(job: Job): Promise<import("@/lib/eta").Eta | null> {
  if (!["queued", "running", "verifying", "compiling"].includes(job.status)) return null;
  const { estimateRemaining } = await import("@/lib/eta");
  const ms = (s: string) => new Date(`${s.replace(" ", "T")}Z`).getTime();
  const hist = await q.all<{ created_at: string; updated_at: string; target: string | null }>(
    `SELECT created_at, updated_at, target FROM jobs WHERE type = ? AND status = 'done' AND id <> ? ORDER BY id DESC LIMIT 5`, job.type, job.id,
  ).catch(() => []);
  const own = await q.get<{ target: string | null }>(`SELECT target FROM jobs WHERE id = ?`, job.id).catch(() => undefined);
  const row = await q.get<{ attempts: number | null }>(`SELECT attempts FROM jobs WHERE id = ?`, job.id).catch(() => undefined);
  return estimateRemaining({
    type: job.type, status: job.status, progress: job.progress, elapsedMs: Math.max(0, Date.now() - ms(job.createdAt)),
    attempts: Number(row?.attempts ?? 0), historyMs: hist.map((h) => ms(h.updated_at) - ms(h.created_at)),
    historyUnits: hist.map((h) => orderedUnits(h.target)), units: orderedUnits(own?.target ?? null), lightGen: genLightEnabled(),
  });
}

/** Questions commandées par un job d'examen, lues dans sa cible (count + openCount) ; null si inconnues. */
function orderedUnits(target: string | null): number | null {
  try {
    const t = target ? (JSON.parse(target) as { count?: unknown; openCount?: unknown }) : null;
    const n = (typeof t?.count === "number" ? t.count : 0) + (typeof t?.openCount === "number" ? t.openCount : 0);
    return n > 0 ? n : null;
  } catch { return null; }
}

/**
 * Les générations en cours du cours courant (pastille de suivi, /api/jobs/running). Les aides en
 * job (drill, check) seulement lancées depuis l'app (ASSIST_FROM_WEB) : celles d'un assistant
 * n'ont aucune page de l'app qui les montre.
 */
export async function listActiveJobs(limit = 4): Promise<Job[]> {
  await ensureJobsSchema();
  await reconcileStaleJobs();
  // Peu de jobs actifs par cours (un par type) : le tri des aides se fait ici, sur leur cible.
  const rows = await q.all<JobRow>(`SELECT * FROM jobs WHERE status IN ${ACTIVE_STATES} ORDER BY id DESC`);
  return rows.map(rowToJob).filter((j) => !ASSIST_JOB_TYPES.includes(j.type) || assistFromWeb(j.target)).slice(0, limit);
}

/** L'aide (drill, check) en cours la plus récente demandée par un assistant (MCP) : celles de l'app ont leur suivi. */
export async function activeAssistantJob(type: JobType): Promise<Job | null> {
  await ensureJobsSchema();
  await reconcileStaleJobs();
  const rows = await q.all<JobRow>(`SELECT * FROM jobs WHERE status IN ${ACTIVE_STATES} AND type = ? ORDER BY id DESC`, type);
  const r = rows.find((row) => !assistFromWeb(row.target));
  return r ? rowToJob(r) : null;
}

/** Fenêtre où une aide de l'app finie pendant l'absence revient sur sa page (exercice, correction). */
export const WEB_ASSIST_RECALL_MS = 6 * 3600_000;

/** Les aides de l'app d'un type, en cours ou finies depuis moins de `withinMs`, les plus récentes d'abord. */
export async function listWebAssistJobs(type: JobType, withinMs = WEB_ASSIST_RECALL_MS): Promise<Job[]> {
  await ensureJobsSchema();
  await reconcileStaleJobs();
  const rows = await q.all<JobRow>(
    `SELECT * FROM jobs WHERE type = ? AND (status IN ${ACTIVE_STATES} OR updated_at >= ?) ORDER BY id DESC LIMIT 50`,
    type, nowStr(-withinMs),
  );
  return rows.filter((r) => assistFromWeb(r.target)).map(rowToJob);
}

/**
 * Le job actif le plus récent (pour réafficher la progression au reload). Sans type : les
 * générations du cours, sans les aides en job (drill) — ni bandeau de l'Accueil, ni attente.
 */
/**
 * Indexation du cours après un dépôt hors de l'app (connecteur, envoi par ticket) : réutilise
 * l'ingestion en cours, sinon en démarre une. Ne lève jamais : un refus (quota d'imports du jour,
 * démarrage impossible) rend « not_started », le dépôt reste valable et sera indexé plus tard.
 */
export async function startIngest(courseId: string): Promise<"started" | "running" | "not_started"> {
  if (await activeJob("ingest")) return "running";
  try {
    const { id } = await createJobExclusive("ingest");
    await startWorker(id, courseId);
    return "started";
  } catch {
    return "not_started";
  }
}

export async function activeJob(type?: JobType): Promise<Job | null> {
  await ensureJobsSchema();
  await reconcileStaleJobs();
  // Paramétré : `type` vient parfois d'une requête (GET /api/jobs?type=), une valeur collée dans
  // le SQL lisait n'importe quel job, et en Postgres les tables des autres schémas.
  const where = type ? `AND type = ?` : `AND type NOT IN (${ASSIST_JOB_TYPES.map(() => "?").join(",")})`;
  const r = await q.get<JobRow>(`SELECT * FROM jobs WHERE status IN ('queued','running','verifying','compiling') ${where} ORDER BY id DESC LIMIT 1`, ...(type ? [type] : ASSIST_JOB_TYPES));
  return r ? rowToJob(r) : null;
}
