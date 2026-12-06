import { authAll } from "@/db/auth-store";
import type { SqlParam } from "@/db/q";
import { ownerUserIds } from "@/lib/billing/owner";
import { listUserPayments } from "@/lib/billing/revenue";
import { monthSpendUsd, spendCapUsd } from "@/lib/billing/usage";
import { stripePrices } from "@/lib/billing/offers";
import { log } from "@/lib/metrics";
import { cached, cachedAt } from "./cache";
import type { UsageRow } from "./economics";
import { readAllJobs, type FactJob } from "./jobs";
import { isStudyGeneration, STUDY_JOBS, type PlanKey, type SignupMethod } from "./metrics";
import { indexMrr, invoiceInterval, type CatalogPrice, type MrrInvoice, type MrrSubscription } from "./revenue";
import { parseStamp } from "./snapshot";
import type { CockpitInput, FactActivity, FactCost, FactPayment, FactUser } from "./types";

/**
 * CONSOLE ADMIN — lecture des faits, en une passe et en cache court (lib/admin/cache) : toutes les
 * pages de la console calculent sur ce même instantané, donc leurs chiffres concordent.
 *
 * Requêtes agrégées sur le store global (comptes, coût du modèle par heure, paiements, abonnements,
 * générations, connexions d'assistants, signalements), jobs de tous les tenants par paquets
 * (lib/admin/jobs), prix Stripe (cache 10 min de lib/billing/offers). LECTURE SEULE : aucune ligne
 * écrite, aucun tenant amorcé. Une table absente (base d'avant) ne fait pas tomber la console :
 * la lecture rend vide et le journal le dit.
 */

export type FactPaymentFull = FactPayment & {
  sourceId: string; amountCents: number; currency: string; taxUsd: number; feeUsd: number; refundedUsd: number; basisUsd: number;
};
export type FactSubscription = MrrSubscription & { plan: string | null; suspended: boolean; cancelAtPeriodEnd: boolean; periodEnd: number | null };
export type FactGeneration = { userId: string; kind: string; via: "web" | "mcp" | null; at: number };

export type AdminFacts = Omit<CockpitInput, "payments"> & {
  generatedAt: number;
  /** Plus ancienne donnée datée (inscription ou paiement), pour la période « tout ». */
  firstDataAt: number | null;
  payments: FactPaymentFull[];
  subscriptions: FactSubscription[];
  jobs: FactJob[];
  jobsRead: { tenants: number; skipped: number; degraded: number };
  generations: FactGeneration[];
  grants: Array<{ userId: string; at: number; client: string | null }>;
  courses: Array<{ userId: string; at: number }>;
  reports: Array<{ userId: string; at: number; kind: string }>;
  spend: { monthUsd: number; capUsd: number | null };
  stripe: { configured: boolean; prices: CatalogPrice[] };
  /** Coût du modèle par compte, modèle, site d'appel et jour UTC (économie unitaire). */
  usage: UsageRow[];
  /** Lectures qui ont échoué (libellés lisibles) : le bandeau d'alertes les nomme. */
  unreadable: string[];
  fx: { configured: boolean; foreign: number };
};

/** Fraîcheur des faits : 20 s, le rythme du fil d'activité. */
export const FACTS_TTL_MS = 20_000;
const KEY = "facts";

export function readAdminFacts(): Promise<AdminFacts> {
  return cached(KEY, FACTS_TTL_MS, () => loadFacts());
}

/** Instant du calcul en cache (null si rien en cache). */
export const factsComputedAt = () => cachedAt(KEY);

/** Lecteur qui note ce qui a échoué : une source illisible est dite (alerte), jamais montrée comme un zéro. */
function reader() {
  const unreadable: string[] = [];
  const fail = (label: string) => (e: unknown) => {
    log("warn", "admin.read_failed", { source: label, message: e instanceof Error ? e.message.slice(0, 160) : String(e) });
    if (!unreadable.includes(label)) unreadable.push(label);
  };
  const rows = <T>(label: string, sql: string, ...params: SqlParam[]): Promise<T[]> =>
    authAll<T>(sql, ...params).catch((e: unknown) => {
      fail(label)(e);
      return [];
    });
  const guard = <T>(label: string, p: Promise<T>, fallback: T): Promise<T> =>
    p.catch((e: unknown) => {
      fail(label)(e);
      return fallback;
    });
  return { rows, guard, unreadable };
}

