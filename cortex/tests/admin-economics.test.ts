/**
 * CONSOLE ADMIN — économie unitaire : coût du modèle par modèle et par type de génération, marge
 * par formule, comptes en perte (la règle de Ben : un compte reste en bénéfice), projection de la
 * dépense du mois face au plafond. Faits écrits à la main.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { accountsEconomics, collectedByUser, costBreakdown, marginByPlan, monthProjection, typeOfSite, type UsageRow } from "../lib/admin/economics";
import type { FactCost, FactPayment, FactUser } from "../lib/admin/types";

const d = (s: string) => Date.parse(`${s}T00:00:00Z`);
const user = (id: string, extra: Partial<FactUser> = {}): FactUser => ({
  id, email: `${id}@example.com`, createdAt: d("2026-11-01"), createdEstimated: false, method: "google",
  internal: false, owner: false, mcp: false, country: null, plan: null, lastActiveAt: null, firstGenerationAt: null, ...extra,
});
const row = (userId: string, day: string, model: string, site: string | null, usd: number, calls = 1): UsageRow => ({ userId, day: d(day), model, site, usd, calls });
const pay = (userId: string, day: string, kind: "pack" | "subscription", netUsd: number): FactPayment => ({ userId, kind, paidAt: d(day), grossUsd: netUsd + 1, netUsd });

const users = [
  user("owner", { owner: true, internal: true }),
  user("free"),
  user("packer"),
  user("pro", { plan: "pro_monthly" }),
  user("gone"),
];
const usage = [
  row("free", "2026-12-01", "claude-sonnet-5-5", "exam:writeExam", 2),
  row("packer", "2026-12-02", "claude-sonnet-5-5", "qcm:designQuestions", 5, 3),
  row("pro", "2026-12-02", "claude-opus-5-5", "exam:writeExam", 30, 2),
  row("pro", "2026-12-03", "claude-haiku-5-5", "searchCourse", 1, 4),
  row("owner", "2026-12-02", "claude-opus-5-5", "exam:writeExam", 50),
  row("packer", "2026-10-01", "claude-sonnet-5-5", "qcm:designQuestions", 9),
];
const payments = [
  pay("packer", "2026-12-02", "pack", 32), pay("pro", "2026-11-20", "subscription", 26), pay("pro", "2026-12-02", "subscription", 26),
  pay("gone", "2026-12-01", "subscription", 26),
];
const DEC: [number, number] = [d("2026-12-01"), d("2026-12-06")];
/** Coût horaire (lib/admin/facts.costs) tiré des lignes journalières : midi du jour. */
const hourly: FactCost[] = usage.map((r) => ({ userId: r.userId, at: r.day + 12 * 3_600_000, usd: r.usd, calls: r.calls }));

test("type d'un appel : le job qui l'a lancé (préfixe du site), sinon « hors job »", () => {
  assert.equal(typeOfSite("exam:writeExam"), "exam");
  assert.equal(typeOfSite("searchCourse"), "hors job");
  assert.equal(typeOfSite(null), "hors job");
});

test("coût par modèle et par type, comptes clients seulement, sur la fenêtre", () => {
  const b = costBreakdown(usage, DEC, new Set(["free", "packer", "pro"]));
  assert.equal(b.total, 38, "2 + 5 + 30 + 1 ; le propriétaire et octobre à part");
  assert.deepEqual(b.byModel.map((x) => [x.key, x.usd, x.calls]), [["claude-opus-5-5", 30, 2], ["claude-sonnet-5-5", 7, 4], ["claude-haiku-5-5", 1, 4]]);
  assert.deepEqual(b.byType.map((x) => [x.key, x.usd]), [["exam", 32], ["qcm", 5], ["hors job", 1]]);
  assert.equal(b.byModel[0].share, 30 / 38);
  assert.deepEqual([b.accounts, b.perAccount], [3, 12.67], "coût par compte client qui a consommé : 38 / 3");
  assert.deepEqual(b.byAccount.map((x) => [x.key, x.usd, x.calls]), [["pro", 31, 6], ["packer", 5, 3], ["free", 2, 1]], "coût de chaque compte client sur la fenêtre");
});

