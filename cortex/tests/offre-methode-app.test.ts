/**
 * L'achat unique de la méthode, visible dans l'app : les deux choix du verrou (Pro / méthode à vie,
 * prix lu dans l'offre), l'état « acheté » de la page Méthode, et la carte d'offre de /compte
 * (ancres, offre incluse dans Pro, offre déjà possédée). Rendu statique, sans navigateur ni base.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderIntl } from "./helpers/intl";
import { translator } from "../lib/i18n/translate";
import type { Locale } from "../lib/i18n/locale";

const tFor = (locale: Locale) => {
  const tr = translator(locale);
  return (key: string, values?: Record<string, string | number>) => (tr as unknown as (k: string, v?: Record<string, string | number>) => string)(`method.paywall.${key}`, values);
};
const hrefs = (html: string) => [...html.matchAll(/<a[^>]*href="([^"]*)"/g)].map((m) => m[1]);

async function paywall(price: string | null, locale: Locale = "fr") {
  const { MethodPaywall } = await import("../components/method/MethodPaywall");
  return renderIntl(createElement(MethodPaywall, { t: tFor(locale), price }), locale);
}

test("verrou : deux choix, Pro et la méthode à vie, avec le prix de l'offre et les crédits non inclus", async () => {
  const html = await paywall("49 €");
  assert.deepEqual(hrefs(html), ["/compte#offre-pro_monthly", "/compte#offre-methode_lifetime"]);
  assert.match(html, /Paiement unique — accès à vie à la méthode/);
  assert.match(html, /49 €/);
  assert.match(html, /crédits de génération ne sont pas inclus/);
});

test("verrou : offre absente → seul le CTA Pro, aucune mention de l'accès à vie", async () => {
  const html = await paywall(null);
  assert.deepEqual(hrefs(html), ["/compte#offre-pro_monthly"]);
  assert.ok(!/à vie|unique/i.test(html));
});

test("verrou en anglais", async () => {
  const html = await paywall("€49", "en");
  assert.match(html, /One-time payment — lifetime access to the method/);
  assert.match(html, /€49/);
  assert.match(html, /Generation credits are not included/);
});

test("prix lu depuis listOffers : l'offre à vie avec un prix, sinon rien", async () => {
  const { lifetimeOfferPrice } = await import("../lib/method/offer");
  const pro = { plan: "pro_monthly", kind: "subscription", label: "Pro", credits: 20, interval: "month", price: { amount: 14.9, currency: "EUR" } } as const;
  const life = { plan: "methode_lifetime", kind: "lifetime", label: "Méthode", credits: 0, interval: null, price: { amount: 49, currency: "EUR" } } as const;
  assert.deepEqual(lifetimeOfferPrice([pro, life]), { amount: 49, currency: "EUR" });
  assert.equal(lifetimeOfferPrice([pro]), null);
  assert.equal(lifetimeOfferPrice([pro, { ...life, price: null }]), null);
});

test("état acheté : « Accès à vie » discret, aucun bouton", async () => {
  const { LifetimeAccessNote } = await import("../components/method/MethodPaywall");
  const html = renderIntl(createElement(LifetimeAccessNote, { t: tFor("fr") }));
  assert.match(html, /Accès à vie/);
  assert.ok(!/<a |<button/.test(html));
});

type Props = import("../app/compte/BillingPanel").BillingViewProps;
const noop = () => {};
const offers: Props["data"]["offers"] = [
  { plan: "pro_monthly", kind: "subscription", label: "Pro — mensuel", credits: 20, interval: "month", price: { amount: 14.9, currency: "EUR" } },
  { plan: "methode_lifetime", kind: "lifetime", label: "La méthode", credits: 0, interval: null, price: { amount: 49, currency: "EUR" } },
];
const data = (over: Partial<Props["data"]> = {}): Props["data"] => ({
  billing: true,
  purchase: { enabled: true, reason: null },
  legal: { terms: "https://x/cgv", privacy: "https://x/p", refund: "https://x/r", notice: "https://x/m" },
  terms: { version: "2026-09", accepted: true, acceptedAt: "2026-09-26 10:00:00", withdrawalAccepted: true, withdrawalAcceptedAt: "2026-09-26 10:00:00" },
  balance: 0, purchased: 0, subscription: null, costs: { exam: 2, qcm: 1, exercise: 1, assist: 0.1 }, transactions: [], offers, ...over,
});
const sub = (standing: "live" | "renewing" | "unpaid"): NonNullable<Props["data"]["subscription"]> => ({
  plan: "pro_monthly", standing, creditsThisMonth: 20, monthlyCredits: 20, periodEnd: "2027-01-10 00:00:00", cancelsAtPeriodEnd: false, nextRechargeAt: null, manageable: true,
} as unknown as NonNullable<Props["data"]["subscription"]>);
async function billing(d: Props["data"]) {
  const { BillingView } = await import("../app/compte/BillingPanel");
  return renderIntl(createElement(BillingView, { data: d, busy: null, actionError: null, retour: null, onRefresh: noop, onAcceptTerms: noop, onCheckout: noop, onPortal: noop }));
}
const card = (html: string, plan: string) => html.split("<li ").find((s) => s.includes(`id="offre-${plan}"`)) ?? "";

test("/compte : chaque offre porte son ancre #offre-<plan>", async () => {
  const html = await billing(data());
  assert.match(html, /id="offre-pro_monthly"/);
  assert.match(html, /id="offre-methode_lifetime"/);
});

test("/compte : abonné Pro en règle → la méthode est « incluse dans ton Pro », sans consentement ni bouton d'achat", async () => {
  const html = await billing(data({ subscription: sub("live"), methode: false }));
  const life = card(html, "methode_lifetime");
  assert.match(life, /incluse dans ton Pro/i);
  assert.ok(!/<button/.test(life) && !/type="checkbox"/.test(life));
});

test("/compte : méthode déjà achetée → « Tu l’as déjà », ni consentement ni bouton d'achat ; sans achat ni Pro, le bouton existe", async () => {
  const owned = card(await billing(data({ methode: true })), "methode_lifetime");
  assert.match(owned, /Tu l’as déjà/);
  assert.ok(!/<button/.test(owned) && !/type="checkbox"/.test(owned), "aucun bouton d'achat nulle part une fois achetée");
  const free = card(await billing(data({ methode: false })), "methode_lifetime");
  assert.match(free, /<button/);
  assert.ok(!/incluse dans ton Pro/i.test(free));
});
