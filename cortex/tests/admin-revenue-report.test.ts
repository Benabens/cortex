/**
 * CONSOLE ADMIN — page Revenus : ARR, ARPU, taux de perte et LTV (seulement sur une base qui le
 * permet), passage du brut au net, packs face aux abonnements, mouvements du MRR par tranche et
 * prévision à 3 mois aux hypothèses écrites. Faits écrits à la main.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { parsePeriod } from "../lib/admin/period";
import { indexMrr, type MrrInvoice } from "../lib/admin/revenue";
import { sumMovements } from "../lib/admin/movements";
import { forecast, movementSeries, revenueBreakdown, subscriptionSummary } from "../lib/admin/revenue-report";

const DAY = 86_400_000;
const NOW = Date.parse("2026-12-05T12:00:00Z");
const ago = (days: number) => NOW - days * DAY;
const inv = (userId: string, daysAgo: number, basisUsd: number, interval: "month" | "year" = "month"): MrrInvoice => ({ userId, paidAt: ago(daysAgo), basisUsd, interval });
/** Abonné mensuel depuis `from` jours, renouvelé tous les 30 jours jusqu'à `to` jours (0 = toujours là). */
const monthly = (userId: string, from: number, usd: number, to = 0) => {
  const out: MrrInvoice[] = [];
  for (let a = from; a >= Math.max(to, 0); a -= 30) out.push(inv(userId, a, usd));
  return out;
};

test("abonnés, MRR, ARR et ARPU à l'instant", () => {
  const idx = indexMrr([...monthly("a", 100, 30), ...monthly("b", 20, 20), inv("c", 10, 240, "year")], []);
  const s = subscriptionSummary(idx, NOW);
  assert.equal(s.mrr, 70);
  assert.equal(s.subscribers, 3);
  assert.equal(s.arr, 840);
  assert.equal(s.arpu, Math.round((70 / 3) * 100) / 100);
});

test("taux de perte mensuel et LTV : seulement sur une base d'au moins 5 abonnés", () => {
  // 6 abonnés depuis 120 jours ; « f » arrête de payer il y a 70 jours (plus de MRR il y a ~36 jours).
  const invoices = [...["a", "b", "c", "d", "e"].flatMap((u) => monthly(u, 120, 30)), ...monthly("f", 120, 30, 70)];
  const s = subscriptionSummary(indexMrr(invoices, []), NOW);
  assert.equal(s.churn.lost, 1);
  assert.ok(s.churn.base >= 15, "trois mois de base cumulée");
  assert.equal(s.churn.rate, s.churn.lost / s.churn.base);
  assert.equal(s.ltv, Math.round((s.arpu! / s.churn.rate!) * 100) / 100);

  const small = subscriptionSummary(indexMrr([...monthly("a", 120, 30), ...monthly("f", 120, 30, 70)], []), NOW);
  assert.equal(small.churn.rate, null, "deux abonnés : pas de taux qui veuille dire quelque chose");
  assert.equal(small.ltv, null);
});

test("aucune perte observée : pas de LTV (elle serait infinie), le taux vaut 0", () => {
  const s = subscriptionSummary(indexMrr(["a", "b", "c", "d", "e"].flatMap((u) => monthly(u, 120, 30)), []), NOW);
  assert.equal(s.churn.rate, 0);
  assert.equal(s.ltv, null);
});

test("du brut au net : remboursements, TVA gardée, frais Stripe ; la somme retombe sur le net", () => {
  const pay = (kind: "pack" | "subscription", grossUsd: number, refundedUsd: number, basisUsd: number, netUsd: number) =>
    ({ userId: "u", kind, paidAt: ago(2), grossUsd, refundedUsd, basisUsd, netUsd, taxUsd: 0, feeUsd: 0 });
  const b = revenueBreakdown([pay("pack", 36, 0, 30, 28.5), pay("subscription", 24, 24, 0, -0.3), pay("pack", 12, 0, 10, 9.4)], [ago(7), NOW]);
  assert.equal(b.grossUsd, 72);
  assert.equal(b.refundedUsd, 24);
  assert.equal(b.taxUsd, 8, "36 − 30 + 12 − 10 : la TVA de ce qui est gardé");
  assert.equal(b.feeUsd, 2.4, "1,5 + 0,3 + 0,6 : frais, frais de litige compris");
  assert.equal(b.netUsd, 37.6);
  assert.equal(Math.round((b.grossUsd - b.refundedUsd - b.taxUsd - b.feeUsd) * 100) / 100, b.netUsd);
  assert.deepEqual([b.byKind.pack.count, b.byKind.pack.netUsd, b.byKind.subscription.netUsd], [2, 37.9, -0.3]);
});

