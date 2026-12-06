/**
 * CONSOLE ADMIN — rétention, depuis la base. « Actif » = une trace datée du compte : génération,
 * appel au modèle, session ouverte ou connexion (les mêmes traces que le cockpit). Comptes clients
 * seulement, dates d'inscription réelles.
 *
 * Cohortes : S+k = actif entre 7k et 7k+7 jours après SON inscription (M+k : 30 jours) ; une case
 * n'est remplie que quand la fenêtre est close pour tous les membres de la cohorte, jamais un taux
 * partiel qui ferait croire à une chute.
 */
import { addDays, bucketEnd, zurichDay, zurichMonth, zurichWeek, type Period } from "./period";
import type { FactUser } from "./types";

const D = 86_400_000;
export const WEEKLY_COHORTS = 12;
export const MONTHLY_COHORTS = 6;

export type CohortCell = { active: number; rate: number } | null;
export type CohortRow = { start: number; end: number; size: number; cells: CohortCell[] };
export type RetentionReport = {
  /** Comptes actifs distincts par tranche de la période (et de la précédente). */
  series: number[];
  prevSeries: number[];
  dau: number;
  wau: number;
  mau: number;
  /** Moyenne des actifs par jour sur 30 jours ÷ actifs sur 30 jours ; null sans actif. */
  stickiness: number | null;
  weekly: CohortRow[];
  monthly: CohortRow[];
};

type Input = { users: FactUser[]; activity: Array<{ userId: string; at: number }>; costs: Array<{ userId: string; at: number }> };

export function computeRetention(f: Input, p: Period, now: number): RetentionReport {
  const clients = f.users.filter((u) => !u.internal);
  const ids = new Set(clients.map((u) => u.id));
  const times = new Map<string, number[]>();
  for (const a of [...f.activity, ...f.costs]) {
    if (!ids.has(a.userId)) continue;
    (times.get(a.userId) ?? times.set(a.userId, []).get(a.userId)!).push(a.at);
  }
  const activeIn = (userId: string, a: number, b: number) => (times.get(userId) ?? []).some((t) => t >= a && t < b);
  const distinct = (a: number, b: number) => {
    let n = 0;
    for (const list of times.values()) if (list.some((t) => t >= a && t < b)) n++;
    return n;
  };

  const series = (buckets: number[]) => buckets.map((b) => distinct(b, Math.min(bucketEnd(b, p.bucket), now + 1)));
  const today = zurichDay(now);
  const daily = Array.from({ length: 30 }, (_, i) => addDays(today, -i)).map((day) => distinct(day, Math.min(addDays(day, 1), now + 1)));
  const mau = distinct(now - 30 * D, now + 1);

  const dated = clients.filter((u) => u.createdAt !== null && !u.createdEstimated);
  const cohorts = (starts: number[], span: number, next: (start: number) => number): CohortRow[] =>
    starts.map((start) => {
      const end = next(start);
      const members = dated.filter((u) => u.createdAt! >= start && u.createdAt! < end);
      const last = Math.max(...members.map((u) => u.createdAt!));
      const cells = starts.map((_, k): CohortCell => {
        // Close pour tous : la cohorte est finie (personne ne peut plus y entrer) et son dernier
        // inscrit a fini sa fenêtre k. Un mois de 31 jours dépasse la fenêtre de 30 : sans la
        // première condition, le 31, le mois en cours afficherait M+0.
        if (!members.length || end > now || last + (k + 1) * span > now) return null;
        const active = members.filter((u) => activeIn(u.id, u.createdAt! + k * span, u.createdAt! + (k + 1) * span)).length;
        return { active, rate: active / members.length };
      });
      return { start, end, size: members.length, cells };
    });
  const week = zurichWeek(now);
  const weekStarts = Array.from({ length: WEEKLY_COHORTS }, (_, i) => addDays(week, -7 * (WEEKLY_COHORTS - 1 - i)));
  const monthStarts = Array.from({ length: MONTHLY_COHORTS }, (_, i) => zurichMonth(now, i - (MONTHLY_COHORTS - 1)));

  return {
    series: series(p.buckets),
    prevSeries: p.prevBuckets.length ? series(p.prevBuckets) : [],
    dau: distinct(now - D, now + 1),
    wau: distinct(now - 7 * D, now + 1),
    mau,
    stickiness: mau ? daily.reduce((a, b) => a + b, 0) / 30 / mau : null,
    weekly: cohorts(weekStarts, 7 * D, (s) => addDays(s, 7)),
    monthly: cohorts(monthStarts, 30 * D, (s) => zurichMonth(s, 1)),
  };
}