test("marge par formule : formule actuelle du compte ; pack = a acheté un pack sans abonnement", () => {
  const m = marginByPlan(users, payments, hourly, DEC);
  const by = Object.fromEntries(m.map((x) => [x.plan, x]));
  assert.deepEqual([by.free.accounts, by.free.revenueUsd, by.free.costUsd, by.free.marginUsd], [1, 0, 2, -2]);
  assert.deepEqual([by.pack.accounts, by.pack.revenueUsd, by.pack.costUsd, by.pack.marginUsd], [1, 32, 5, 27]);
  assert.deepEqual([by.pro_monthly.accounts, by.pro_monthly.revenueUsd, by.pro_monthly.costUsd], [1, 26, 31]);
  assert.equal(by.pro_yearly.accounts, 0);
  assert.deepEqual([by.lapsed.accounts, by.lapsed.revenueUsd], [1, 26], "abonné sans formule active : ni gratuit ni Pro");
  assert.equal(m.find((x) => x.plan === "pro_monthly")!.marginUsd, -5);
});

test("marge par formule : encaissé et coût sur la MÊME fenêtre, à l'heure près", () => {
  const start = Date.parse("2026-12-02T10:00:00Z");
  const w: [number, number] = [start, d("2026-12-06")];
  const pays = [pay("packer", "2026-12-02", "pack", 32), { ...pay("packer", "2026-12-02", "pack", 8), paidAt: start + 3_600_000 }];
  const cost: FactCost[] = [{ userId: "packer", at: start - 3_600_000, usd: 4, calls: 1 }, { userId: "packer", at: start, usd: 1, calls: 1 }];
  const pack = marginByPlan(users, pays, cost, w).find((x) => x.plan === "pack")!;
  assert.deepEqual([pack.revenueUsd, pack.costUsd], [8, 1], "le paiement de minuit et le coût de 9 h sont avant la fenêtre");
});

test("encaissé par compte : payeur = au moins un paiement réel (brut > 0) ; le net compte toutes ses lignes", () => {
  const c = collectedByUser([
    pay("a", "2026-12-01", "pack", 10),
    { userId: "a", kind: "subscription", paidAt: d("2026-12-02"), grossUsd: 0, netUsd: -0.3 },
    { userId: "z", kind: "subscription", paidAt: d("2026-12-02"), grossUsd: 0, netUsd: -0.3 },
  ]);
  assert.deepEqual([...c], [["a", 9.7]], "frais sans paiement : déduits du payeur, et « z » n'a jamais payé");
});

test("comptes : encaissé et coût depuis toujours ; ceux qui ont payé et coûtent plus sont en perte", () => {
  const a = accountsEconomics(users, payments, usage);
  assert.ok(!a.some((x) => x.userId === "owner"), "le propriétaire n'est pas un client");
  const pro = a.find((x) => x.userId === "pro")!;
  assert.deepEqual([pro.collectedUsd, pro.costUsd, pro.marginUsd, pro.losing], [52, 31, 21, false]);
  const packer = a.find((x) => x.userId === "packer")!;
  assert.deepEqual([packer.collectedUsd, packer.costUsd, packer.losing], [32, 14, false]);
  const free = a.find((x) => x.userId === "free")!;
  assert.equal(free.losing, false, "un gratuit qui consomme l'offre de bienvenue n'est pas « en perte » : il n'a rien payé");
  assert.equal(a[0].userId, "free", "trié par marge croissante : le moins rentable en tête");
  // Un gratuit qui consomme beaucoup ne doit pas cacher un payeur en perte : les comptes en perte passent devant.
  const heavy = accountsEconomics(
    [...users, user("burner"), user("packer2")],
    [...payments, pay("packer2", "2026-12-01", "pack", 3)],
    [...usage, row("burner", "2026-12-01", "claude-opus-5-5", "exam:writeExam", 400), row("packer2", "2026-12-01", "claude-sonnet-5-5", "qcm:x", 9)],
  );
  assert.deepEqual(heavy.slice(0, 2).map((x) => [x.userId, x.losing, x.marginUsd]), [["packer2", true, -6], ["burner", false, -400]]);
  assert.equal(a.find((x) => x.userId === "gone")!.plan, "lapsed");
});

test("projection de fin de mois : dépense au rythme des jours écoulés (mois calendaire UTC)", () => {
  const p = monthProjection(60, Date.parse("2026-12-11T00:00:00Z"));
  assert.equal(p.daysInMonth, 31);
  assert.equal(p.elapsedDays, 10);
  assert.equal(p.projectedUsd, 186);
  assert.equal(monthProjection(5, Date.parse("2026-12-01T03:00:00Z")).projectedUsd, null, "moins d'un jour écoulé : pas de projection");
});
