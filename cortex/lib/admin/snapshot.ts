import { authAll } from "@/db/auth-store";
import type { SqlParam } from "@/db/q";
import { ownerUserIds } from "@/lib/billing/owner";
import { listUserPayments } from "@/lib/billing/revenue";
import { monthSpendUsd, spendCapUsd } from "@/lib/billing/usage";
import { stripePrices } from "@/lib/billing/offers";
import { PLANS } from "@/lib/billing/stripe-events";
import { readJobs } from "@/lib/ops-digest";
import { log } from "@/lib/metrics";
import {
  computeActivation, computeChurn, computeCosts, computeGrowth, computeMargin, computeMrr, computeRetention, computeRevenue,
  computeUsage, GENERATION_JOBS, type GenerationFact, type JobFact, type PaymentFact, type PlanKey, type PlanPrice,
  type SignupMethod, type SubscriptionFact, type UserFacts,
} from "./metrics";

/**
 * CONSOLE ADMIN — lecture des faits, depuis l'existant : le store global (comptes, coûts du
 * modèle dans llm_usage, quotas et canal dans gen_events, paiements, abonnements, OAuth du
 * connecteur), les jobs de tous les tenants (lecture du bilan d'exploitation, lib/ops-digest)
 * et les prix Stripe (lib/billing/offers, cache 10 min). LECTURE SEULE : aucune ligne écrite,
 * aucun tenant amorcé. Les calculs sont dans lib/admin/metrics.
 */

/** Horodatages du store : « AAAA-MM-JJ HH:MM:SS » (UTC) ou ISO ; null si illisible. */
export function parseStamp(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  if (v instanceof Date) return v.getTime();
  const s = String(v).trim().replace(" ", "T");
  const t = Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s : `${s}Z`);
  return Number.isFinite(t) ? t : null;
}

const minOf = (...xs: Array<number | null | undefined>) => {
  const v = xs.filter((x): x is number => typeof x === "number");
  return v.length ? Math.min(...v) : null;
};
const maxOf = (...xs: Array<number | null | undefined>) => {
  const v = xs.filter((x): x is number => typeof x === "number");
  return v.length ? Math.max(...v) : null;
};

function methodOf(stored: string | null, providers: string[]): SignupMethod {
  const all = [stored, ...providers].filter(Boolean) as string[];
  if (all.includes("google")) return "google";
  if (all.includes("review")) return "review";
  if (all.includes("e2e-test")) return "e2e";
  if (all.some((p) => p === "email" || p === "resend" || p === "nodemailer")) return "email";
  // Lien magique : Auth.js ne crée pas toujours de ligne `accounts` ; un compte sans fournisseur connu en vient.
  return all.length ? "unknown" : "email";
}

type Agg = { user_id: string; n?: number | string | null; first?: unknown; last?: unknown };
const byUser = <T extends { user_id: string }>(rows: T[]) => new Map(rows.map((r) => [r.user_id, r]));

/** Lecture tolérante : une table absente (base d'avant) ne doit pas faire tomber la console. */
async function rows<T>(sql: string, ...params: SqlParam[]): Promise<T[]> {
  try {
    return await authAll<T>(sql, ...params);
  } catch (e) {
    log("warn", "admin.read_failed", { message: e instanceof Error ? e.message.slice(0, 160) : String(e) });
    return [];
  }
}

export type AdminUserRow = {
  id: string;
  email: string | null;
  createdAt: number | null;
  createdEstimated: boolean;
  method: SignupMethod;
  mcp: boolean;
  country: string | null;
  plan: PlanKey | null;
  lastActiveAt: number | null;
  generations: number;
  courses: number;
  aiCostUsd: number;
  netRevenueUsd: number;
  marginUsd: number;
  loss: boolean;
  owner: boolean;
};

export type AdminDashboard = {
  generatedAt: number;
  growth: ReturnType<typeof computeGrowth>;
  activation: ReturnType<typeof computeActivation>;
  retention: ReturnType<typeof computeRetention>;
  revenue: ReturnType<typeof computeRevenue> & { mrr: ReturnType<typeof computeMrr>; churn: ReturnType<typeof computeChurn>; stripe: boolean };
  costs: ReturnType<typeof computeCosts>;
  usage: ReturnType<typeof computeUsage>;
  users: AdminUserRow[];
};

