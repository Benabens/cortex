// i18n-allow-file: console interne du seul propriétaire (404 pour tout autre compte), en français
/**
 * CONSOLE ADMIN — ce que la fiche d'un compte lit en plus des faits communs, en LECTURE SEULE.
 * Pas de getBalance / subscriptionCredits ici : ils créditent l'inscription ou ouvrent la fenêtre
 * mensuelle d'un annuel au passage. Regarder un compte ne doit rien lui écrire.
 */
import { authGet } from "@/db/auth-store";
import { OFFERED_CREDIT_SQL } from "@/lib/billing/budget";
import { DELTA_CENTI, getSubscription, ledgerBalanceCenti, listTransactions, subscriptionLive, type SubRow } from "@/lib/billing/credits";
import { listAudit, type AuditEntry } from "./grant";

export type LedgerLine = { delta: number; reason: string; ref: string | null; at: string };
export type AccountDetail = {
  /** Solde du ledger en centièmes (achetés + offerts, dépenses déduites). */
  ledgerCenti: number;
  /** Crédits offerts reçus depuis l'inscription, en centièmes (inscription, gestes, rendus après échec). */
  offeredCenti: number;
  /** Reste du mois d'abonnement au dernier calcul (centièmes), null sans abonnement en règle. */
  subscriptionCenti: number | null;
  subscription: Pick<SubRow, "status" | "plan" | "period_end" | "cancel_at_period_end"> | null;
  customerId: string | null;
  ledger: LedgerLine[];
  audit: AuditEntry[];
};

export async function readAccountDetail(userId: string): Promise<AccountDetail> {
  const [balance, offered, sub, customer, ledger, audit] = await Promise.all([
    ledgerBalanceCenti(userId),
    authGet<{ total: number | string | null }>(
      `SELECT coalesce(sum(${DELTA_CENTI}), 0) total FROM credit_transactions WHERE user_id = ? AND ${DELTA_CENTI} > 0 AND ${OFFERED_CREDIT_SQL}`, userId,
    ),
    getSubscription(userId),
    authGet<{ customer_id: string }>(`SELECT customer_id FROM stripe_customers WHERE user_id = ?`, userId),
    listTransactions(userId, 30),
    listAudit(userId),
  ]);
  const live = subscriptionLive(sub);
  return {
    ledgerCenti: balance,
    offeredCenti: Number(offered?.total ?? 0),
    subscriptionCenti: live ? Math.max(0, Number(sub!.remaining) || 0) : null,
    subscription: sub ? { status: sub.status, plan: sub.plan, period_end: sub.period_end, cancel_at_period_end: sub.cancel_at_period_end } : null,
    customerId: customer?.customer_id ?? sub?.customer_id ?? null,
    ledger: ledger.map((l) => ({ delta: Number(l.delta), reason: l.reason, ref: l.ref, at: l.created_at })),
    audit,
  };
}
