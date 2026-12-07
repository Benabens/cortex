/**
 * CONSOLE ADMIN — MRR reconstruit depuis les factures d'abonnement encaissées (comme ChartMogul) :
 * une facture couvre son intervalle (mois ou année, ramenée au mois), hors taxes et hors part
 * remboursée ; un désabonnement arrête la contribution à sa date. Ce calcul donne le MRR à n'importe
 * quelle date, donc sa courbe et ses mouvements, là où l'état des abonnements ne donne que maintenant.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { invoiceInterval, mrrAt, type MrrInvoice, type MrrSubscription } from "../lib/admin/revenue";

const DAY = 86_400_000;
const T0 = Date.parse("2026-09-01T10:00:00Z");
const at = (d: number) => T0 + d * DAY;
const inv = (userId: string, d: number, basisUsd: number, interval: "month" | "year" = "month"): MrrInvoice => ({ userId, paidAt: at(d), basisUsd, interval });

test("une facture mensuelle compte un mois, puis s'éteint sans renouvellement", () => {
  const invoices = [inv("u1", 0, 30)];
  assert.equal(mrrAt(invoices, [], at(-1)), 0, "avant le premier paiement");
  assert.equal(mrrAt(invoices, [], at(10)), 30);
  assert.equal(mrrAt(invoices, [], at(33)), 30, "trois jours de grâce pour un renouvellement encaissé en retard");
  assert.equal(mrrAt(invoices, [], at(40)), 0, "aucun renouvellement : plus de MRR");
});

test("une facture annuelle compte un douzième par mois toute l'année", () => {
  const invoices = [inv("u2", 0, 240, "year")];
  assert.equal(mrrAt(invoices, [], at(5)), 20);
  assert.equal(mrrAt(invoices, [], at(300)), 20);
  assert.equal(mrrAt(invoices, [], at(370)), 0);
});

test("le renouvellement prend le relais ; deux comptes s'additionnent", () => {
  const invoices = [inv("u1", 0, 30), inv("u1", 30, 25), inv("u3", 12, 10)];
  assert.equal(mrrAt(invoices, [], at(31)), 25 + 10, "la dernière facture du compte fait foi");
});

test("un désabonnement arrête la contribution à sa date", () => {
  const invoices = [inv("u1", 0, 30)];
  const subs: MrrSubscription[] = [{ userId: "u1", status: "canceled", statusAt: at(15) }];
  assert.equal(mrrAt(invoices, subs, at(10)), 30);
  assert.equal(mrrAt(invoices, subs, at(20)), 0);
  // Réabonné ensuite : la nouvelle facture, postérieure au désabonnement, compte de nouveau.
  assert.equal(mrrAt([...invoices, inv("u1", 50, 30)], subs, at(55)), 30);
});

test("les comptes exclus (propriétaire) ne comptent pas", () => {
  assert.equal(mrrAt([inv("owner", 0, 30), inv("u1", 0, 10)], [], at(3), new Set(["owner"])), 10);
});

test("intervalle d'une facture : le prix Stripe qui correspond, sinon la formule du compte, sinon le mois", () => {
  const prices = [
    { amountCents: 3000, currency: "eur", interval: "month" as const },
    { amountCents: 24000, currency: "eur", interval: "year" as const },
  ];
  assert.equal(invoiceInterval({ amountCents: 24000, currency: "eur" }, prices, null), "year");
  assert.equal(invoiceInterval({ amountCents: 3000, currency: "EUR" }, prices, "pro_yearly"), "month", "le prix exact passe avant la formule");
  // Montant hors catalogue (prorata, ancien prix) : la formule actuelle du compte, à défaut le mois.
  assert.equal(invoiceInterval({ amountCents: 18000, currency: "eur" }, prices, "pro_yearly"), "year");
  assert.equal(invoiceInterval({ amountCents: 1490, currency: "eur" }, [], null), "month");
});
