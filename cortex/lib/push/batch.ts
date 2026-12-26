import { authAll, authGet, authRun } from "@/db/auth-store";
import { runWithCourse } from "@/db/client";
import { runWithUser } from "@/db/context";
import { nowStr, q } from "@/db/q";
import { hasNotions } from "@/lib/course-extracts";
import { ensureCoursesLoaded, ownsCourse } from "@/lib/courses";
import { indexNewMaterial, purgeStaleUploads } from "@/lib/method/upload";
import { log } from "@/lib/metrics";
import { JOB_ACTIVE } from "@/lib/ux/job-status";

/**
 * FIN DE LOT — un dossier envoyé par `cortex push` donne UNE ingestion, pas une par fichier. Chaque
 * fichier rangé laisse le cours « à indexer » (table `push_pending`) ; la commande dit quand le lot est
 * fini (`finish`), et l'ingestion part à ce moment-là. Si la commande disparaît avant, le balayage
 * (toutes les 5 minutes) la lance après IDLE_MS de silence : ce qui est arrivé finit toujours indexé.
 *
 * Le cours n'est plus « à indexer » quand une ingestion (ou une préparation) créée APRÈS le dernier
 * fichier est finie : `after_job` garde le dernier job connu à l'arrivée du fichier, un job plus ancien a
 * pu lire le dossier avant lui. La marque est posée avant l'écriture du fichier (un arrêt entre les deux
 * coûte au pire une ingestion pour rien, jamais un original gratuit parti sans index), puis de nouveau
 * après ; `rev` évite d'effacer la marque d'un fichier arrivé entre-temps.
 */

export type Indexing = "started" | "running" | "up_to_date" | "not_started";
type Pending = { user_id: string; course: string; last_at: string; after_job: number | string; finished_at: string | null; rev: number | string };

const IDLE_MS = 10 * 60_000;
const TICK_MS = 5 * 60_000;
/** Ingestions ratées d'affilée avant que le balayage renonce ; la commande peut toujours la redemander. */
const MAX_FAILURES = 3;
/** Un original gratuit en transit attend son index au plus ce temps-là (lib/originals/retention). */
const TRANSIT_HOLD_MS = 48 * 3600_000;
/** Au-delà, et si l'ingestion ne part toujours pas, la marque est oubliée : les fichiers gardés par Cortex seront lus à la prochaine ingestion du cours. */
const FORGET_MS = 7 * 86400_000;

/** Ce que les ingestions lancées depuis le dernier fichier ont donné : lu, en cours, ou combien d'échecs (0 : aucune lancée). */
async function progress(p: Pending): Promise<{ done: boolean; running: boolean; failures: number }> {
  const { ensureJobsSchema } = await import("@/lib/jobs");
  await ensureJobsSchema();
  const jobs = await q.all<{ status: string }>(`SELECT status FROM jobs WHERE id > ? AND type IN ('ingest','prepare')`, Number(p.after_job));
  const done = jobs.some((j) => j.status === "done");
  const running = !done && jobs.some((j) => JOB_ACTIVE.includes(j.status));
  return { done, running, failures: done || running ? 0 : jobs.length };
}

/** Le cours courant a un fichier de plus à indexer (posé avant puis après son écriture). `rev` 1 : marque créée ici. */
async function mark(userId: string, course: string): Promise<number> {
  const { ensureJobsSchema } = await import("@/lib/jobs");
  await ensureJobsSchema();
  const last = Number((await q.get<{ n: number | null }>(`SELECT max(id) n FROM jobs`))?.n ?? 0);
  await authRun(
    `INSERT INTO push_pending (user_id, course, last_at, after_job, rev) VALUES (?,?,?,?,1)
     ON CONFLICT (user_id, course) DO UPDATE SET last_at = excluded.last_at, after_job = excluded.after_job, finished_at = NULL, rev = push_pending.rev + 1`,
    userId, course, nowStr(), last,
  );
  return Number((await pending(userId, course))?.rev ?? 1);
}

/** Range un fichier (`store`) dans un lot : le cours est « à indexer » avant l'écriture, et le reste après. */
export async function arriving<T>(userId: string, course: string, store: () => Promise<T>): Promise<T> {
  const rev = await mark(userId, course);
  let out: T;
  try {
    out = await store();
  } catch (e) {
    // Fichier refusé : rien n'est arrivé. La marque d'un autre fichier (rev > 1), elle, reste.
    if (rev === 1) await clear(userId, course, 1).catch(() => {});
    throw e;
  }
  await mark(userId, course);
  return out;
}

async function pending(userId: string, course: string): Promise<Pending | undefined> {
  return authGet<Pending>(`SELECT * FROM push_pending WHERE user_id = ? AND course = ?`, userId, course);
}

