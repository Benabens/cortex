// i18n-allow-file: console interne du seul propriétaire (404 pour tout autre compte), en français
/**
 * CONSOLE ADMIN — les règles sur les jobs que partagent le bandeau du cockpit, la page santé et le
 * bilan du matin (lib/ops-digest) : un seul exemplaire, sinon la console et le mail divergent.
 */
import { GENERATION_JOBS } from "./metrics";

type RuleJob = { type: string; status: string; updated: number; alive: number };

/** Au travail (pas en file d'attente). */
export const WORKING: ReadonlySet<string> = new Set(["running", "verifying", "compiling"]);
/** Fini, livré ou en échec. */
export const FINISHED: ReadonlySet<string> = new Set(["done", "error"]);

const DAY = 86_400_000;

/** Générations (séries comprises) finies dans les 24 h avant `now`, et leurs échecs : la base du taux d'échec. */
export function lastDayGenerations<J extends RuleJob>(jobs: readonly J[], now: number): { base: J[]; failed: J[] } {
  const base = jobs.filter((j) => GENERATION_JOBS.has(j.type) && FINISHED.has(j.status) && j.updated >= now - DAY);
  return { base, failed: base.filter((j) => j.status === "error") };
}

/** Taux d'échec franchi : assez de jobs pour juger (`failMinJobs`) et une part d'échecs au-delà de `failRate`. */
export function failureCheck<J extends RuleJob>(jobs: readonly J[], now: number, t: { failRate: number; failMinJobs: number }): { base: J[]; failed: J[]; breach: boolean } {
  const { base, failed } = lastDayGenerations(jobs, now);
  return { base, failed, breach: base.length > 0 && base.length >= t.failMinJobs && failed.length / base.length > t.failRate };
}

/** Bloqué : au travail sans signe de vie depuis plus de `stuckMinutes`. Sans horodatage (alive à 0), pas de verdict. */
export const isStuck = (j: RuleJob, now: number, stuckMinutes: number): boolean =>
  WORKING.has(j.status) && j.alive > 0 && now - j.alive > stuckMinutes * 60_000;
