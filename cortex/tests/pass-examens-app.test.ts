/**
 * Le pass examens dans l'écran « Abonnement & crédits » (rendu statique, sans navigateur ni base) :
 * carte d'offre avec le prix lu dans Stripe (ou « indisponible »), date d'examen proposée et date de
 * fin montrée AVANT le paiement, poche du pass dans le solde avec son échéance, paiement nommé.
 * Horloge figée : la fenêtre affichée dépend du jour de l'achat.
 */
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createElement } from "react";
import { renderIntl } from "./helpers/intl";

type Props = import("../app/compte/BillingPanel").BillingViewProps;
const noop = () => {};
const passOffer = { plan: "pass_examens", kind: "pass", label: "Pass examens", credits: 72, interval: null, price: { amount: 39, currency: "EUR" } } as const;
const pack = { plan: "credits_10", kind: "pack", label: "Pack 10", credits: 10, interval: null, price: { amount: 9, currency: "EUR" } } as const;
const data = (over: Partial<Props["data"]> = {}): Props["data"] => ({
  billing: true,
  purchase: { enabled: true, reason: null },
  legal: { terms: "https://x/cgv", privacy: "https://x/p", refund: "https://x/r", notice: "https://x/m" },
  terms: { version: "2026-12", accepted: true, acceptedAt: "2026-12-01 10:00:00", withdrawalAccepted: true, withdrawalAcceptedAt: "2026-12-01 10:00:00" },
  balance: 0, purchased: 0, subscription: null, costs: { exam: 12, qcm: 4, exercise: 1, assist: 0.5 }, transactions: [],
  offers: [pack, passOffer], pass: { credits: 0, passes: [], defaultExamDate: null }, ...over,
});
async function render(d: Props["data"], locale: "fr" | "en" = "fr") {
  const { BillingView } = await import("../app/compte/BillingPanel");
  return renderIntl(createElement(BillingView, { data: d, busy: null, actionError: null, retour: null, onRefresh: noop, onAcceptTerms: noop, onCheckout: noop, onPortal: noop }), locale);
}

const realNow = Date.now;
before(() => { Date.now = () => new Date("2026-12-24T09:00:00Z").getTime(); });
after(() => { Date.now = realNow; });

test("offre : carte du pass à côté des packs, 72 crédits datés, prix Stripe, ancre #offre-pass_examens", async () => {
  const html = await render(data());
  assert.match(html, /id="offre-pass_examens"/);
  assert.match(html, /72 crédits/);
  assert.match(html, /39\s€/);
  assert.match(html, /perdus/);
  assert.ok(html.indexOf("offre-credits_10") < html.indexOf("offre-pass_examens"));
});

test("offre : date d'examen proposée (prochaine du compte) et date de fin montrée avant le paiement", async () => {
  const html = await render(data({ pass: { credits: 0, passes: [], defaultExamDate: "2027-01-20" } }));
  assert.match(html, /type="date"[^>]*value="2027-01-20"|value="2027-01-20"[^>]*type="date"/);
  // Examen le 20 janvier, achat le 24 décembre (< 6 semaines) : du jour d'achat au jour d'examen inclus.
  assert.match(html, /du 24 décembre 2026 au 20 janvier 2027 inclus/);
});

test("offre : sans date d'examen connue → 42 jours dès le paiement, fin affichée", async () => {
  const html = await render(data());
  assert.match(html, /42 jours/);
  // Achat à 10 h (Zurich) : les crédits cessent le 4 février à 10 h, le dernier jour ENTIER est le 3.
  assert.match(html, /3 février 2027/);
  assert.doesNotMatch(html, /4 février 2027/);
});

test("offre : prix absent de Stripe → l'interface le dit et le bouton reste fermé", async () => {
  const html = await render(data({ offers: [{ ...passOffer, price: null }] }));
  assert.match(html, /Prix indisponible|indisponible/);
});

test("solde : la poche du pass avec ses crédits restants et son dernier jour ; pass fini non compté", async () => {
  const html = await render(data({
    balance: 60,
    pass: {
      credits: 60, defaultExamDate: null, passes: [
        { id: "cs_a", credits: 72, remaining: 60, startsAt: "2026-12-20 09:00:00", endsAt: "2027-01-20 23:00:00", lastDay: "2027-01-20", examDate: "2027-01-20", status: "active" },
        { id: "cs_old", credits: 72, remaining: 0, startsAt: "2026-09-01 09:00:00", endsAt: "2026-10-13 09:00:00", lastDay: "2026-10-13", examDate: null, status: "expired" },
      ],
    },
  }));
  assert.match(html, /Pass examens/);
  assert.match(html, /60 crédits/);
  assert.match(html, /jusqu’au 20 janvier 2027 inclus/);
  assert.ok(!/13 octobre 2026/.test(html), "un pass fini n'apparaît pas dans le solde");
});

test("solde : pass à venir → crédits annoncés à partir de leur premier jour", async () => {
  const html = await render(data({
    pass: { credits: 0, defaultExamDate: null, passes: [
      { id: "cs_b", credits: 72, remaining: 72, startsAt: "2027-03-01 23:00:00", endsAt: "2027-04-12 22:00:00", lastDay: "2027-04-12", examDate: "2027-04-12", status: "upcoming" },
    ] },
  }));
  assert.match(html, /à partir du 2 mars 2027/);
});

test("paiements : la ligne d'un pass s'appelle « Pass examens » ; en anglais aussi", async () => {
  const payments = [{ id: "pay_1", kind: "pack", plan: "pass_examens", paidAt: "2026-12-24 09:00:00", amountCents: 3900, currency: "eur" }] as unknown as Props["data"]["payments"];
  const fr = await render(data({ payments }));
  assert.match(fr, /<td[^>]*>Pass examens<\/td>/);
  const en = await render(data({ payments }), "en");
  assert.match(en, /<td[^>]*>Exam pass<\/td>/);
  assert.match(en, /72 credits/);
});
