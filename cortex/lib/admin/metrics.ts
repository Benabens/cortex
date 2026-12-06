/**
 * CONSOLE ADMIN — les calculs, purs : ils reçoivent des faits déjà lus (lib/admin/snapshot)
 * et n'ouvrent ni base ni réseau, pour être testés sur des exemples écrits à la main.
 *
 * Conventions :
 *  - un « compte » est une ligne de `users` ; le propriétaire est montré dans la table mais
 *    sorti des taux (activation, conversion, rétention) : il fausserait tout à lui seul ;
 *  - « actif » = une action enregistrée (cours créé, source importée, génération, appel
 *    au modèle, connexion d'un assistant, connexion à l'app) : les pages simplement lues
 *    ne laissent pas de trace côté serveur ;
 *  - les montants encaissés sont nets (TVA, frais Stripe, remboursements et litiges
 *    déduits) et convertis en dollars par lib/billing/revenue (FX_USD_JSON), comme le
 *    coût du modèle : la marge compare deux sommes dans la même unité.
 */

const DAY = 86_400_000;

export type SignupMethod = "google" | "email" | "review" | "e2e" | "unknown";
export type PlanKey = "pro_monthly" | "pro_yearly";

export type UserFacts = {
  id: string;
  email: string | null;
  /** Date d'inscription (ms) ; estimée par la première trace quand la colonne manque (comptes d'avant). */
  createdAt: number | null;
  createdEstimated: boolean;
  method: SignupMethod;
  /** A connecté au moins un assistant (Claude, ChatGPT…) par le connecteur MCP. */
  mcp: boolean;
  country: string | null;
  /** Dernière action connue (ms). */
  lastActiveAt: number | null;
  /** Première action qui compte pour l'activation : cours, source ou génération (ms). */
  firstActionAt: number | null;
  courses: number;
  sources: number;
  /** Générations lancées (examens, QCM, exercices, aides). */
  generations: number;
  /** Examens blancs (écrits ou QCM) lancés. */
  mockExams: number;
  aiCostUsd: number;
  aiCostMonthUsd: number;
  netRevenueUsd: number;
  plan: PlanKey | null;
  owner: boolean;
};

export type SubscriptionFact = {
  userId: string;
  plan: string | null;
  status: string;
  suspended: boolean;
  /** Dernier changement de statut (ms), null si inconnu. */
  statusAt: number | null;
};

export type PaymentFact = { userId: string; kind: "pack" | "subscription"; paidAt: number; netUsd: number; grossUsd: number };
export type GenerationFact = { userId: string; kind: string; via: "web" | "mcp" | null; at: number };
export type JobFact = { userId: string; type: string; status: string; at: number };
export type PlanPrice = { amount: number; currency: string };

/** Statuts d'abonnement qui paient (ou vont payer) : un impayé en relance (past_due) ne compte pas encore comme perdu. */
const PAYING = new Set(["active", "trialing", "past_due"]);

// ── revenus ───────────────────────────────────────────────────────────────────────

export type Mrr = { amount: number; currency: string | null; monthly: number; yearly: number; missingPrice: boolean };

/**
 * Revenu mensuel récurrent : chaque abonnement payant au prix Stripe de sa formule, l'annuel
 * ramené au mois (÷ 12). Un abonnement suspendu (crédits retirés après reprise) ne paie plus.
 * Prix inconnu (Stripe injoignable, formule hors catalogue) : compté 0 et signalé.
 */
export function computeMrr(subs: SubscriptionFact[], prices: Partial<Record<PlanKey, PlanPrice>>): Mrr {
  let amount = 0;
  let monthly = 0;
  let yearly = 0;
  let missingPrice = false;
  let currency: string | null = null;
  for (const s of subs) {
    if (!PAYING.has(s.status) || s.suspended) continue;
    if (s.plan !== "pro_monthly" && s.plan !== "pro_yearly") continue;
    if (s.plan === "pro_monthly") monthly++;
    else yearly++;
    const price = prices[s.plan];
    if (!price) { missingPrice = true; continue; }
    currency ??= price.currency;
    amount += s.plan === "pro_yearly" ? price.amount / 12 : price.amount;
  }
  return { amount: round2(amount), currency, monthly, yearly, missingPrice };
}