const clear = (userId: string, course: string, rev: number) => authRun(`DELETE FROM push_pending WHERE user_id = ? AND course = ? AND rev = ?`, userId, course, rev);

export async function indexingPending(userId: string, course: string): Promise<boolean> {
  return !!(await pending(userId, course));
}

/** Où en est l'indexation des fichiers arrivés, sans rien lancer. `waiting` : pas encore lancée ; `failed` : la dernière a échoué. */
export async function indexingState(userId: string, course: string): Promise<"running" | "waiting" | "failed" | "up_to_date"> {
  const p = await pending(userId, course);
  if (!p) return "up_to_date";
  const { done, running, failures } = await progress(p);
  if (done) return "up_to_date";
  if (running) return "running";
  return failures ? "failed" : "waiting";
}

/**
 * Le cours courant a déjà ses notions, ou une préparation finie ou en cours. Un seul booléen : c'est tout ce que le
 * jeton de push apprend du contenu du cours (docs/PUSH.md, « Sécurité du jeton »).
 */
export async function coursePrepared(): Promise<boolean> {
  if (await hasNotions()) return true;
  const { ensureJobsSchema } = await import("@/lib/jobs");
  await ensureJobsSchema();
  const done = ["done", ...JOB_ACTIVE];
  return !!(await q.get(`SELECT id FROM jobs WHERE type = 'prepare' AND status IN (${done.map(() => "?").join(",")}) LIMIT 1`, ...done));
}

/** Un lot récent de ce cours attend son ingestion : ses originaux en transit ne doivent pas partir avant. */
export async function holdsTransit(userId: string, course: string): Promise<boolean> {
  const p = await pending(userId, course);
  return !!p && p.last_at > nowStr(-TRANSIT_HOLD_MS);
}

/** Indexe ce qui attend dans le cours courant, au plus une ingestion à la fois ; dit où on en est. */
async function settle(p: Pending, maxFailures: number): Promise<Indexing> {
  const { done, running, failures } = await progress(p);
  if (done) {
    await clear(p.user_id, p.course, Number(p.rev));
    return "up_to_date";
  }
  if (running) return "running";
  if (failures >= maxFailures) return "not_started";
  return indexNewMaterial(p.course);
}

/** Fin d'un lot, dite par la commande. Rejouable : ne lance rien de plus si l'ingestion tourne ou est finie. */
export async function finishBatch(userId: string, course: string): Promise<Indexing> {
  const p = await pending(userId, course);
  if (!p) return "up_to_date";
  await authRun(`UPDATE push_pending SET finished_at = ? WHERE user_id = ? AND course = ? AND rev = ?`, nowStr(), userId, course, Number(p.rev));
  return settle(p, Infinity);
}

/** Lots finis ou abandonnés dont l'ingestion reste à lancer ; envois abandonnés effacés. */
export async function sweepPushBatches(): Promise<void> {
  await purgeStaleUploads();
  const due = await authAll<Pending>(`SELECT * FROM push_pending WHERE finished_at IS NOT NULL OR last_at < ?`, nowStr(-IDLE_MS));
  if (!due.length) return;
  await ensureCoursesLoaded();
  for (const p of due) {
    try {
      if (!ownsCourse(p.user_id, p.course)) { await clear(p.user_id, p.course, Number(p.rev)); continue; }
      const indexing = await runWithUser(p.user_id, () => runWithCourse(p.course, () => settle(p, MAX_FAILURES)));
      if (indexing === "not_started" && p.last_at < nowStr(-FORGET_MS)) {
        await clear(p.user_id, p.course, Number(p.rev));
        log("warn", "push.batch_given_up", { course: p.course, last_at: p.last_at });
      }
      if (indexing === "started") log("info", "push.batch_indexed_by_sweep", { course: p.course, finished: !!p.finished_at });
    } catch (e) {
      log("error", "push.sweep_failed", { course: p.course, message: e instanceof Error ? e.message.slice(0, 200) : String(e) });
    }
  }
}

/** Démarre le balayage (une minuterie par process). */
export function startPushSweep(): NodeJS.Timeout {
  const g = globalThis as { __cortexPushTimer?: NodeJS.Timeout };
  if (g.__cortexPushTimer) clearInterval(g.__cortexPushTimer);
  const tick = () => void sweepPushBatches().catch((e) => log("error", "push.sweep_failed", { message: e instanceof Error ? e.message.slice(0, 200) : String(e) }));
  g.__cortexPushTimer = setInterval(tick, TICK_MS);
  g.__cortexPushTimer.unref?.();
  return g.__cortexPushTimer;
}
