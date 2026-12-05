/**
 * CONSOLE ADMIN — les huit métriques nord du cockpit, pures (faits lus par lib/admin/facts).
 *
 * Deux natures de métrique, comparées chacune à la période précédente (lib/admin/period) :
 *  - les FLUX (encaissé, payants, inscrits, marge) se somment sur la fenêtre ;
 *  - les STOCKS (MRR) se lisent à la fin de la fenêtre, et leur série à la fin de chaque tranche.
 * Les taux (activation, rétention S+4) se calculent sur les comptes que la fenêtre concerne et
 * disent sur combien de comptes ils reposent (`detail.base`) : un 100 % sur un compte n'est pas
 * un 100 % sur cent.
 *
 * Tout ce qui est « chiffre d'affaires » exclut les comptes internes (propriétaire, relecteurs,
 * personas de test) : ils restent visibles dans la table des comptes.
 */
import { bucketEnd, type Period } from "./period";
import { mrrAtIndexed, mrrByUserAt, round2 } from "./revenue";
import type { CockpitInput, FactUser } from "./types";

const DAY = 86_400_000;
const MIN = 60_000;
/** Délai d'activation : première génération au plus tard 7 jours après l'inscription. */
export const ACTIVATION_DAYS = 7;
/** Fenêtre minimale de la rétention S+4 : sur 24 h ou 7 j, presque aucun compte n'atteint sa 4e semaine. */
const RETENTION_MIN_WINDOW_DAYS = 28;
/** « Actifs maintenant » : une trace dans les 15 dernières minutes. */
export const ACTIVE_NOW_MINUTES = 15;

export type CockpitKey = "mrr" | "revenue" | "payers" | "signups" | "activation" | "retention" | "margin" | "active";

export type CockpitMetric = {
  key: CockpitKey;
  value: number | null;
  previous: number | null;
  /** Une valeur par tranche de la période (null : rien à mesurer dans la tranche). */
  series: Array<number | null>;
  prevSeries: Array<number | null>;
  detail?: Record<string, number | null>;
  /** Taux : chaque point de la série est le taux sur ces N jours glissants (un taux par jour sur trois comptes ne dit rien). */
  rollingDays?: number;
};

export type Cockpit = { metrics: CockpitMetric[] };

type Window = [number, number];