export type Churn = { canceled: number; base: number; rate: number | null };

/**
 * Désabonnements des `days` derniers jours, rapportés aux abonnés du début de la fenêtre
 * (encore payants + partis depuis). Sans aucun abonné : taux non défini.
 */
export function computeChurn(subs: SubscriptionFact[], now: number, days = 30): Churn {
  const since = now - days * DAY;
  const canceled = subs.filter((s) => s.status === "canceled" && s.statusAt !== null && s.statusAt >= since).length;
  // Base = payants au DÉBUT de la fenêtre : ceux encore là, arrivés avant (statusAt = dernier
  // changement d'état ; inconnu = présent), plus ceux partis pendant. Un nouvel abonné n'y entre pas.
  const stayed = subs.filter((s) => PAYING.has(s.status) && !s.suspended && (s.statusAt === null || s.statusAt < since)).length;
  const base = stayed + canceled;
  return { canceled, base, rate: base ? canceled / base : null };
}

export type RevenueSummary = {
  monthNetUsd: number;
  totalNetUsd: number;
  packsMonth: number;
  packsTotal: number;
  payers: number;
  conversion: number | null;
};

export function computeRevenue(payments: PaymentFact[], users: UserFacts[], now: number): RevenueSummary {
  const monthStart = Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth(), 1);
  const clients = users.filter((u) => !u.owner);
  const clientIds = new Set(clients.map((u) => u.id));
  const counted = payments.filter((p) => clientIds.has(p.userId));
  const payers = new Set(counted.filter((p) => p.grossUsd > 0).map((p) => p.userId)).size;
  return {
    monthNetUsd: round2(sum(counted.filter((p) => p.paidAt >= monthStart).map((p) => p.netUsd))),
    totalNetUsd: round2(sum(counted.map((p) => p.netUsd))),
    packsMonth: counted.filter((p) => p.kind === "pack" && p.paidAt >= monthStart).length,
    packsTotal: counted.filter((p) => p.kind === "pack").length,
    payers,
    conversion: clients.length ? payers / clients.length : null,
  };
}

// ── coûts et marge ────────────────────────────────────────────────────────────────

export type Margin = { userId: string; netRevenueUsd: number; aiCostUsd: number; marginUsd: number; loss: boolean };

/**
 * Marge d'un compte depuis son inscription : encaissé net − coût réel du modèle. Règle de
 * Ben : un compte doit toujours rester en bénéfice, donc tout compte dont le modèle a coûté
 * plus qu'il n'a payé est « en perte » (les comptes gratuits qui consomment l'offre de
 * bienvenue compris : c'est leur coût d'acquisition, visible comme tel). Le propriétaire
 * n'est pas un client : jamais marqué en perte.
 */
export function computeMargin(u: Pick<UserFacts, "id" | "netRevenueUsd" | "aiCostUsd" | "owner">): Margin {
  const marginUsd = round2(u.netRevenueUsd - u.aiCostUsd);
  return { userId: u.id, netRevenueUsd: round2(u.netRevenueUsd), aiCostUsd: round2(u.aiCostUsd), marginUsd, loss: !u.owner && u.aiCostUsd > 0 && marginUsd < 0 };
}

export type CostSummary = {
  monthUsd: number;
  capUsd: number | null;
  capShare: number | null;
  perActiveUserUsd: number | null;
  lossAccounts: number;
  payingLossAccounts: number;
};

