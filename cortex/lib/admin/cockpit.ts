/**
 * CONSOLE ADMIN — les huit métriques nord du cockpit, pures (faits lus par lib/admin/facts).
 *
 * Trois natures de métrique, comparées chacune à la période précédente (lib/admin/period) :
 *  - les FLUX (encaissé, inscrits, marge) se somment sur la fenêtre ;
 *  - les STOCKS (MRR, payants sur 30 jours) se lisent à la fin de la fenêtre, et leur série à la
 *    fin de chaque tranche ;
 *  - les TAUX (activation, rétention S+4) portent sur des cohortes dont la fenêtre d'observation
 *    est close (jamais de comptes encore « en cours » face à des cohortes finies) et disent sur
 *    combien de comptes ils reposent (`detail.base`). Une période plus courte que cette fenêtre
 *    est élargie, et comparée à la fenêtre d'avant de même longueur, sans recouvrement.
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
/** « Payants » : comptes avec un paiement non remboursé dans les 30 jours qui précèdent. */
export const PAYERS_DAYS = 30;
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
  /** Chaque point de la série porte sur ces N jours glissants (un taux par jour sur trois comptes ne dit rien). */
  rollingDays?: number;
  /** Fenêtre élargie : la comparaison est à N jours avant (et non à la période précédente). */
  prevOffsetDays?: number;
};

export type Cockpit = { metrics: CockpitMetric[] };

type Window = [number, number];

export function computeCockpit(f: CockpitInput, p: Period): Cockpit {
  const clients = f.users.filter((u) => !u.internal);
  const clientIds = new Set(clients.map((u) => u.id));
  const cur: Window = [p.start, p.end];
  const prev: Window | null = p.prevStart !== null && p.prevEnd !== null ? [p.prevStart, p.prevEnd] : null;
  // Tranches complètes de la période précédente : la courbe de comparaison se dessine en entier.
  const prevWindows = (fn: (w: Window) => number | null) => (prev ? p.prevBuckets.map((b) => fn([b, bucketEnd(b, p.bucket) - 1])) : []);
  const curWindows = (fn: (w: Window) => number | null) => p.buckets.map((b) => fn([b, Math.min(bucketEnd(b, p.bucket) - 1, p.end)]));
  const endOf = (b: number) => Math.min(bucketEnd(b, p.bucket) - 1, p.end);
  /** Fenêtre d'au moins `minDays` jours ; élargie, elle se compare aux `minDays` jours d'avant. */
  const widened = (minDays: number): { cur: Window; prev: Window | null; offset: number | null } => {
    const len = minDays * DAY;
    if (cur[1] - cur[0] >= len) return { cur, prev, offset: null };
    const w: Window = [cur[1] - len, cur[1]];
    return { cur: w, prev: prev ? [w[0] - len, w[0]] : null, offset: len };
  };
  // Série glissante : à la fin de chaque tranche, la mesure sur les `days` jours qui précèdent.
  const rolling = (fn: (w: Window) => number | null, days: number, offset: number | null = null) => ({
    series: p.buckets.map((b) => fn([endOf(b) - days * DAY, endOf(b)])),
    prevSeries: !prev
      ? []
      : offset !== null
        ? p.buckets.map((b) => fn([endOf(b) - offset - days * DAY, endOf(b) - offset]))
        : p.prevBuckets.map((b) => fn([bucketEnd(b, p.bucket) - 1 - days * DAY, bucketEnd(b, p.bucket) - 1])),
    rollingDays: days,
    ...(offset !== null && prev ? { prevOffsetDays: Math.round(offset / DAY) } : {}),
  });
  const flow = (key: CockpitKey, fn: (w: Window) => number | null, detail?: CockpitMetric["detail"]): CockpitMetric => ({
    key, value: fn(cur), previous: prev ? fn(prev) : null, series: curWindows(fn), prevSeries: prevWindows(fn), ...(detail ? { detail } : {}),
  });

  const inside = (t: number | null, [a, b]: Window) => t !== null && t >= a && t <= b;
  const payments = f.payments.filter((x) => clientIds.has(x.userId));
  const revenue = (w: Window) => round2(sum(payments.filter((x) => inside(x.paidAt, w)).map((x) => x.netUsd)));
  // Un paiement remboursé en entier (net nul) ne fait pas un payant.
  const payers = (w: Window) => new Set(payments.filter((x) => x.netUsd > 0 && inside(x.paidAt, w)).map((x) => x.userId)).size;
  const dated = clients.filter((u) => u.createdAt !== null && !u.createdEstimated);
  const signups = (w: Window) => dated.filter((u) => inside(u.createdAt, w)).length;

  const activated = (u: FactUser) => u.firstGenerationAt !== null && u.firstGenerationAt - u.createdAt! <= ACTIVATION_DAYS * DAY;
  /** Inscrits dont les 7 jours d'activation se sont écoulés dans la fenêtre. */
  const activationCohort = ([a, b]: Window) => dated.filter((u) => inside(u.createdAt! + ACTIVATION_DAYS * DAY, [a, b]));
  const activation = (w: Window) => {
    const base = activationCohort(w);
    return base.length ? base.filter(activated).length / base.length : null;
  };
  const act = widened(ACTIVATION_DAYS);
  // Inscrits encore dans leurs 7 jours et pas encore activés : ni succès ni échec, montrés à part.
  const pending = dated.filter((u) => u.createdAt! + ACTIVATION_DAYS * DAY > f.now && !activated(u)).length;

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
  const ret = widened(RETENTION_MIN_WINDOW_DAYS);
  const retention = (w: Window) => {
    const base = matured(w);
    return base.length ? base.filter(retained).length / base.length : null;
  };

  const costs = f.costs.filter((c) => clientIds.has(c.userId));
  const cost = (w: Window) => sum(costs.filter((c) => inside(c.at, w)).map((c) => c.usd));
  // Hors marge mais montré : propriétaire, relecteurs, personas de test, outil gratuit (compte technique).
  const asideCost = sum(f.costs.filter((c) => !clientIds.has(c.userId) && inside(c.at, cur)).map((c) => c.usd));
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
    {
      key: "payers",
      value: payers([p.end - PAYERS_DAYS * DAY, p.end]),
      previous: prev ? payers([prev[1] - PAYERS_DAYS * DAY, prev[1]]) : null,
      ...rolling(payers, PAYERS_DAYS),
    },
    flow("signups", signups, { total: clients.length }),
    {
      key: "activation",
      value: activation(act.cur),
      previous: act.prev ? activation(act.prev) : null,
      ...rolling(activation, ACTIVATION_DAYS, act.offset),
      detail: { base: activationCohort(act.cur).length, pending },
    },
    {
      key: "retention",
      value: retention(ret.cur),
      previous: ret.prev ? retention(ret.prev) : null,
      ...rolling(retention, RETENTION_MIN_WINDOW_DAYS, ret.offset),
      detail: { base: matured(ret.cur).length, windowStart: ret.cur[0] },
    },
    flow("margin", margin, { revenueUsd: revenue(cur), costUsd: round2(cost(cur)), asideUsd: round2(asideCost) }),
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