export async function readAdminDashboard(now = Date.now()): Promise<AdminDashboard> {
  const month = new Date(now).toISOString().slice(0, 7);
  const [
    users, accounts, grants, terms, courses, creations, ingests, indexed, costs, costDays, gens, seen, subs, payments, jobs, owners, prices, spent,
  ] = await Promise.all([
    rows<{ id: string; email: string | null; created_at: unknown; country: string | null; signup_method: string | null; last_login_at: unknown; intro_seen_at: unknown }>(
      `SELECT id, email, created_at, country, signup_method, last_login_at, intro_seen_at FROM users`),
    rows<{ user_id: string; provider: string }>(`SELECT user_id, provider FROM accounts`),
    rows<Agg>(`SELECT user_id, min(created_at) AS first, max(coalesce(last_used_at, created_at)) AS last FROM oauth_grants GROUP BY user_id`),
    rows<Agg>(`SELECT user_id, min(accepted_at) AS first FROM terms_acceptances GROUP BY user_id`),
    rows<Agg>(`SELECT owner_user_id AS user_id, count(*) AS n, min(created_at) AS first FROM courses GROUP BY owner_user_id`),
    rows<{ user_id: string; created_at: unknown }>(`SELECT user_id, created_at FROM course_creation_events`),
    rows<{ user_id: string; created_at: unknown }>(`SELECT user_id, created_at FROM gen_events WHERE bucket = 'ingest'`),
    rows<Agg>(`SELECT user_id, count(*) AS n FROM index_usage WHERE bytes > 0 GROUP BY user_id`),
    rows<Agg & { total: number | string; month: number | string }>(
      `SELECT user_id, coalesce(sum(cost_usd), 0) AS total,
         coalesce(sum(CASE WHEN substr(created_at, 1, 7) = ? THEN cost_usd ELSE 0 END), 0) AS month,
         min(created_at) AS first, max(created_at) AS last
       FROM llm_usage GROUP BY user_id`, month),
    rows<{ user_id: string; d: string }>(`SELECT DISTINCT user_id, substr(created_at, 1, 10) AS d FROM llm_usage`),
    rows<{ user_id: string; bucket: string; kind: string; via: string | null; ref: string | null; created_at: unknown }>(
      `SELECT user_id, bucket, kind, via, ref, created_at FROM gen_events WHERE bucket <> 'ingest'`),
    rows<Agg>(`SELECT user_id, max(last_seen) AS last FROM tenants GROUP BY user_id`),
    rows<{ user_id: string; plan: string | null; status: string; suspended: number | string | null; status_at: unknown; updated_at: unknown }>(
      `SELECT user_id, plan, status, suspended, status_at, updated_at FROM subscriptions`),
    listUserPayments().catch(() => []),
    readJobs(new Date(0)).catch(() => []),
    ownerUserIds().catch(() => [] as string[]),
    stripePrices().catch(() => ({} as Awaited<ReturnType<typeof stripePrices>>)),
    monthSpendUsd().catch(() => 0),
  ]);

  const ownerSet = new Set(owners);
  const providersOf = new Map<string, string[]>();
  for (const a of accounts) providersOf.set(a.user_id, [...(providersOf.get(a.user_id) ?? []), a.provider]);
  const grantsBy = byUser(grants);
  const termsBy = byUser(terms);
  const coursesBy = byUser(courses);
  const indexedBy = byUser(indexed);
  const costsBy = byUser(costs);
  const seenBy = byUser(seen);

  const firstCreation = new Map<string, number>();
  const creationTimes: Array<{ userId: string; at: number }> = [];
  for (const c of creations) {
    const t = parseStamp(c.created_at);
    if (t === null) continue;
    creationTimes.push({ userId: c.user_id, at: t });
    firstCreation.set(c.user_id, Math.min(firstCreation.get(c.user_id) ?? t, t));
  }
  const ingestCount = new Map<string, number>();
  const firstIngest = new Map<string, number>();
  for (const i of ingests) {
    ingestCount.set(i.user_id, (ingestCount.get(i.user_id) ?? 0) + 1);
    const t = parseStamp(i.created_at);
    if (t !== null) firstIngest.set(i.user_id, Math.min(firstIngest.get(i.user_id) ?? t, t));
  }

  // Canal d'un job : celui de la réservation qui l'a compté (gen_events.ref = jobs.credit_ref).
  const viaOfRef = new Map<string, "web" | "mcp">();
  const generations: GenerationFact[] = [];
  for (const g of gens) {
    const via = g.via === "mcp" || g.via === "web" ? g.via : null;
    if (g.ref && via) viaOfRef.set(g.ref, via);
    const at = parseStamp(g.created_at);
    if (at !== null) generations.push({ userId: g.user_id, kind: g.bucket === "assist" ? `aide:${g.kind}` : g.kind, via, at });
  }

  const jobFacts: JobFact[] = jobs.map((j) => ({ userId: j.owner, type: j.type, status: j.status, at: j.created }));
  const jobStats = new Map<string, { gens: number; mocks: number; first: number | null; last: number | null }>();
  for (const j of jobFacts) {
    const s = jobStats.get(j.userId) ?? { gens: 0, mocks: 0, first: null, last: null };
    if (GENERATION_JOBS.has(j.type)) {
      s.gens++;
      if (j.type === "exam" || j.type === "qcm") s.mocks++;
      s.first = minOf(s.first, j.at);
    }
    s.last = maxOf(s.last, j.at);
    jobStats.set(j.userId, s);
  }

  const paymentFacts: PaymentFact[] = payments
    .map((p) => ({ userId: p.userId, kind: p.kind, paidAt: parseStamp(p.paidAt) ?? 0, netUsd: p.netUsd, grossUsd: p.grossUsd }))
    .filter((p) => p.paidAt > 0);
  const netBy = new Map<string, number>();
  for (const p of paymentFacts) netBy.set(p.userId, (netBy.get(p.userId) ?? 0) + p.netUsd);

  const subFacts: SubscriptionFact[] = subs.map((s) => ({
    userId: s.user_id, plan: s.plan, status: s.status, suspended: Number(s.suspended ?? 0) === 1,
    statusAt: parseStamp(s.status_at) ?? parseStamp(s.updated_at),
  }));
  const planBy = new Map<string, PlanKey>();
  for (const s of subFacts) {
    if (["active", "trialing", "past_due"].includes(s.status) && !s.suspended && (s.plan === "pro_monthly" || s.plan === "pro_yearly")) planBy.set(s.userId, s.plan);
  }

  const facts: UserFacts[] = users.map((u) => {
    const c = costsBy.get(u.id);
    const js = jobStats.get(u.id);
    const g = grantsBy.get(u.id);
    const stored = parseStamp(u.created_at);
    const traces = minOf(
      parseStamp(termsBy.get(u.id)?.first), firstCreation.get(u.id), parseStamp(coursesBy.get(u.id)?.first), parseStamp(c?.first),
      parseStamp(g?.first), parseStamp(u.intro_seen_at), firstIngest.get(u.id), js?.first, parseStamp(u.last_login_at),
    );
    const firstAction = minOf(firstCreation.get(u.id), parseStamp(coursesBy.get(u.id)?.first), firstIngest.get(u.id), js?.first);
    return {
      id: u.id,
      email: u.email,
      createdAt: stored ?? traces,
      createdEstimated: stored === null && traces !== null,
      method: methodOf(u.signup_method, providersOf.get(u.id) ?? []),
      mcp: !!g,
      country: u.country,
      lastActiveAt: maxOf(parseStamp(c?.last), parseStamp(seenBy.get(u.id)?.last), parseStamp(g?.last), parseStamp(u.last_login_at), js?.last, firstCreation.get(u.id)),
      firstActionAt: firstAction,
      courses: Number(coursesBy.get(u.id)?.n ?? 0),
      sources: Math.max(ingestCount.get(u.id) ?? 0, Number(indexedBy.get(u.id)?.n ?? 0)),
      generations: js?.gens ?? 0,
      mockExams: js?.mocks ?? 0,
      aiCostUsd: Number(c?.total ?? 0),
      aiCostMonthUsd: Number(c?.month ?? 0),
      netRevenueUsd: netBy.get(u.id) ?? 0,
      plan: planBy.get(u.id) ?? null,
      owner: ownerSet.has(u.id),
    };
  });

  // Activité datée (cohortes) : jours d'appels au modèle, générations, créations de cours, jobs.
  const activity: Array<{ userId: string; at: number }> = [
    ...costDays.map((d) => ({ userId: d.user_id, at: parseStamp(`${d.d} 12:00:00`) ?? 0 })),
    ...generations.map((g) => ({ userId: g.userId, at: g.at })),
    ...creationTimes,
    ...jobFacts.map((j) => ({ userId: j.userId, at: j.at })),
  ].filter((a) => a.at > 0);

  const priceOf = (plan: PlanKey): PlanPrice | undefined => {
    const p = prices[PLANS[plan].lookupKey];
    return p ? { amount: p.amount, currency: p.currency } : undefined;
  };
  const planPrices: Partial<Record<PlanKey, PlanPrice>> = {};
  for (const plan of ["pro_monthly", "pro_yearly"] as const) {
    const p = priceOf(plan);
    if (p) planPrices[plan] = p;
  }

  const userRows: AdminUserRow[] = facts.map((u) => {
    const m = computeMargin(u);
    return {
      id: u.id, email: u.email, createdAt: u.createdAt, createdEstimated: u.createdEstimated, method: u.method, mcp: u.mcp,
      country: u.country, plan: u.plan, lastActiveAt: u.lastActiveAt, generations: u.generations, courses: u.courses,
      aiCostUsd: m.aiCostUsd, netRevenueUsd: m.netRevenueUsd, marginUsd: m.marginUsd, loss: m.loss, owner: u.owner,
    };
  }).sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));

  return {
    generatedAt: now,
    growth: computeGrowth(facts, now),
    activation: computeActivation(facts),
    retention: computeRetention(facts, activity, now),
    revenue: {
      ...computeRevenue(paymentFacts, facts, now),
      // Le propriétaire (abonnement de test éventuel) ne compte ni dans le MRR ni dans le désabonnement.
      mrr: computeMrr(subFacts.filter((s) => !ownerSet.has(s.userId)), planPrices),
      churn: computeChurn(subFacts.filter((s) => !ownerSet.has(s.userId)), now),
      stripe: Object.keys(prices).length > 0,
    },
    costs: computeCosts(facts, spent, spendCapUsd()),
    usage: computeUsage(generations, jobFacts, now),
    users: userRows,
  };
}
