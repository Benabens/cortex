/**
 * CONSOLE ADMIN — revenus récurrents, purs (aucune lecture de base).
 *
 * Le MRR est reconstruit depuis les factures d'abonnement encaissées (webhook invoice.paid →
 * stripe_payments), comme le fait ChartMogul : l'état des abonnements ne dit que « maintenant »,
 * les factures donnent le MRR à toute date, donc sa courbe et ses mouvements.
 *  - une facture couvre son intervalle (mois, ou année ramenée au mois), à partir de son paiement ;
 *  - sa base est hors taxes et hors part remboursée ou contestée (`basisUsd`, en dollars comme le
 *    coût du modèle : lib/billing/revenue) ;
 *  - un renouvellement encaissé jusqu'à GRACE_DAYS après la fin garde la continuité ;
 *  - un désabonnement (statut canceled) arrête la contribution à sa date.
 */

const DAY = 86_400_000;
/** Retard toléré d'un renouvellement (relance de paiement, décalage du webhook). */
export const GRACE_DAYS = 3;

export type Interval = "month" | "year";
export type MrrInvoice = { userId: string; paidAt: number; basisUsd: number; interval: Interval };
export type MrrSubscription = { userId: string; status: string; statusAt: number | null };
export type CatalogPrice = { amountCents: number; currency: string; interval: Interval };

/** Couverture d'une facture : un mois de calendrier ≈ 31 jours, une année 366 jours, plus la grâce. */
function coverageEnd(inv: MrrInvoice): number {
  return inv.paidAt + ((inv.interval === "year" ? 366 : 31) + GRACE_DAYS) * DAY;
}

/** Contribution d'un compte au MRR à l'instant `t`, depuis ses factures triées par date. */
function userMrrAt(invoices: MrrInvoice[], sub: MrrSubscription | undefined, t: number): number {
  let last: MrrInvoice | null = null;
  for (const inv of invoices) {
    if (inv.paidAt > t) break;
    last = inv;
  }
  if (!last || t >= coverageEnd(last)) return 0;
  if (sub && sub.status === "canceled" && sub.statusAt !== null && sub.statusAt >= last.paidAt && sub.statusAt <= t) return 0;
  return last.interval === "year" ? last.basisUsd / 12 : last.basisUsd;
}

export type MrrIndex = { byUser: Map<string, MrrInvoice[]>; subs: Map<string, MrrSubscription> };

/** Index des factures par compte (triées), à construire une fois pour une série de dates. */
export function indexMrr(invoices: MrrInvoice[], subs: MrrSubscription[], excluded: Set<string> = new Set()): MrrIndex {
  const byUser = new Map<string, MrrInvoice[]>();
  for (const inv of invoices) {
    if (excluded.has(inv.userId)) continue;
    const list = byUser.get(inv.userId) ?? [];
    list.push(inv);
    byUser.set(inv.userId, list);
  }
  for (const list of byUser.values()) list.sort((a, b) => a.paidAt - b.paidAt);
  return { byUser, subs: new Map(subs.map((s) => [s.userId, s])) };
}

/** MRR de chaque compte à l'instant `t` (comptes à 0 omis). */
export function mrrByUserAt(index: MrrIndex, t: number): Map<string, number> {
  const out = new Map<string, number>();
  for (const [userId, list] of index.byUser) {
    const v = userMrrAt(list, index.subs.get(userId), t);
    if (v > 0) out.set(userId, v);
  }
  return out;
}

export function mrrAtIndexed(index: MrrIndex, t: number): number {
  let sum = 0;
  for (const v of mrrByUserAt(index, t).values()) sum += v;
  return round2(sum);
}

/** MRR total à l'instant `t`, hors comptes exclus (le propriétaire). */
export function mrrAt(invoices: MrrInvoice[], subs: MrrSubscription[], t: number, excluded: Set<string> = new Set()): number {
  return mrrAtIndexed(indexMrr(invoices, subs, excluded), t);
}

/**
 * Intervalle d'une facture d'abonnement : celui du prix Stripe au même montant et dans la même
 * devise, sinon la formule actuelle du compte (prorata, ancien prix), sinon le mois — l'hypothèse
 * prudente : un montant annuel compté au mois gonflerait le MRR, l'inverse le sous-estime.
 */
export function invoiceInterval(
  inv: { amountCents: number; currency: string },
  prices: CatalogPrice[],
  plan: string | null,
): Interval {
  const cur = inv.currency.toLowerCase();
  const match = prices.find((p) => p.currency.toLowerCase() === cur && p.amountCents === inv.amountCents);
  if (match) return match.interval;
  return plan === "pro_yearly" ? "year" : "month";
}

export const round2 = (x: number) => Math.round(x * 100) / 100;
