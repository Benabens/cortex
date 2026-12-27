/**
 * SAUVEGARDE QUOTIDIENNE — déclenchée depuis le serveur lui-même (aucun cron
 * externe chez Railway), UNE fois par jour UTC, même avec plusieurs instances
 * (redéploiement chevauchant) : seul le compte rendu du script PROUVE que le jour
 * est fait ; une réclamation (lib/claim-once) réserve le travail à une instance.
 *
 * Échec du job → la réclamation est rendue, le tick suivant (toutes les 30 min)
 * réessaie ; succès → plus rien jusqu'au lendemain. Sans BACKUP_S3_* le
 * planificateur ne démarre pas (rien à pousser hors site).
 */
import path from "node:path";
import { spawn } from "node:child_process";
import { authGet, authRun } from "@/db/auth-store";
import { backupS3Config, type Env } from "./backup-s3";
import { claimOnce, releaseClaim } from "./claim-once";
import { isDraining, trackTask } from "./drain";
import { captureError, captureErrorThrottled } from "./observability";
import { railwayEnvironmentName } from "./railway-env";

/** Réclamation de la sauvegarde en cours. (`backup:daily`, le marqueur d'avant, n'est plus lu.) */
const CLAIM_KEY = "backup:daily_claim";
/** Reprise d'une réclamation sans suite : bien plus long qu'un dump, pour que deux instances ne purgent jamais ensemble. */
export const BACKUP_CLAIM_STALE_MS = 2 * 3600_000;
/** Compte rendu de la dernière sauvegarde réussie : {day, folder, postgres}. */
const RESULT_KEY = "backup:daily_result";
export const BACKUP_TICK_MS = 30 * 60_000;
const BACKUP_ALERT_EVERY_MS = 6 * 3600_000;
/** Au-delà, la dernière sauvegarde prouvée est en retard (un jour plus la marge d'un essai raté). */
export const BACKUP_FRESH_MAX_MS = 36 * 3600_000;

export type BackupResult = { day: string; folder: string; postgres: boolean; at?: string };