export function computeCockpit(f: CockpitInput, p: Period): Cockpit {
  const clients = f.users.filter((u) => !u.internal);
  const clientIds = new Set(clients.map((u) => u.id));
  const ownerIds = new Set(f.users.filter((u) => u.owner).map((u) => u.id));
  const cur: Window = [p.start, p.end];
  const prev: Window | null = p.prevStart !== null && p.prevEnd !== null ? [p.prevStart, p.prevEnd] : null;
  // Tranches complètes de la période précédente : la courbe de comparaison se dessine en entier.
  const prevWindows = (fn: (w: Window) => number | null) => (prev ? p.prevBuckets.map((b) => fn([b, bucketEnd(b, p.bucket) - 1])) : []);
  const curWindows = (fn: (w: Window) => number | null) => p.buckets.map((b) => fn([b, Math.min(bucketEnd(b, p.bucket) - 1, p.end)]));
  // Taux glissant : à la fin de chaque tranche, le taux sur les `days` jours qui précèdent.
  const rolling = (fn: (w: Window) => number | null, days: number) => ({
    series: p.buckets.map((b) => {
      const e = Math.min(bucketEnd(b, p.bucket) - 1, p.end);
      return fn([e - days * DAY, e]);
    }),
    prevSeries: prev ? p.prevBuckets.map((b) => fn([bucketEnd(b, p.bucket) - 1 - days * DAY, bucketEnd(b, p.bucket) - 1])) : [],
    rollingDays: days,
  });
  const flow = (key: CockpitKey, fn: (w: Window) => number | null, detail?: CockpitMetric["detail"]): CockpitMetric => ({
    key, value: fn(cur), previous: prev ? fn(prev) : null, series: curWindows(fn), prevSeries: prevWindows(fn), ...(detail ? { detail } : {}),
  });

  const inside = (t: number | null, [a, b]: Window) => t !== null && t >= a && t <= b;
  const payments = f.payments.filter((x) => clientIds.has(x.userId));
  const revenue = (w: Window) => round2(sum(payments.filter((x) => inside(x.paidAt, w)).map((x) => x.netUsd)));
  const payers = (w: Window) => new Set(payments.filter((x) => x.grossUsd > 0 && inside(x.paidAt, w)).map((x) => x.userId)).size;
  const dated = clients.filter((u) => u.createdAt !== null && !u.createdEstimated);
  const signups = (w: Window) => dated.filter((u) => inside(u.createdAt, w)).length;

  const activated = (u: FactUser) => u.firstGenerationAt !== null && u.firstGenerationAt - u.createdAt! <= ACTIVATION_DAYS * DAY;
  const activation = (w: Window) => {
    const base = dated.filter((u) => inside(u.createdAt, w));
    return base.length ? base.filter(activated).length / base.length : null;
  };
  const curBase = dated.filter((u) => inside(u.createdAt, cur));
  const pending = curBase.filter((u) => !activated(u) && u.createdAt! + ACTIVATION_DAYS * DAY > f.now).length;

  const activityBy = new Map<string, number[]>();
  for (const a of [...f.activity, ...f.costs]) {
    if (!clientIds.has(a.userId)) continue;
    const list = activityBy.get(a.userId) ?? [];
    list.push(a.at);
    activityBy.set(a.userId, list);
  }
  const activeBetween = (userId: string, a: number, b: number) => (activityBy.get(userId) ?? []).some((t) => t >= a && t < b);
  /** Comptes dont la 4e semaine (jours 28 à 35) s'est close dans la fenêtre. */
  const matured = ([a, b]: Window) => dated.filter((u) => inside(u.createdAt! + 35 * DAY, [a, b]));
  const retained = (u: FactUser) => activeBetween(u.id, u.createdAt! + 28 * DAY, u.createdAt! + 35 * DAY);
  const widen = ([a, b]: Window): Window => [Math.min(a, b - RETENTION_MIN_WINDOW_DAYS * DAY), b];
  const retention = (w: Window) => {
    const base = matured(w);
    return base.length ? base.filter(retained).length / base.length : null;
  };

  const costs = f.costs.filter((c) => clientIds.has(c.userId));
  const cost = (w: Window) => sum(costs.filter((c) => inside(c.at, w)).map((c) => c.usd));
  const ownerCost = sum(f.costs.filter((c) => ownerIds.has(c.userId) && inside(c.at, cur)).map((c) => c.usd));
  const margin = (w: Window) => round2(revenue(w) - cost(w));

  const activeIn = ([a, b]: Window) => {
    const seen = new Set<string>();
    for (const [userId, times] of activityBy) if (times.some((t) => t >= a && t <= b)) seen.add(userId);
    return seen.size;
  };
  const activeNow = clients.filter((u) => u.lastActiveAt !== null && u.lastActiveAt >= f.now - ACTIVE_NOW_MINUTES * MIN).length;

  const mrrSeries = p.buckets.map((b) => mrrAtIndexed(f.mrr, Math.min(bucketEnd(b, p.bucket) - 1, p.end)));
  const metrics: CockpitMetric[] = [
    {
      key: "mrr",
      value: mrrAtIndexed(f.mrr, p.end),
      previous: prev ? mrrAtIndexed(f.mrr, prev[1]) : null,
      series: mrrSeries,
      prevSeries: prev ? p.prevBuckets.map((b) => mrrAtIndexed(f.mrr, bucketEnd(b, p.bucket) - 1)) : [],
      detail: { subscribers: mrrByUserAt(f.mrr, p.end).size },
    },
    flow("revenue", revenue, { grossUsd: round2(sum(payments.filter((x) => inside(x.paidAt, cur)).map((x) => x.grossUsd))) }),
    flow("payers", payers),
    flow("signups", signups, { total: clients.length }),
    { ...flow("activation", activation, { base: curBase.length, pending }), ...rolling(activation, ACTIVATION_DAYS) },
    {
      key: "retention",
      value: retention(widen(cur)),
      previous: prev ? retention(widen(prev)) : null,
      ...rolling(retention, RETENTION_MIN_WINDOW_DAYS),
      detail: { base: matured(widen(cur)).length, windowStart: widen(cur)[0] },
    },
    flow("margin", margin, { revenueUsd: revenue(cur), costUsd: round2(cost(cur)), ownerCostUsd: round2(ownerCost) }),
    {
      key: "active",
      value: activeNow,
      previous: null,
      series: curWindows(activeIn),
      prevSeries: [],
      detail: { day: activeIn([f.now - DAY, f.now]), week: activeIn([f.now - 7 * DAY, f.now]), month: activeIn([f.now - 30 * DAY, f.now]) },
    },
  ];
  return { metrics };
}

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
