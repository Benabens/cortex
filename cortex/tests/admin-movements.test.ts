/**
 * CONSOLE ADMIN — mouvements du MRR entre deux dates (comme ChartMogul) : chaque compte passe d'un
 * MRR de début à un MRR de fin, et cet écart est rangé dans une seule case (nouveau, réactivation,
 * hausse, baisse, perte). La somme des cases redonne toujours l'écart du MRR total.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { indexMrr, mrrAtIndexed, type MrrInvoice, type MrrSubscription } from "../lib/admin/revenue";
import { mrrMovements } from "../lib/admin/movements";

const DAY = 86_400_000;
const T0 = Date.parse("2026-09-01T10:00:00Z");
const at = (d: number) => T0 + d * DAY;
const inv = (userId: string, d: number, basisUsd: number, interval: "month" | "year" = "month"): MrrInvoice => ({ userId, paidAt: at(d), basisUsd, interval });

test("un premier abonnement est un nouveau MRR ; un désabonnement, une perte", () => {
  const subs: MrrSubscription[] = [{ userId: "b", status: "canceled", statusAt: at(20) }];
  const m = mrrMovements(indexMrr([inv("a", 15, 30), inv("b", 5, 25)], subs), at(10), at(25));
  assert.equal(m.new, 30);
  assert.equal(m.churn, -25);
  assert.deepEqual([m.reactivation, m.expansion, m.contraction], [0, 0, 0]);
  assert.equal(m.net, 5);
  assert.equal(m.counts.new, 1);
  assert.equal(m.counts.churn, 1);
});

test("un compte qui revient après une interruption est une réactivation, pas un nouveau", () => {
  // Facture du jour 0, rien ensuite : plus de MRR au jour 40 ; il repaie au jour 50.
  const m = mrrMovements(indexMrr([inv("a", 0, 30), inv("a", 50, 30)], []), at(40), at(55));
  assert.equal(m.reactivation, 30);
  assert.equal(m.new, 0);
});

test("passer à un montant mensuel plus haut est une hausse, plus bas une baisse", () => {
  // a : 30 $/mois → annuel 480 $ (40 $/mois) ; b : 30 $/mois → 20 $/mois.
  const idx = indexMrr([inv("a", 0, 30), inv("a", 20, 480, "year"), inv("b", 0, 30), inv("b", 25, 20)], []);
  const m = mrrMovements(idx, at(10), at(28));
  assert.equal(m.expansion, 10);
  assert.equal(m.contraction, -10);
  assert.equal(m.counts.expansion, 1);
  assert.equal(m.counts.contraction, 1);
});

test("la somme des mouvements redonne l'écart du MRR total", () => {
  const subs: MrrSubscription[] = [{ userId: "c", status: "canceled", statusAt: at(33) }];
  const idx = indexMrr(
    [inv("a", 0, 30), inv("a", 30, 25), inv("b", 31, 10), inv("c", 2, 20), inv("d", 0, 15), inv("d", 45, 15, "year"), inv("e", 0, 12, "year")],
    subs,
  );
  const [from, to] = [at(20), at(50)];
  const m = mrrMovements(idx, from, to);
  assert.equal(m.net, Math.round((mrrAtIndexed(idx, to) - mrrAtIndexed(idx, from)) * 100) / 100);
  assert.equal(Math.round((m.new + m.reactivation + m.expansion + m.contraction + m.churn) * 100) / 100, m.net);
});