test("mouvements du MRR par tranche : chaque tranche range ses écarts", () => {
  const idx = indexMrr([inv("a", 3, 30), ...monthly("b", 36, 20, 31)], []);
  const p = parsePeriod({ p: "7d" }, NOW);
  const series = movementSeries(idx, p);
  assert.equal(series.length, p.buckets.length);
  const total = (k: "new" | "churn") => Math.round(series.reduce((s, m) => s + m[k], 0) * 100) / 100;
  assert.equal(total("new"), 30, "a s'abonne il y a 3 jours");
  assert.equal(total("churn"), -20, "b n'a pas renouvelé : perte quand sa couverture s'éteint");
});

test("prévision à 3 mois : gain net moyen de MRR par mois prolongé en ligne droite, packs à leur moyenne sur 90 jours (HT, avant frais, comme le MRR)", () => {
  // MRR : 100 il y a 90 jours, 110 à 60, 121 à 30, 133,1 maintenant → +11,03 $ par mois en moyenne.
  const steps = [[90, 100], [60, 110], [30, 121], [0, 133.1]] as const;
  const invoices: MrrInvoice[] = steps.map(([daysAgo, usd]) => inv("a", daysAgo + 0.5, usd));
  const packs = [{ kind: "pack" as const, paidAt: ago(80), basisUsd: 30 }, { kind: "pack" as const, paidAt: ago(10), basisUsd: 60 }];
  const f = forecast(indexMrr(invoices, []), packs, NOW, ago(200));
  assert.equal(f.monthlyGain, 11.03);
  assert.equal(f.packsPerMonth, 30, "90 $ sur 90 jours");
  assert.deepEqual(f.months.map((m) => m.mrr), [144.13, 155.17, 166.2]);
  assert.equal(f.months[0].total, 174.13);
  assert.equal(f.history, 3, "trois mois d'historique pour la tendance");

  const young = forecast(indexMrr([inv("a", 5, 30)], []), [], NOW, ago(5));
  assert.equal(young.history, 0);
  assert.equal(young.monthlyGain, 0, "moins d'un mois d'historique : MRR tenu constant");
  assert.deepEqual(young.months.map((m) => m.mrr), [30, 30, 30]);

  const falling = forecast(indexMrr([inv("a", 45.5, 100), inv("a", 15.5, 10)], []), [], NOW, ago(46));
  assert.deepEqual(falling.months.map((m) => m.mrr), [0, 0, 0], "une tendance à la baisse s'arrête à zéro");

  // Ventes ouvertes il y a 21 jours : la moyenne des packs porte sur ces 21 jours, pas sur 90.
  const fresh = forecast(indexMrr([], []), [{ kind: "pack" as const, paidAt: ago(3), basisUsd: 21 }], NOW, ago(21));
  assert.deepEqual([fresh.packDays, fresh.packsPerMonth], [21, 30]);
  assert.equal(forecast(indexMrr([], []), [], NOW, null).packDays, 0, "aucune vente : rien à prolonger");
});

test("pont de la période : somme des tranches, du MRR au début de la première au MRR de fin", () => {
  // « n » arrive et repart dans la période : invisible d'un bout à l'autre, mais compté tranche par tranche.
  const idx = indexMrr([...monthly("a", 100, 30), inv("n", 50, 20), inv("b", 2, 40)], []);
  const p = parsePeriod({ p: "90d" }, NOW);
  const total = sumMovements(movementSeries(idx, p));
  assert.equal(total.new, 60, "n (il y a 50 jours) et b (il y a 2 jours)");
  assert.equal(total.churn, -20, "n perd sa couverture il y a 20 jours");
  assert.deepEqual([total.counts.new, total.counts.churn], [2, 1]);
  assert.equal(total.net, 40, "le solde redonne l'écart de MRR : 30 → 70");
});
