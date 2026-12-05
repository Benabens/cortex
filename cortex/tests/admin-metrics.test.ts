/**
 * CONSOLE ADMIN — calculs (lib/admin/metrics) sur des exemples faits à la main :
 * MRR, désabonnement, marge par compte (règle de Ben : un compte doit rester en
 * bénéfice), activation, cohortes de rétention, usage web / MCP.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  computeActivation, computeChurn, computeCosts, computeGrowth, computeMargin, computeMrr, computeRetention,
  computeRevenue, computeUsage, weekStart, type SubscriptionFact, type UserFacts,
} from "../lib/admin/metrics";

const T = (iso: string) => Date.parse(iso);
const NOW = T("2026-12-05T12:00:00Z"); // un samedi

function user(id: string, over: Partial<UserFacts> = {}): UserFacts {
  return {
    id, email: `${id}@example.com`, createdAt: null, createdEstimated: false, method: "google", mcp: false, country: null,
    lastActiveAt: null, firstActionAt: null, courses: 0, sources: 0, generations: 0, mockExams: 0,
    aiCostUsd: 0, aiCostMonthUsd: 0, netRevenueUsd: 0, plan: null, owner: false, ...over,
  };
}
const sub = (userId: string, plan: string, status: string, over: Partial<SubscriptionFact> = {}): SubscriptionFact =>
  ({ userId, plan, status, suspended: false, statusAt: null, ...over });

test("MRR : mensuels au prix, annuels ÷ 12 ; résiliés et suspendus ne paient pas, l'impayé en relance compte encore", () => {
  const subs = [
    sub("a", "pro_monthly", "active"),
    sub("b", "pro_monthly", "active"),
    sub("c", "pro_yearly", "active"),
    sub("d", "pro_yearly", "past_due"),
    sub("e", "pro_monthly", "canceled"),
    sub("f", "pro_monthly", "active", { suspended: true }),
  ];
  const mrr = computeMrr(subs, { pro_monthly: { amount: 14.9, currency: "EUR" }, pro_yearly: { amount: 149, currency: "EUR" } });
  // 2 × 14,90 + 2 × 149 / 12 = 29,80 + 24,83
  assert.deepEqual(mrr, { amount: 54.63, currency: "EUR", monthly: 2, yearly: 2, missingPrice: false });
});

test("MRR : un prix Stripe introuvable compte 0 et se signale au lieu d'inventer un montant", () => {
  const mrr = computeMrr([sub("a", "pro_monthly", "active"), sub("b", "pro_yearly", "active")], { pro_monthly: { amount: 14.9, currency: "EUR" } });
  assert.equal(mrr.amount, 14.9);
  assert.equal(mrr.missingPrice, true);
  assert.equal(mrr.yearly, 1);
});

test("désabonnement sur 30 jours : partis dans la fenêtre ÷ payants au début de la fenêtre", () => {
  const subs = [
    sub("a", "pro_monthly", "active"),
    sub("b", "pro_monthly", "active"),
    sub("c", "pro_monthly", "active"),
    sub("d", "pro_monthly", "canceled", { statusAt: T("2026-11-20T00:00:00Z") }),
    sub("e", "pro_monthly", "canceled", { statusAt: T("2026-09-01T00:00:00Z") }), // hors fenêtre
    sub("f", "pro_monthly", "active", { statusAt: T("2026-11-28T00:00:00Z") }), // arrivé pendant la fenêtre : pas dans la base
  ];
  assert.deepEqual(computeChurn(subs, NOW), { canceled: 1, base: 4, rate: 0.25 });
  assert.equal(computeChurn([], NOW).rate, null);
});

test("marge : encaissé net − coût du modèle ; en perte dès que le modèle a coûté plus que payé, jamais le propriétaire", () => {
  assert.deepEqual(computeMargin(user("pay", { netRevenueUsd: 30, aiCostUsd: 12.5 })), { userId: "pay", netRevenueUsd: 30, aiCostUsd: 12.5, marginUsd: 17.5, loss: false });
  assert.equal(computeMargin(user("free", { aiCostUsd: 0.8 })).loss, true);
  assert.equal(computeMargin(user("idle")).loss, false, "sans dépense, pas de perte");
  assert.equal(computeMargin(user("ben", { aiCostUsd: 50, owner: true })).loss, false);
  const thin = computeMargin(user("thin", { netRevenueUsd: 9, aiCostUsd: 11.2 }));
  assert.equal(thin.marginUsd, -2.2);
  assert.equal(thin.loss, true);
});

test("coûts du mois : part du plafond, coût moyen par compte actif, comptes en perte dont payants", () => {
  const users = [
    user("pay", { netRevenueUsd: 30, aiCostUsd: 12.5, aiCostMonthUsd: 4 }),
    user("thin", { netRevenueUsd: 9, aiCostUsd: 11.2, aiCostMonthUsd: 6 }),
    user("free", { aiCostUsd: 0.8, aiCostMonthUsd: 0.8 }),
    user("ben", { aiCostUsd: 50, aiCostMonthUsd: 20, owner: true }),
  ];
  assert.deepEqual(computeCosts(users, 30.8, 50), {
    monthUsd: 30.8, capUsd: 50, capShare: 0.616, perActiveUserUsd: 3.6, lossAccounts: 2, payingLossAccounts: 1,
  });
  assert.equal(computeCosts(users, 1, null).capShare, null);
});

test("revenus : encaissé du mois et total, packs, conversion inscrit → payant hors propriétaire", () => {
  const users = [user("a"), user("b"), user("c"), user("d"), user("ben", { owner: true })];
  const payments = [
    { userId: "a", kind: "subscription" as const, paidAt: T("2026-12-02T10:00:00Z"), netUsd: 13.5, grossUsd: 14.9 },
    { userId: "a", kind: "subscription" as const, paidAt: T("2026-11-02T10:00:00Z"), netUsd: 13.5, grossUsd: 14.9 },
    { userId: "b", kind: "pack" as const, paidAt: T("2026-12-04T10:00:00Z"), netUsd: 32.4, grossUsd: 36 },
    { userId: "ben", kind: "pack" as const, paidAt: T("2026-12-01T10:00:00Z"), netUsd: 8, grossUsd: 9 },
  ];
  assert.deepEqual(computeRevenue(payments, users, NOW), {
    monthNetUsd: 45.9, totalNetUsd: 59.4, packsMonth: 1, packsTotal: 1, payers: 2, conversion: 0.5,
  });
});

test("croissance : fenêtres glissantes, série par jour, méthodes de connexion", () => {
  const users = [
    user("a", { createdAt: T("2026-12-05T08:00:00Z") }),
    user("b", { createdAt: T("2026-12-01T08:00:00Z"), method: "email", mcp: true }),
    user("c", { createdAt: T("2026-11-20T08:00:00Z") }),
    user("d", { createdAt: T("2026-08-01T08:00:00Z"), createdEstimated: true }),
    user("e", { createdAt: null, method: "unknown" }),
  ];
  const g = computeGrowth(users, NOW, 7);
  assert.deepEqual([g.total, g.last24h, g.last7d, g.last30d], [5, 1, 2, 3]);
  assert.deepEqual(g.daily.map((d) => d.day), ["2026-11-29", "2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05"]);
  assert.deepEqual(g.daily.map((d) => d.count), [0, 0, 1, 0, 0, 0, 1]);
  assert.equal(g.methods.google, 3);
  assert.equal(g.methods.email, 1);
  assert.equal(g.methods.unknown, 1);
  assert.equal(g.mcp, 1);
  assert.equal(g.estimatedDates, 1);
});

test("activation : parts hors propriétaire et délai médian jusqu'à la première action (dates estimées exclues)", () => {
  const users = [
    user("a", { createdAt: T("2026-12-01T00:00:00Z"), firstActionAt: T("2026-12-01T02:00:00Z"), courses: 1, sources: 1, mockExams: 1 }),
    user("b", { createdAt: T("2026-12-01T00:00:00Z"), firstActionAt: T("2026-12-01T10:00:00Z"), courses: 1 }),
    user("c", { createdAt: T("2026-12-01T00:00:00Z") }),
    user("d", { createdAt: T("2026-12-01T00:00:00Z"), firstActionAt: T("2026-12-02T00:00:00Z"), courses: 2, sources: 3, createdEstimated: true }),
    user("ben", { createdAt: T("2026-10-01T00:00:00Z"), firstActionAt: T("2026-10-01T00:01:00Z"), courses: 9, owner: true }),
  ];
  assert.deepEqual(computeActivation(users), { base: 4, course: 0.75, source: 0.5, mockExam: 0.25, medianHoursToFirstAction: 6 });
});

test("rétention : DAU / WAU / MAU sur la dernière action, cohortes S+1 et S+4 par semaine d'inscription", () => {
  const w = (iso: string) => weekStart(T(iso));
  assert.equal(new Date(w("2026-12-05T12:00:00Z")).toISOString(), "2026-11-30T00:00:00.000Z", "semaine du lundi");
  const users = [
    user("a", { createdAt: T("2026-10-27T09:00:00Z"), lastActiveAt: T("2026-12-05T09:00:00Z") }),
    user("b", { createdAt: T("2026-10-28T09:00:00Z"), lastActiveAt: T("2026-12-01T09:00:00Z") }),
    user("c", { createdAt: T("2026-10-29T09:00:00Z"), lastActiveAt: T("2026-11-10T09:00:00Z") }),
    user("d", { createdAt: T("2026-11-30T09:00:00Z"), lastActiveAt: T("2026-10-01T09:00:00Z") }),
    user("ben", { createdAt: T("2026-10-27T09:00:00Z"), lastActiveAt: NOW, owner: true }),
  ];
  const activity = [
    { userId: "a", at: T("2026-11-04T10:00:00Z") }, // S+1 (semaine du lundi 2 nov.)
    { userId: "a", at: T("2026-11-25T10:00:00Z") }, // S+4 (semaine du lundi 23 nov.)
    { userId: "b", at: T("2026-11-05T10:00:00Z") }, // S+1
    { userId: "c", at: T("2026-11-12T10:00:00Z") }, // S+2 : ne compte ni pour S+1 ni pour S+4
    { userId: "ben", at: T("2026-11-04T10:00:00Z") },
  ];
  const r = computeRetention(users, activity, NOW, 6);
  assert.deepEqual([r.dau, r.wau, r.mau], [1, 2, 3]);
  const oct26 = r.cohorts.find((c) => c.week === "2026-10-26")!;
  assert.equal(oct26.size, 3);
  assert.ok(Math.abs(oct26.week1! - 2 / 3) < 1e-9);
  assert.ok(Math.abs(oct26.week4! - 1 / 3) < 1e-9);
  const nov30 = r.cohorts.find((c) => c.week === "2026-11-30")!;
  assert.deepEqual(nov30, { week: "2026-11-30", size: 1, week1: null, week4: null }, "semaine pas encore écoulée");
});

test("usage : générations par type, part lancée depuis un assistant, taux d'échec des jobs terminés", () => {
  const at = T("2026-12-01T00:00:00Z");
  const gens = [
    { userId: "a", kind: "exam", via: "mcp" as const, at },
    { userId: "a", kind: "exam", via: "web" as const, at },
    { userId: "b", kind: "qcm", via: "mcp" as const, at },
    { userId: "b", kind: "hint", via: null, at },
    { userId: "b", kind: "exam", via: "web" as const, at: T("2026-09-01T00:00:00Z") }, // hors fenêtre
  ];
  const jobs = [
    { userId: "a", type: "exam", status: "done", at },
    { userId: "a", type: "exam", status: "error", at },
    { userId: "b", type: "qcm", status: "done", at },
    { userId: "b", type: "ingest", status: "error", at }, // pas une génération
    { userId: "b", type: "qcm", status: "running", at }, // pas terminé
  ];
  const u = computeUsage(gens, jobs, NOW);
  assert.deepEqual(u.byKind, [
    { kind: "exam", total: 2, mcp: 1, web: 1 },
    { kind: "qcm", total: 1, mcp: 1, web: 0 },
    { kind: "hint", total: 1, mcp: 0, web: 0 },
  ]);
  assert.ok(Math.abs(u.mcpShare! - 2 / 3) < 1e-9);
  assert.deepEqual([u.jobs30d, u.failed30d], [3, 1]);
  assert.ok(Math.abs(u.failRate! - 1 / 3) < 1e-9);
});