function methodOf(stored: string | null, providers: string[]): SignupMethod {
  const all = [stored, ...providers].filter(Boolean) as string[];
  if (all.includes("google")) return "google";
  if (all.includes("review")) return "review";
  if (all.includes("e2e-test")) return "e2e";
  if (all.some((p) => p === "email" || p === "resend" || p === "nodemailer")) return "email";
  // Lien magique : Auth.js ne crée pas toujours de ligne `accounts` ; un compte sans fournisseur connu en vient.
  return all.length ? "unknown" : "email";
}

const minOf = (...xs: Array<number | null | undefined>) => {
  const v = xs.filter((x): x is number => typeof x === "number" && x > 0);
  return v.length ? Math.min(...v) : null;
};
const maxOf = (...xs: Array<number | null | undefined>) => {
  const v = xs.filter((x): x is number => typeof x === "number" && x > 0);
  return v.length ? Math.max(...v) : null;
};
const bump = (m: Map<string, number>, k: string, t: number | null, pick: (a: number, b: number) => number) => {
  if (t === null) return;
  const cur = m.get(k);
  m.set(k, cur === undefined ? t : pick(cur, t));
};

async function loadFacts(now = Date.now()): Promise<AdminFacts> {
  const { rows, guard, unreadable } = reader();
  const [
    users, accounts, grants, terms, creations, costHours, costDays, costLast, gens, seen, subs, payments, jobsRead, reports, owners, prices, spent,
  ] = await Promise.all([
    rows<{ id: string; email: string | null; created_at: unknown; country: string | null; signup_method: string | null; last_login_at: unknown; intro_seen_at: unknown }>("comptes",
      `SELECT id, email, created_at, country, signup_method, last_login_at, intro_seen_at FROM users`),
    rows<{ user_id: string; provider: string }>("fournisseurs de connexion", `SELECT user_id, provider FROM accounts`),
    rows<{ user_id: string; client_name: string | null; created_at: unknown; last_used_at: unknown }>("assistants connectés",
      `SELECT user_id, client_name, created_at, last_used_at FROM oauth_grants`),
    rows<{ user_id: string; first: unknown }>("acceptations des conditions", `SELECT user_id, min(accepted_at) AS first FROM terms_acceptances GROUP BY user_id`),
    rows<{ user_id: string; created_at: unknown }>("cours créés", `SELECT user_id, created_at FROM course_creation_events`),
    // Coût du modèle par compte et par heure (« AAAA-MM-JJ HH ») : la tranche la plus fine de la console.
    rows<{ user_id: string; h: string; usd: number | string; n: number | string }>("coûts du modèle",
      `SELECT user_id, substr(created_at, 1, 13) AS h, coalesce(sum(cost_usd), 0) AS usd, count(*) AS n FROM llm_usage GROUP BY user_id, substr(created_at, 1, 13)`),
    // Coût par compte, modèle, site d'appel et jour UTC : l'économie unitaire (par modèle, par type de génération).
    rows<{ user_id: string; model: string; call_site: string | null; d: string; usd: number | string; n: number | string }>("coûts du modèle",
      `SELECT user_id, model, call_site, substr(created_at, 1, 10) AS d, coalesce(sum(cost_usd), 0) AS usd, count(*) AS n FROM llm_usage GROUP BY user_id, model, call_site, substr(created_at, 1, 10)`),
    rows<{ user_id: string; last: unknown }>("coûts du modèle", `SELECT user_id, max(created_at) AS last FROM llm_usage GROUP BY user_id`),
    rows<{ user_id: string; bucket: string; kind: string; via: string | null; ref: string | null; created_at: unknown }>("générations",
      `SELECT user_id, bucket, kind, via, ref, created_at FROM gen_events WHERE bucket <> 'ingest'`),
    rows<{ user_id: string; last: unknown }>("dernières visites", `SELECT user_id, max(last_seen) AS last FROM tenants GROUP BY user_id`),
    rows<{ user_id: string; plan: string | null; status: string; suspended: number | string | null; status_at: unknown; updated_at: unknown; cancel_at_period_end: number | string | null; period_end: unknown }>("abonnements",
      `SELECT user_id, plan, status, suspended, status_at, updated_at, cancel_at_period_end, period_end FROM subscriptions`),
    guard("paiements", listUserPayments(), []),
    guard("jobs", readAllJobs(), { jobs: [] as FactJob[], tenants: 0, skipped: 0, degraded: 0 }),
    rows<{ user_id: string; kind: string; created_at: unknown }>("signalements", `SELECT user_id, kind, created_at FROM question_reports`),
    guard("compte propriétaire", ownerUserIds(), [] as string[]),
    guard("prix Stripe", stripePrices(), {} as Awaited<ReturnType<typeof stripePrices>>),
    guard("dépense IA du mois", monthSpendUsd(), 0),
  ]);

  const ownerSet = new Set(owners);
  const providersOf = new Map<string, string[]>();
  for (const a of accounts) providersOf.set(a.user_id, [...(providersOf.get(a.user_id) ?? []), a.provider]);

  const firstTrace = new Map<string, number>();
  const lastSeen = new Map<string, number>();
  const firstGen = new Map<string, number>();
  const activity: FactActivity[] = [];
  const trace = (userId: string, t: number | null, act = true) => {
    if (t === null) return;
    bump(firstTrace, userId, t, Math.min);
    bump(lastSeen, userId, t, Math.max);
    if (act) activity.push({ userId, at: t });
  };

  for (const t of terms) bump(firstTrace, t.user_id, parseStamp(t.first), Math.min);
  const courses = creations.map((c) => ({ userId: c.user_id, at: parseStamp(c.created_at) ?? 0 })).filter((c) => c.at > 0);
  for (const c of courses) trace(c.userId, c.at);
  const grantFacts = grants.map((g) => ({ userId: g.user_id, at: parseStamp(g.created_at) ?? 0, client: g.client_name, last: parseStamp(g.last_used_at) }));
  for (const g of grantFacts) {
    trace(g.userId, g.at || null);
    trace(g.userId, g.last, false);
  }
  const costs: FactCost[] = [];
  for (const c of costHours) {
    const at = parseStamp(`${c.h}:00:00`);
    if (at === null) continue;
    costs.push({ userId: c.user_id, at, usd: Number(c.usd) || 0, calls: Number(c.n) || 0 });
    bump(firstTrace, c.user_id, at, Math.min);
  }
  const usage: UsageRow[] = [];
  for (const c of costDays) {
    const day = parseStamp(`${c.d} 00:00:00`);
    if (day !== null) usage.push({ userId: c.user_id, day, model: c.model, site: c.call_site, usd: Number(c.usd) || 0, calls: Number(c.n) || 0 });
  }
  for (const c of costLast) bump(lastSeen, c.user_id, parseStamp(c.last), Math.max);
  for (const s of seen) bump(lastSeen, s.user_id, parseStamp(s.last), Math.max);

  // Canal d'un job : le sien (jobs.via), sinon celui de la réservation qui l'a compté (gen_events.ref = jobs.credit_ref).
  const viaOfRef = new Map<string, "web" | "mcp">();
  const generations: FactGeneration[] = [];
  for (const g of gens) {
    const via = g.via === "mcp" || g.via === "web" ? g.via : null;
    if (g.ref && via) viaOfRef.set(g.ref, via);
    const at = parseStamp(g.created_at);
    if (at === null) continue;
    generations.push({ userId: g.user_id, kind: g.bucket === "assist" ? `aide:${g.kind}` : g.kind, via, at });
    trace(g.user_id, at);
    if (g.bucket === "gen" && isStudyGeneration(g.kind)) bump(firstGen, g.user_id, at, Math.min);
  }
  const jobs = jobsRead.jobs.map((j) => ({ ...j, via: j.via ?? (j.ref ? viaOfRef.get(j.ref) ?? null : null) }));
  for (const j of jobs) {
    trace(j.owner, j.created || null);
    bump(lastSeen, j.owner, j.alive || null, Math.max);
    if (STUDY_JOBS.has(j.type) && j.created) bump(firstGen, j.owner, j.created, Math.min);
  }

  const catalog: CatalogPrice[] = Object.values(prices)
    .filter((p) => p.interval === "month" || p.interval === "year")
    .map((p) => ({ amountCents: Math.round(p.amount * 100), currency: p.currency, interval: p.interval as "month" | "year" }));
  const subscriptions: FactSubscription[] = subs.map((s) => ({
    userId: s.user_id, status: s.status, statusAt: parseStamp(s.status_at) ?? parseStamp(s.updated_at), plan: s.plan,
    suspended: Number(s.suspended ?? 0) === 1, cancelAtPeriodEnd: Number(s.cancel_at_period_end ?? 0) === 1, periodEnd: parseStamp(s.period_end),
  }));
  const planOf = new Map<string, PlanKey>();
  for (const s of subscriptions) {
    if (["active", "trialing", "past_due"].includes(s.status) && !s.suspended && (s.plan === "pro_monthly" || s.plan === "pro_yearly")) planOf.set(s.userId, s.plan);
  }
  const subPlan = new Map(subscriptions.map((s) => [s.userId, s.plan]));

  const paymentFacts: FactPaymentFull[] = payments
    .map((p) => ({
      userId: p.userId, kind: p.kind, paidAt: parseStamp(p.paidAt) ?? 0, grossUsd: p.grossUsd, netUsd: p.netUsd,
      sourceId: p.sourceId, amountCents: p.amountCents, currency: p.currency, taxUsd: p.taxUsd, feeUsd: p.feeUsd, refundedUsd: p.refundedUsd, basisUsd: p.basisUsd,
    }))
    .filter((p) => p.paidAt > 0);
  const invoices: MrrInvoice[] = paymentFacts
    .filter((p) => p.kind === "subscription" && p.basisUsd > 0)
    .map((p) => ({ userId: p.userId, paidAt: p.paidAt, basisUsd: p.basisUsd, interval: invoiceInterval(p, catalog, subPlan.get(p.userId) ?? null) }));

  const factUsers: FactUser[] = users.map((u) => {
    const stored = parseStamp(u.created_at);
    const estimate = minOf(firstTrace.get(u.id), parseStamp(u.intro_seen_at), parseStamp(u.last_login_at));
    const method = methodOf(u.signup_method, providersOf.get(u.id) ?? []);
    const owner = ownerSet.has(u.id);
    return {
      id: u.id,
      email: u.email,
      createdAt: stored ?? estimate,
      createdEstimated: stored === null && estimate !== null,
      method,
      owner,
      internal: owner || method === "e2e" || method === "review",
      mcp: grantFacts.some((g) => g.userId === u.id),
      country: u.country,
      plan: planOf.get(u.id) ?? null,
      lastActiveAt: maxOf(lastSeen.get(u.id), parseStamp(u.last_login_at)),
      firstGenerationAt: firstGen.get(u.id) ?? null,
    };
  });
  // Propriétaire, relecteurs et personas de test : hors de tous les chiffres d'affaires, MRR compris.
  const internalIds = new Set(factUsers.filter((u) => u.internal).map((u) => u.id));

  return {
    now,
    generatedAt: now,
    firstDataAt: minOf(...factUsers.map((u) => u.createdAt), ...paymentFacts.map((p) => p.paidAt)),
    users: factUsers,
    payments: paymentFacts,
    subscriptions,
    mrr: indexMrr(invoices, subscriptions, internalIds),
    costs,
    usage,
    activity,
    jobs,
    jobsRead: { tenants: jobsRead.tenants, skipped: jobsRead.skipped, degraded: jobsRead.degraded },
    generations,
    grants: grantFacts.filter((g) => g.at > 0).map(({ userId, at, client }) => ({ userId, at, client })),
    courses,
    reports: reports.map((r) => ({ userId: r.user_id, at: parseStamp(r.created_at) ?? 0, kind: r.kind })).filter((r) => r.at > 0),
    spend: { monthUsd: spent, capUsd: spendCapUsd() },
    stripe: { configured: !!process.env.STRIPE_SECRET_KEY?.trim(), prices: catalog },
    unreadable,
    fx: { configured: !!process.env.FX_USD_JSON?.trim(), foreign: paymentFacts.filter((p) => p.currency !== "usd" && !internalIds.has(p.userId)).length },
  };
}
