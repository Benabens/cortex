/**
 * CONSOLE ADMIN — économie unitaire, pure (faits lus par lib/admin/facts).
 *
 *  - coût du modèle par modèle et par type de génération (le job qui a lancé l'appel : préfixe de
 *    llm_usage.call_site, « exam:writeExam » → exam ; un appel hors job est « hors job ») ;
 *  - marge par formule (formule ACTUELLE du compte : l'historique des formules n'est pas gardé ;
 *    un ancien abonné sans pack est « abonnement terminé », pas gratuit) ;
 *  - marge de chaque compte depuis toujours, et ceux qui ont payé mais coûtent plus (règle de Ben :
 *    un compte reste en bénéfice) ;
 *  - projection de la dépense du mois (mois calendaire UTC, comme le plafond SPEND_CAP_USD).
 * Montants en dollars ; le coût est celui de llm_usage.cost_usd (estimé à l'appel).
 */
import type { PlanKey } from "./metrics";
import { round2 } from "./revenue";
import type { FactCost, FactPayment, FactUser } from "./types";

const DAY = 86_400_000;

/** Coût du modèle agrégé par compte, modèle, site d'appel et jour UTC. */
export type UsageRow = { userId: string; day: number; model: string; site: string | null; usd: number; calls: number };

export type Share = { key: string; usd: number; calls: number; share: number };
export type CostBreakdown = { total: number; calls: number; accounts: number; perAccount: number | null; byModel: Share[]; byType: Share[]; byAccount: Share[] };

export const typeOfSite = (site: string | null): string => {
  const i = site?.indexOf(":") ?? -1;
  return site && i > 0 ? site.slice(0, i) : "hors job";
};

const within = (t: number, [a, b]: [number, number]) => t >= a && t <= b;

function shares(rows: UsageRow[], keyOf: (r: UsageRow) => string, total: number): Share[] {
  const acc = new Map<string, { usd: number; calls: number }>();
  for (const r of rows) {
    const k = keyOf(r);
    const cur = acc.get(k) ?? { usd: 0, calls: 0 };
    cur.usd += r.usd;
    cur.calls += r.calls;
    acc.set(k, cur);
  }
  return [...acc]
    .map(([key, v]) => ({ key, usd: round2(v.usd), calls: v.calls, share: total > 0 ? v.usd / total : 0 }))
    .sort((a, b) => b.usd - a.usd || a.key.localeCompare(b.key));
}

/** Coût des comptes `clients` sur la fenêtre, par modèle, par type et par compte. */
export function costBreakdown(usage: UsageRow[], w: [number, number], clients: Set<string>): CostBreakdown {
  const rows = usage.filter((r) => clients.has(r.userId) && within(r.day, w));
  const total = rows.reduce((s, r) => s + r.usd, 0);
  const accounts = new Set(rows.filter((r) => r.usd > 0).map((r) => r.userId)).size;
  return {
    total: round2(total),
    calls: rows.reduce((s, r) => s + r.calls, 0),
    accounts,
    perAccount: accounts ? round2(total / accounts) : null,
    byModel: shares(rows, (r) => r.model, total),
    byType: shares(rows, (r) => typeOfSite(r.site), total),
    byAccount: shares(rows, (r) => r.userId, total),
  };
}

/** Formule actuelle : Pro ; sinon pack acheté ; sinon abonnement passé (« lapsed ») ; sinon gratuit (n'a jamais payé). */
export type PlanBucket = "free" | "pack" | "lapsed" | PlanKey;
export const PLAN_BUCKETS: readonly PlanBucket[] = ["free", "pack", "lapsed", "pro_monthly", "pro_yearly"];
export type PlanMargin = { plan: PlanBucket; accounts: number; revenueUsd: number; costUsd: number; marginUsd: number };

type Buyers = { pack: Set<string>; subscription: Set<string> };

function buyersOf(payments: FactPayment[]): Buyers {
  const paid = (kind: FactPayment["kind"]) => new Set(payments.filter((p) => p.kind === kind && p.grossUsd > 0).map((p) => p.userId));
  return { pack: paid("pack"), subscription: paid("subscription") };
}

/**
 * Encaissé net de chaque compte qui a payé un jour. Payeur = au moins un paiement réel (brut > 0) :
 * un remboursement intégral ne le sort pas de la règle. Son net compte toutes ses lignes, frais sans
 * paiement compris (litige, Billing). Même règle pour la page et l'alerte paying_loss.
 */
export function collectedByUser(payments: FactPayment[]): Map<string, number> {
  const payers = new Set(payments.filter((p) => p.grossUsd > 0).map((p) => p.userId));
  const out = new Map<string, number>();
  for (const p of payments) if (payers.has(p.userId)) out.set(p.userId, (out.get(p.userId) ?? 0) + p.netUsd);
  for (const [k, v] of out) out.set(k, round2(v));
  return out;
}