export function computeCosts(users: UserFacts[], monthUsd: number, capUsd: number | null): CostSummary {
  const clients = users.filter((u) => !u.owner);
  const spenders = clients.filter((u) => u.aiCostMonthUsd > 0);
  const margins = users.map(computeMargin);
  const losses = margins.filter((m) => m.loss);
  return {
    monthUsd: round2(monthUsd),
    capUsd,
    capShare: capUsd && capUsd > 0 ? monthUsd / capUsd : null,
    perActiveUserUsd: spenders.length ? round2(sum(spenders.map((u) => u.aiCostMonthUsd)) / spenders.length) : null,
    lossAccounts: losses.length,
    payingLossAccounts: losses.filter((m) => m.netRevenueUsd > 0).length,
  };
}

// ── croissance, activation, rétention ─────────────────────────────────────────────

export type Growth = {
  total: number;
  last24h: number;
  last7d: number;
  last30d: number;
  /** Inscriptions par jour (UTC), du plus ancien au plus récent, `days` jours. */
  daily: Array<{ day: string; count: number }>;
  methods: Record<SignupMethod, number>;
  mcp: number;
  estimatedDates: number;
};

export function computeGrowth(users: UserFacts[], now: number, days = 60): Growth {
  const since = (d: number) => users.filter((u) => u.createdAt !== null && u.createdAt >= now - d * DAY).length;
  const today = Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth(), new Date(now).getUTCDate());
  const counts = new Map<string, number>();
  for (const u of users) if (u.createdAt !== null) counts.set(dayKey(u.createdAt), (counts.get(dayKey(u.createdAt)) ?? 0) + 1);
  const daily = Array.from({ length: days }, (_, i) => {
    const day = dayKey(today - (days - 1 - i) * DAY);
    return { day, count: counts.get(day) ?? 0 };
  });
  const methods: Record<SignupMethod, number> = { google: 0, email: 0, review: 0, e2e: 0, unknown: 0 };
  for (const u of users) methods[u.method]++;
  return {
    total: users.length, last24h: since(1), last7d: since(7), last30d: since(30), daily, methods,
    mcp: users.filter((u) => u.mcp).length,
    estimatedDates: users.filter((u) => u.createdEstimated).length,
  };
}

export type Activation = {
  base: number;
  course: number | null;
  source: number | null;
  mockExam: number | null;
  /** Délai médian inscription → première action, en heures (comptes datés et activés seulement). */
  medianHoursToFirstAction: number | null;
};

export function computeActivation(users: UserFacts[]): Activation {
  const base = users.filter((u) => !u.owner);
  const share = (pred: (u: UserFacts) => boolean) => (base.length ? base.filter(pred).length / base.length : null);
  const delays = base
    .filter((u) => u.createdAt !== null && !u.createdEstimated && u.firstActionAt !== null)
    .map((u) => Math.max(0, u.firstActionAt! - u.createdAt!) / 3_600_000);
  return {
    base: base.length,
    course: share((u) => u.courses > 0),
    source: share((u) => u.sources > 0),
    mockExam: share((u) => u.mockExams > 0),
    medianHoursToFirstAction: delays.length ? round2(median(delays)) : null,
  };
}

export type Cohort = { week: string; size: number; week1: number | null; week4: number | null };
export type Retention = { dau: number; wau: number; mau: number; cohorts: Cohort[] };

/**
 * Actifs du jour, de la semaine, du mois (dernière action dans les 24 h, 7 j, 30 j) et
 * cohortes hebdomadaires : parmi les inscrits d'une semaine (lundi UTC), la part revenue
 * agir pendant la semaine S+1 et la semaine S+4. Une semaine pas encore écoulée : null.
 */
