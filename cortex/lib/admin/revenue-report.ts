/**
 * CONSOLE ADMIN — page Revenus, pure : ce que le MRR (lib/admin/revenue) et les paiements
 * (lib/billing/revenue, en dollars) permettent de dire sans rien inventer.
 *
 *  - abonnés, MRR, ARR (= MRR × 12), ARPU (MRR / abonné) à un instant ;
 *  - taux de perte mensuel (abonnés perdus / abonnés en début de mois, sur les 3 derniers mois) et
 *    LTV = ARPU / taux, seulement si la base cumulée atteint CHURN_MIN_BASE (sinon null : un taux
 *    sur deux abonnés ne veut rien dire) et si une perte a été observée (sinon la LTV serait infinie) ;
 *  - passage du brut au net : brut − remboursés et contestés − TVA de ce qui est gardé − frais
 *    Stripe (frais de litige compris) = net, au centime d'arrondi près (chaque ligne est arrondie) ;
 *  - mouvements du MRR tranche par tranche (lib/admin/movements) ;
 *  - prévision à 3 mois : gain net moyen de MRR par mois (3 mois au plus) prolongé en ligne droite,
 *    jamais sous zéro (une croissance composée sur une petite base donne des chiffres absurdes) ;
 *    sans un mois de ventes à des clients, MRR constant ; packs (hors taxes, avant frais, comme le
 *    MRR) à leur moyenne des 90 derniers jours, ou depuis la première vente si elle est plus récente.
 */
import { mrrMovements, type Movements } from "./movements";
import { bucketEnd, type Period } from "./period";
import { mrrAtIndexed, mrrByUserAt, round2, type MrrIndex } from "./revenue";

const DAY = 86_400_000;
const MONTH = 30 * DAY;
/** Base cumulée minimale (abonnés-mois sur 3 mois) pour publier un taux de perte : 5 abonnés en moyenne. */
export const CHURN_MIN_BASE = 15;

export type SubscriptionSummary = {
  mrr: number;
  subscribers: number;
  arr: number;
  arpu: number | null;
  churn: { lost: number; base: number; rate: number | null };
  ltv: number | null;
};

export function subscriptionSummary(index: MrrIndex, now: number): SubscriptionSummary {
  const mrr = mrrAtIndexed(index, now);
  const subscribers = mrrByUserAt(index, now).size;
  const arpu = subscribers ? round2(mrr / subscribers) : null;
  let lost = 0;
  let base = 0;
  for (let k = 3; k >= 1; k--) {
    const from = now - k * MONTH;
    base += mrrByUserAt(index, from).size;
    lost += mrrMovements(index, from, from + MONTH).counts.churn;
  }
  const rate = base >= CHURN_MIN_BASE ? lost / base : null;
  return { mrr, subscribers, arr: round2(mrr * 12), arpu, churn: { lost, base, rate }, ltv: arpu !== null && rate ? round2(arpu / rate) : null };
}

export type BreakdownPayment = { kind: "pack" | "subscription"; paidAt: number; grossUsd: number; refundedUsd: number; basisUsd: number; netUsd: number };
export type KindTotals = { count: number; grossUsd: number; netUsd: number };
export type RevenueBreakdown = {
  grossUsd: number; refundedUsd: number; taxUsd: number; feeUsd: number; netUsd: number; count: number;
  byKind: Record<"pack" | "subscription", KindTotals>;
};

export function revenueBreakdown(payments: BreakdownPayment[], [a, b]: [number, number]): RevenueBreakdown {
  const inside = payments.filter((p) => p.paidAt >= a && p.paidAt <= b);
  const sum = (f: (p: BreakdownPayment) => number) => round2(inside.reduce((s, p) => s + f(p), 0));
  const kind = (k: "pack" | "subscription"): KindTotals => {
    const xs = inside.filter((p) => p.kind === k);
    return { count: xs.length, grossUsd: round2(xs.reduce((s, p) => s + p.grossUsd, 0)), netUsd: round2(xs.reduce((s, p) => s + p.netUsd, 0)) };
  };
  return {
    grossUsd: sum((p) => p.grossUsd),
    refundedUsd: sum((p) => p.refundedUsd),
    taxUsd: sum((p) => p.grossUsd - p.refundedUsd - p.basisUsd),
    feeUsd: sum((p) => p.basisUsd - p.netUsd),
    netUsd: sum((p) => p.netUsd),
    count: inside.length,
    byKind: { pack: kind("pack"), subscription: kind("subscription") },
  };
}

/** Mouvements du MRR de chaque tranche, enchaînés sans trou : de la fin de la tranche d'avant à la fin de celle-ci. */
export function movementSeries(index: MrrIndex, p: Period): Movements[] {
  return p.buckets.map((b) => mrrMovements(index, b - 1, Math.min(bucketEnd(b, p.bucket) - 1, p.end)));
}

export type ForecastMonth = { offset: 1 | 2 | 3; at: number; mrr: number; packs: number; total: number };
export type Forecast = {
  /** Gain net moyen de MRR par mois de 30 jours (négatif si le MRR baisse). */
  monthlyGain: number;
  /** Mois d'historique qui portent la tendance (0 à 3). */
  history: number;
  packsPerMonth: number;
  /** Jours d'historique de la moyenne des packs (90 au plus). */
  packDays: number;
  mrrNow: number;
  months: ForecastMonth[];
};

export function forecast(index: MrrIndex, packs: Array<{ kind: string; paidAt: number; basisUsd: number }>, now: number, salesStart: number | null): Forecast {
  const at = (k: number) => mrrAtIndexed(index, now - k * MONTH);
  // Mois complets depuis la première vente à un client (pas l'inscription du propriétaire), 3 au plus.
  const history = salesStart === null ? 0 : Math.min(3, Math.max(0, Math.floor((now - salesStart) / MONTH)));
  const mrrNow = at(0);
  const gain = history > 0 ? (mrrNow - at(history)) / history : 0;
  // Packs hors taxes et avant frais Stripe, la même base que le MRR : le total du mois additionne des pareils.
  const packDays = salesStart === null ? 0 : Math.min(90, Math.max(0, Math.ceil((now - salesStart) / DAY)));
  const packSum = packs.filter((p) => p.kind === "pack" && p.paidAt > now - packDays * DAY && p.paidAt <= now).reduce((s, p) => s + p.basisUsd, 0);
  const packsPerMonth = packDays > 0 ? round2((packSum / packDays) * 30) : 0;
  const months = ([1, 2, 3] as const).map((offset) => {
    const mrr = round2(Math.max(0, mrrNow + gain * offset));
    return { offset, at: now + offset * MONTH, mrr, packs: packsPerMonth, total: round2(mrr + packsPerMonth) };
  });
  return { monthlyGain: round2(gain), history, packsPerMonth, packDays, mrrNow, months };
}