/** Écrit par le script de sauvegarde après un envoi réussi (lu par le planificateur). */
export async function recordBackupResult(day: string, r: { postgres: boolean; folder: string }): Promise<void> {
  const value = JSON.stringify({ day, folder: r.folder, postgres: r.postgres, at: new Date().toISOString() } satisfies BackupResult);
  await authRun(
    `INSERT INTO app_meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
    RESULT_KEY, value,
  );
}
export async function lastBackupResult(): Promise<BackupResult | null> {
  const row = await authGet<{ value: string }>(`SELECT value FROM app_meta WHERE key = ?`, RESULT_KEY);
  if (!row) return null;
  try { return JSON.parse(row.value) as BackupResult; } catch { return null; }
}

/** La base courante exige-t-elle un dump ? (Postgres réseau — pas PGlite, pas sqlite.) */
export function dumpExpected(env: Env = process.env): boolean {
  const url = env.DATABASE_URL ?? "";
  return (env.DB_DRIVER ?? "sqlite") === "postgres" && /^postgres(ql)?:\/\//i.test(url);
}

export function backupDayKey(now: Date): string {
  return now.toISOString().slice(0, 10);
}

export function backupHourUtc(env: Env = process.env): number {
  const n = Number((env.BACKUP_HOUR_UTC ?? "").trim() || 3);
  return Number.isInteger(n) && n >= 0 && n <= 23 ? n : 3;
}

/** Le compte rendu PROUVE la sauvegarde du jour (avec un dump, quand la base est Postgres). */
async function provenFor(day: string, expectDump: boolean): Promise<BackupResult | null> {
  const r = await lastBackupResult();
  return r && r.day === day && (!expectDump || r.postgres) ? r : null;
}

export type TickOutcome = "skipped:not-configured" | "skipped:too-early" | "skipped:done" | "skipped:draining" | "ok" | "failed";

export async function dailyBackupTick(opts: {
  now?: Date; env?: Env; run: (signal: AbortSignal) => Promise<number>; log?: (m: string) => void;
  /** la base exige un dump (défaut : DB_DRIVER=postgres avec une URL postgres(ql)://) */
  expectDump?: boolean;
}): Promise<TickOutcome> {
  const now = opts.now ?? new Date();
  const env = opts.env ?? process.env;
  const log = opts.log ?? console.log;
  const expectDump = opts.expectDump ?? dumpExpected(env);
  if (!backupS3Config(env)) return "skipped:not-configured";
  if (now.getUTCHours() < backupHourUtc(env)) return "skipped:too-early";
  const day = backupDayKey(now);
  if (isDraining()) return "skipped:draining"; // un dump commencé maintenant mourrait avec le conteneur
  if (await provenFor(day, expectDump)) return "skipped:done";
  const claim = await claimOnce(CLAIM_KEY, BACKUP_CLAIM_STALE_MS);
  if (claim.state !== "won") return "skipped:done"; // une autre instance s'en occupe
  const release = () => releaseClaim(CLAIM_KEY, claim.token);
  // Relu sous la réclamation : l'instance qui l'a rendue vient peut-être de finir.
  if (await provenFor(day, expectDump)) { await release(); return "skipped:done"; }
  log(`[backup] sauvegarde quotidienne du ${day} : démarrage`);
  const abort = new AbortController();
  // Arrêt du conteneur pendant le dump : réclamation rendue, le suivant reprend à son premier tick.
  const untrack = trackTask(`sauvegarde du ${day}`, async () => { abort.abort(); await release(); });
  let code: number;
  try {
    code = await opts.run(abort.signal);
  } catch (e) {
    log(`[backup] sauvegarde quotidienne : exception ${(e as Error).message}`);
    code = -1;
  } finally {
    untrack();
  }
  if (abort.signal.aborted) return "failed"; // coupée par l'arrêt (déjà journalisé) : pas une panne à signaler
  if (code === 0) {
    const r = await provenFor(day, expectDump);
    if (r) {
      await release();
      log(`[backup] sauvegarde quotidienne du ${day} : OK (${r.folder}${r.postgres ? ", dump Postgres" : ""})`);
      return "ok";
    }
    log(`[backup] sauvegarde quotidienne du ${day} : terminée SANS preuve${expectDump ? " (aucun dump Postgres)" : " (aucun compte rendu)"} — considérée en ÉCHEC`);
    code = -2;
  }
  await release();
  log(`[backup] sauvegarde quotidienne du ${day} : ÉCHEC (code ${code}) — nouvel essai au prochain tick`);
  // Audit fuites I13 : sans alerte, on découvrait l'absence de sauvegarde le jour de la restauration.
  // Le tick retente toutes les 30 min : une alerte par 6 h au plus tant que ça échoue.
  captureErrorThrottled("backup.failed", new Error(`Sauvegarde quotidienne du ${day} en échec (code ${code})`), { area: "backup", alert: "backup_failed" }, BACKUP_ALERT_EVERY_MS);
  return "failed";
}

/**
 * La dernière sauvegarde PROUVÉE a-t-elle moins de 36 h ? Sinon Sentry (une alerte par 6 h).
 * Indépendant du tick : couvre aussi le tick qui plante avant d'arriver à un code d'échec et la
 * sauvegarde figée. Sans aucune sauvegarde prouvée, le compte part du démarrage du process.
 */
export async function checkBackupFreshness(now = new Date(), upSinceMs = Date.now() - process.uptime() * 1000): Promise<boolean> {
  const last = await lastBackupResult();
  const since = last?.at ? Date.parse(last.at) : upSinceMs;
  if (now.getTime() - since <= BACKUP_FRESH_MAX_MS) return true;
  const what = last ? `Dernière sauvegarde prouvée : le ${last.day}, il y a plus de 36 h` : "Aucune sauvegarde prouvée depuis plus de 36 h de service";
  captureErrorThrottled("backup.stale", new Error(what), { area: "backup", alert: "backup_stale" }, BACKUP_ALERT_EVERY_MS);
  return false;
}

/** Lance `scripts/backup.ts --push --prune --no-local` dans un process enfant ; résout avec le code de sortie. */
export function runBackupChild(signal?: AbortSignal): Promise<number> {
  return new Promise((resolve) => {
    const tsx = path.join(process.cwd(), "node_modules", ".bin", "tsx");
    const child = spawn(tsx, ["scripts/backup.ts", "--push", "--prune", "--no-local"], {
      cwd: process.cwd(),
      env: process.env,
      stdio: ["ignore", "inherit", "inherit"],
      signal,
    });
    child.on("error", () => resolve(-1));
    child.on("exit", (code) => resolve(code ?? -1));
  });
}

/** Démarre le planificateur (une minuterie par process, hot-reload safe). null si non configuré. */
export function startBackupScheduler(): NodeJS.Timeout | null {
  const g = globalThis as { __cortexBackupTimer?: NodeJS.Timeout };
  let cfg: ReturnType<typeof backupS3Config>;
  try {
    cfg = backupS3Config();
  } catch (e) {
    console.error(`[backup] ${(e as Error).message} — sauvegardes hors site DÉSACTIVÉES`);
    captureError(e, { area: "backup", alert: "backup_config" });
    return null;
  }
  if (!cfg) {
    // La prod sans BACKUP_S3_* ne sauvegarde rien hors site : ça se dit (les previews n'en ont pas, exprès).
    if (railwayEnvironmentName() === "production") {
      console.error("[backup] BACKUP_S3_* absents en production — sauvegardes hors site DÉSACTIVÉES");
      captureError(new Error("Sauvegardes hors site désactivées en production (BACKUP_S3_* absents)"), { area: "backup", alert: "backup_disabled" });
    }
    return null;
  }
  if (g.__cortexBackupTimer) clearInterval(g.__cortexBackupTimer);
  const tick = () => {
    checkBackupFreshness().catch((e) => console.error("[backup] fraîcheur :", (e as Error).message));
    dailyBackupTick({ run: runBackupChild }).catch((e) => {
      console.error("[backup] tick :", (e as Error).message);
      captureErrorThrottled("backup.tick", e, { area: "backup", alert: "backup_tick" }, BACKUP_ALERT_EVERY_MS);
    });
  };
  // Premier passage différé d'une minute : laisser la base et les jobs démarrer.
  setTimeout(tick, 60_000).unref?.();
  g.__cortexBackupTimer = setInterval(tick, BACKUP_TICK_MS);
  g.__cortexBackupTimer.unref?.();
  console.log(`[backup] sauvegardes quotidiennes hors site actives (${backupHourUtc()}h UTC, rétention ${cfg.keepDays} j)`);
  return g.__cortexBackupTimer;
}