export function computeRetention(users: UserFacts[], activity: Array<{ userId: string; at: number }>, now: number, weeks = 8): Retention {
  const clients = users.filter((u) => !u.owner);
  const active = (d: number) => clients.filter((u) => u.lastActiveAt !== null && u.lastActiveAt >= now - d * DAY).length;
  const byUser = new Map<string, number[]>();
  for (const a of activity) byUser.set(a.userId, [...(byUser.get(a.userId) ?? []), a.at]);
  const thisWeek = weekStart(now);
  const cohorts: Cohort[] = [];
  for (let i = weeks - 1; i >= 0; i--) {
    const start = thisWeek - i * 7 * DAY;
    const members = clients.filter((u) => u.createdAt !== null && !u.createdEstimated && weekStart(u.createdAt) === start);
    const back = (k: number): number | null => {
      const from = start + k * 7 * DAY;
      if (from + 7 * DAY > now || !members.length) return null;
      const n = members.filter((u) => (byUser.get(u.id) ?? []).some((t) => t >= from && t < from + 7 * DAY)).length;
      return n / members.length;
    };
    cohorts.push({ week: dayKey(start), size: members.length, week1: back(1), week4: back(4) });
  }
  return { dau: active(1), wau: active(7), mau: active(30), cohorts };
}

// ── usage ─────────────────────────────────────────────────────────────────────────

export type Usage = {
  /** Générations par type sur 30 jours, avec la part lancée depuis un assistant (MCP). */
  byKind: Array<{ kind: string; total: number; mcp: number; web: number }>;
  mcpShare: number | null;
  jobs30d: number;
  failed30d: number;
  failRate: number | null;
};

/** Jobs qui produisent quelque chose pour l'étudiant (comme le bilan d'exploitation). */
export const GENERATION_JOBS = new Set(["exam", "qcm", "exercise", "lab-exercise", "drill", "check", "series"]);

/**
 * Ce qui compte comme une GÉNÉRATION pour l'activation et l'usage (cockpit, comptes, acquisition,
 * produit) : examen, QCM, exercice, série… Jamais une aide (indice, correction, entraînement :
 * `aide:*`, bucket assist) ni la préparation d'un cours, qui est une mise en route.
 */
export const isStudyGeneration = (kind: string) => !kind.startsWith("aide:") && kind !== "prepare";
/** Jobs de génération au sens de isStudyGeneration (l'entraînement et la correction sont des aides). */
export const STUDY_JOBS = new Set(["exam", "qcm", "exercise", "lab-exercise", "series"]);

/** Quantile par interpolation linéaire (0,5 = médiane) ; null sans valeur. */
export function quantile(xs: number[], q: number): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const pos = (s.length - 1) * q;
  const lo = Math.floor(pos);
  return s[lo] + (s[Math.ceil(pos)] - s[lo]) * (pos - lo);
}

export function computeUsage(gens: GenerationFact[], jobs: JobFact[], now: number, days = 30): Usage {
  const since = now - days * DAY;
  const recent = gens.filter((g) => g.at >= since);
  const kinds = new Map<string, { kind: string; total: number; mcp: number; web: number }>();
  for (const g of recent) {
    const k = kinds.get(g.kind) ?? { kind: g.kind, total: 0, mcp: 0, web: 0 };
    k.total++;
    if (g.via === "mcp") k.mcp++;
    else if (g.via === "web") k.web++;
    kinds.set(g.kind, k);
  }
  const known = recent.filter((g) => g.via !== null);
  // États terminaux de lib/jobs (JobStatus) : « done » ou « error » ; une annulation n'est pas un échec.
  const recentJobs = jobs.filter((j) => j.at >= since && GENERATION_JOBS.has(j.type) && (j.status === "done" || j.status === "error"));
  const failed = recentJobs.filter((j) => j.status === "error").length;
  return {
    byKind: [...kinds.values()].sort((a, b) => b.total - a.total),
    mcpShare: known.length ? known.filter((g) => g.via === "mcp").length / known.length : null,
    jobs30d: recentJobs.length,
    failed30d: failed,
    failRate: recentJobs.length ? failed / recentJobs.length : null,
  };
}

// ── outils ────────────────────────────────────────────────────────────────────────

/** Lundi 00:00 UTC de la semaine de `t`. */
export function weekStart(t: number): number {
  const d = new Date(t);
  const day = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  return day - ((d.getUTCDay() + 6) % 7) * DAY;
}

export const dayKey = (t: number) => new Date(t).toISOString().slice(0, 10);
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const round2 = (x: number) => Math.round(x * 100) / 100;
function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