function planOf(u: FactUser, buyers: Buyers): PlanBucket {
  if (u.plan === "pro_monthly" || u.plan === "pro_yearly") return u.plan;
  return buyers.pack.has(u.id) ? "pack" : buyers.subscription.has(u.id) ? "lapsed" : "free";
}

/** Formule actuelle de chaque compte (internes compris : la table des comptes les montre). */
export function planBuckets(users: FactUser[], payments: FactPayment[]): Map<string, PlanBucket> {
  const buyers = buyersOf(payments);
  return new Map(users.map((u) => [u.id, planOf(u, buyers)]));
}

/**
 * Encaissé net et coût du modèle de la fenêtre, par formule actuelle (comptes clients). Le coût vient
 * de l'agrégat horaire : les deux sommes couvrent la même fenêtre, à l'heure près.
 */
export function marginByPlan(users: FactUser[], payments: FactPayment[], costs: FactCost[], w: [number, number]): PlanMargin[] {
  const clients = users.filter((u) => !u.internal);
  const buyers = buyersOf(payments);
  const bucket = new Map(clients.map((u) => [u.id, planOf(u, buyers)]));
  const out = new Map<PlanBucket, PlanMargin>(PLAN_BUCKETS.map((plan) => [plan, { plan, accounts: 0, revenueUsd: 0, costUsd: 0, marginUsd: 0 }]));
  for (const plan of bucket.values()) out.get(plan)!.accounts += 1;
  for (const p of payments) {
    const plan = bucket.get(p.userId);
    if (plan && within(p.paidAt, w)) out.get(plan)!.revenueUsd += p.netUsd;
  }
  for (const c of costs) {
    const plan = bucket.get(c.userId);
    if (plan && within(c.at, w)) out.get(plan)!.costUsd += c.usd;
  }
  return PLAN_BUCKETS.map((plan) => {
    const m = out.get(plan)!;
    return { ...m, revenueUsd: round2(m.revenueUsd), costUsd: round2(m.costUsd), marginUsd: round2(m.revenueUsd - m.costUsd) };
  });
}

export type AccountEconomics = {
  userId: string;
  email: string | null;
  plan: PlanBucket;
  collectedUsd: number;
  costUsd: number;
  marginUsd: number;
  /** A payé un jour et a coûté plus que son encaissé net : la règle de Ben est enfreinte. */
  losing: boolean;
  lastCostAt: number | null;
};

/** Chaque compte client depuis toujours : ceux en perte d'abord, puis le moins rentable en tête. */
export function accountsEconomics(users: FactUser[], payments: FactPayment[], usage: UsageRow[]): AccountEconomics[] {
  const clients = users.filter((u) => !u.internal);
  const buyers = buyersOf(payments);
  const collected = collectedByUser(payments);
  const cost = new Map<string, number>();
  const last = new Map<string, number>();
  for (const r of usage) {
    cost.set(r.userId, (cost.get(r.userId) ?? 0) + r.usd);
    last.set(r.userId, Math.max(last.get(r.userId) ?? 0, r.day));
  }
  return clients
    .map((u) => {
      const c = collected.get(u.id) ?? 0;
      const k = cost.get(u.id) ?? 0;
      return {
        userId: u.id, email: u.email, plan: planOf(u, buyers),
        collectedUsd: round2(c), costUsd: round2(k), marginUsd: round2(c - k),
        losing: collected.has(u.id) && k > Math.max(0, c),
        lastCostAt: last.get(u.id) ?? null,
      };
    })
    .sort((a, b) => Number(b.losing) - Number(a.losing) || a.marginUsd - b.marginUsd || a.userId.localeCompare(b.userId));
}

export type MonthProjection = { monthUsd: number; projectedUsd: number | null; elapsedDays: number; daysInMonth: number; monthStart: number };

/** Dépense du mois calendaire UTC et sa projection au rythme des jours écoulés (rien avant un jour entier). */
export function monthProjection(monthUsd: number, now: number): MonthProjection {
  const n = new Date(now);
  const monthStart = Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), 1);
  const daysInMonth = Math.round((Date.UTC(n.getUTCFullYear(), n.getUTCMonth() + 1, 1) - monthStart) / DAY);
  const elapsed = (now - monthStart) / DAY;
  return {
    monthUsd: round2(monthUsd),
    projectedUsd: elapsed >= 1 ? round2((monthUsd / elapsed) * daysInMonth) : null,
    elapsedDays: Math.round(elapsed * 10) / 10,
    daysInMonth,
    monthStart,
  };
}
