/**
 * Page « Abonnement & crédits » — la vue est PURE (BillingView) : on la rend
 * côté serveur état par état et on vérifie ce que l'utilisateur lit, sans
 * navigateur : facturation coupée, compte sans abonnement, abonnement actif
 * avec recharge, solde négatif après reprise, CGV non acceptées (achat
 * bloqué), achats fermés (raison affichée), retour Stripe.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderIntl } from "./helpers/intl";

type Props = import("../app/compte/BillingPanel").BillingViewProps;
const noop = () => {};
const base = (over: Partial<Props["data"]> = {}): Props["data"] => ({
  billing: true,
  purchase: { enabled: true, reason: null },
  legal: { terms: "https://x/cgv", privacy: "https://x/priv", refund: "https://x/remb", notice: "https://x/mentions" },
  terms: { version: "2026-09", accepted: true, acceptedAt: "2026-09-26 10:00:00", withdrawalAccepted: true, withdrawalAcceptedAt: "2026-09-26 10:00:00" },
  balance: 12,
  purchased: 12,
  subscription: null,
  costs: { exam: 2, qcm: 1, exercise: 1, assist: 0.1 },
  transactions: [
    { delta: 10, subAmount: 0, reason: "achat credits_10", ref: "stripe:cs:1", created_at: "2026-09-20 10:00:00" },
    { delta: 0, subAmount: 2, reason: "génération exam", ref: "job:a:ml:1", created_at: "2026-09-21 10:00:00" },
  ],
  offers: [
    { plan: "pro_monthly", kind: "subscription", label: "Pro — mensuel", credits: 20, interval: "month", price: { amount: 14.9, currency: "EUR" } },
    { plan: "pro_yearly", kind: "subscription", label: "Pro — annuel", credits: 20, interval: "year", price: { amount: 149, currency: "EUR" } },
    { plan: "credits_10", kind: "pack", label: "Pack de 10 crédits", credits: 10, interval: null, price: { amount: 9, currency: "EUR" } },
  ],
  ...over,
});
async function render(data: Props["data"], extra: Partial<Props> = {}): Promise<string> {
  const { BillingView } = await import("../app/compte/BillingPanel");
  return renderIntl(createElement(BillingView, { data, busy: null, actionError: null, retour: null, onRefresh: noop, onAcceptTerms: noop, onCheckout: noop, onPortal: noop, ...extra }));
}
const buttons = (html: string) => [...html.matchAll(/<button[^>]*>/g)].map((m) => m[0]);
/** Attribut HTML `disabled` (pas la classe utilitaire `disabled:` de Tailwind). */
const isDisabled = (tag: string) => /\sdisabled(?:=""|(?=[\s>]))/.test(tag);

test("facturation coupée : un message, aucune offre", async () => {
  const html = await render(base({ billing: false }));
  assert.match(html, /facturation n’est pas activée/);
  assert.ok(!/S’abonner/.test(html));
});

test("compte sans abonnement, CGV acceptées : consentement par offre avant activation, prix et historique", async () => {
  const html = await render(base());
  assert.match(html, /Solde disponible/);
  assert.match(html, /12 crédits/);
  assert.match(html, /Aucun abonnement/);
  // fr-FR : virgule décimale, pas de décimales inutiles, espace insécable avant €.
  assert.match(html, /14,90\u00a0€ \/ mois/);
  assert.ok(!/14\.90|149[.,]00|(?<![0-9])9[.,]00/.test(html), "aucun format anglo-saxon ni décimales inutiles");
  assert.match(html, /149\u00a0€ \/ an/);
  assert.match(html, /(?<![0-9,])9\u00a0€/);
  assert.equal(buttons(html).filter(isDisabled).length, 3, "chaque achat attend son consentement propre");
  assert.match(html, /perdre mon droit de rétractation dès leur première utilisation/);
  assert.match(html, /montant proportionnel au service déjà fourni restera dû/);
  assert.match(html, /acceptées le 26 septembre 2026/);
  // L'historique se lit : jamais la raison brute du ledger (« achat credits_10 », « génération exam »).
  assert.match(html, /Achat de crédits/);
  assert.match(html, /Examen écrit/);
  assert.doesNotMatch(html, /achat credits_10|génération exam/);
  // Les textes légaux vivent au pied de la coquille, sur toutes les pages (tests/ui-coherence.test.ts).
  assert.doesNotMatch(html, /Mentions légales/);
});

test("compte sans mouvement : indique comment acheter sans promettre de crédits offerts", async () => {
  const html = await render(base({ balance: 0, purchased: 0, transactions: [] }));
  assert.match(html, /Choisis un abonnement ou un pack/);
  assert.ok(!/crédits? offerts?/i.test(html));
});

test("offres : ce qu'elles ouvrent en plus des crédits (le cloud des fichiers), avec au-dessus ce que coûte un cours et ce qui borne l'usage", async () => {
  const costs = { exam: 2, qcm: 1, exercise: 1, assist: 0.1, prepare: 2, format: 1 };
  const html = await render(base({ costs, quotas: { gen: 3, assist: 20 }, storageQuotaMb: 200 }));
  // Les deux offres Pro (mensuelle, annuelle) mettent la méthode en premier, puis le cloud (Premium) ; aucune ne promet un nombre de cours.
  const subscriptionOffer = "Séances guidées avec Claude ou ChatGPT, dossier de notes Markdown par matière sur ton ordinateur (avancement, à revoir, journal d’erreurs, ce qui tombe), suivi de tes points faibles · tes fichiers dans le cloud · 20 crédits par mois, non reportables";
  assert.equal(html.split(subscriptionOffer).length - 1, 2);
  assert.match(html, /10 crédits, sans date d’expiration · tes fichiers dans le cloud pendant 12 mois/);
  assert.ok(!/Autant de cours/.test(html), "plus de promesse sur le nombre de cours");
  // Une fois, sous « Recharger », avant la première offre : un cours n'est pas gratuit, et l'usage a des bornes.
  const note = "Préparer un cours coûte 2 crédits, relire le format de ses annales 1 crédit, et chaque génération utilise des crédits. Par jour et par compte : 3 générations et 20 aides. Stockage : 200\u00a0Mo de fichiers.";
  assert.equal(html.split(note).length - 1, 1);
  assert.ok(html.indexOf("Recharger") < html.indexOf(note) && html.indexOf(note) < html.indexOf("tes fichiers dans le cloud"));
  assert.ok(!/illimit/i.test(html), "aucune promesse d'illimité");
  assert.ok(!/Limites par compte/.test(html), "la phrase ne se donne pas pour la liste complète des limites");
  // Limites levées ou inconnues : l'écran n'invente aucun chiffre.
  const open = await render(base({ costs, quotas: { gen: null, assist: null }, storageQuotaMb: null }));
  assert.match(open, /chaque génération utilise des crédits\.<\/p>/);
  assert.ok(!/Par jour et par compte|Stockage :/.test(open));
  const partial = await render(base({ costs, quotas: { gen: 1, assist: null }, storageQuotaMb: null }));
  assert.match(partial, /Par jour et par compte : 1 génération\.<\/p>/);
  // Tout coupé (kill-switch « 0 ») : les zéros sont dits tels quels.
  const cut = await render(base({ costs, quotas: { gen: 0, assist: 0 }, storageQuotaMb: 0 }));
  assert.match(cut, /Par jour et par compte : 0 génération et 0 aide\. Stockage : 0\u00a0Mo de fichiers\./);
  // Tarifs réglés autrement (CREDITS_COST_JSON) : ce sont eux qui s'affichent.
  assert.match(await render(base({ costs: { ...costs, prepare: 3, format: 0.5 } })), /Préparer un cours coûte 3 crédits, relire le format de ses annales 0,5 crédit,/);
  // Réponse d'un serveur plus ancien (déploiement en cours) : la phrase reste vraie, sans chiffre.
  const old = await render(base());
  assert.match(old, /Préparer un cours, relire le format de ses annales et chaque génération utilisent des crédits\.<\/p>/);
});

test("D9 (02/12/2026) : le quota d'imports du jour (Pro, relevé) s'affiche à côté des autres limites", async () => {
  const costs = { exam: 2, qcm: 1, exercise: 1, assist: 0.1, prepare: 2, format: 1 };
  const html = await render(base({ costs, quotas: { gen: 3, assist: 20, ingest: 100 }, storageQuotaMb: 200 }));
  assert.match(html, /Par jour et par compte : 3 générations et 20 aides\. Imports : 100 par jour\. Stockage : 200\u00a0Mo de fichiers\./);
  // Levée (propriétaire, ou DAILY_INGEST_QUOTA_PRO=unlimited) : aucun chiffre inventé.
  const unlimited = await render(base({ costs, quotas: { gen: 3, assist: 20, ingest: null }, storageQuotaMb: 200 }));
  assert.ok(!/Imports :/.test(unlimited));
});

test("abonnement actif : reste / plafond, date de recharge, bouton Gérer, abonnements non re-souscriptibles", async () => {
  const html = await render(base({
    balance: 27, purchased: 10,
    subscription: { status: "active", standing: "live", live: true, plan: "cortex_pro_monthly", creditsThisMonth: 17, monthlyCredits: 20, periodEnd: "2026-10-26 10:00:00", nextRechargeAt: "2026-10-01", cancelsAtPeriodEnd: false, manageable: true },
  }));
  assert.match(html, /17 \/ 20/);
  assert.match(html, /recharge le 1 octobre 2026/);
  assert.match(html, /Gérer mon abonnement/);
  assert.match(html, /tu as déjà un abonnement/);
  const disabledSub = buttons(html).filter(isDisabled);
  assert.equal(disabledSub.length, 3, "les offres attendent leur consentement et les abonnements restent indisponibles");
});

test("solde négatif après reprise Stripe : avertissement explicite", async () => {
  const html = await render(base({ balance: -4, purchased: -4 }));
  assert.match(html, /Solde négatif/);
  assert.match(html, /-4 crédits|−4 crédits/);
});

test("CGV non acceptées : une case CGV et trois consentements propres aux offres", async () => {
  const html = await render(base({ terms: { version: "2026-09", accepted: false, acceptedAt: null, withdrawalAccepted: false, withdrawalAcceptedAt: null } }));
  assert.equal((html.match(/type="checkbox"/g) ?? []).length, 4, "case CGV + consentement de chaque offre");
  assert.match(html, /href="https:\/\/x\/remb"[^>]*>[^<]*[Pp]olitique de remboursement/);
  assert.match(html, /consentements propres à chaque achat/);
  // Les offres restent désactivées ; le bouton de confirmation existe (désactivé tant que les cases ne sont pas cochées).
  const offerButtons = buttons(html).filter((b) => !/Confirmer/.test(b));
  assert.equal(offerButtons.filter(isDisabled).length, 3, "les trois offres sont désactivées");
  assert.ok(buttons(html).some((b) => /Confirmer/.test(b)), "bouton de confirmation présent");
});

test("CGV acceptées : seuls les consentements propres aux trois offres sont demandés", async () => {
  const html = await render(base({ terms: { version: "2026-09", accepted: true, acceptedAt: "2026-09-01 10:00:00", withdrawalAccepted: false, withdrawalAcceptedAt: null } }));
  assert.equal((html.match(/type="checkbox"/g) ?? []).length, 3);
  assert.match(html, /droit de rétractation/);
  assert.match(html, /acceptées le/);
  assert.equal(buttons(html).filter((b) => !/Confirmer/.test(b)).filter(isDisabled).length, 3, "achats désactivés tant que leur consentement manque");
});

test("achats fermés : la raison est affichée, tout est désactivé", async () => {
  const html = await render(base({ purchase: { enabled: false, reason: "Les achats sont suspendus : les documents légaux ne sont pas publiés." } }));
  assert.match(html, /documents légaux ne sont pas publiés/);
  assert.equal(buttons(html).filter(isDisabled).length, 3);
});

test("retour de Stripe : confirmation ou annulation en clair", async () => {
  assert.match(await render(base(), { retour: "ok" }), /Paiement confirmé/);
  assert.match(await render(base(), { retour: "annule" }), /Rien n’a été débité/);
});

test("revue : hors production sans liens légaux mais achats ouverts (staging), la case CGV reste cochable", async () => {
  const html = await render(base({
    legal: { terms: null, privacy: null, refund: null, notice: null },
    terms: { version: "2026-09", accepted: false, acceptedAt: null, withdrawalAccepted: false, withdrawalAcceptedAt: null },
  }));
  const checkbox = /<input[^>]*type="checkbox"[^>]*>/.exec(html)?.[0] ?? "";
  assert.ok(checkbox, "case présente");
  assert.ok(!/\sdisabled(?:=""|(?=[\s>]))/.test(checkbox), "la case ne doit pas être désactivée quand l'API autorise l'achat");
  assert.match(html, /non publiés|non configurés/i);
});

test("conditions de renouvellement affichées à côté des offres d'abonnement, AVANT tout achat", async () => {
  // Compte neuf : aucune souscription, donc l'ancien bloc « Gérer mon abonnement » (qui portait
  // seule l'information) n'est pas rendu. L'information doit être là quand même.
  const html = await render(base({ subscription: null }));
  assert.match(html, /Renouvellement automatique chaque mois/);
  assert.match(html, /Renouvellement automatique chaque année/);
  assert.match(html, /[Rr]ésiliable à tout moment/);
  assert.match(html, /effet en fin de période/);
  assert.match(html, /Mon compte/);
  // Le pack n'est pas un abonnement : aucune mention de renouvellement sur sa ligne.
  const packRow = /<li[^>]*>(?:(?!<\/li>)[\s\S])*Pack de 10 crédits(?:(?!<\/li>)[\s\S])*<\/li>/.exec(html)?.[0] ?? "";
  assert.ok(packRow, "la ligne du pack est rendue");
  assert.ok(!/[Rr]enouvellement/.test(packRow), "un pack ne se renouvelle pas");
  assert.match(packRow, /sans date d’expiration/);
  // D9 : un achat de crédits seul ne donne pas la méthode — le pack ne doit pas l'annoncer.
  assert.ok(!/Séances guidées|dossier de notes Markdown/.test(packRow), "le pack n'annonce pas la méthode");
  const subRow = /<li[^>]*>(?:(?!<\/li>)[\s\S])*Pro mensuel(?:(?!<\/li>)[\s\S])*<\/li>/.exec(html)?.[0] ?? "";
  assert.match(subRow, /Séances guidées avec Claude ou ChatGPT/, "l'abonnement annonce la méthode avant le cloud et les crédits");
});

test("paiements et factures : chaque paiement encaissé, son montant au centime et le lien vers sa facture PDF", async () => {
  const html = await render(base({ payments: [
    { id: "in_2", kind: "subscription", amountCents: 1490, currency: "eur", paidAt: "2026-11-10 10:00:00" },
    { id: "cs_1", kind: "pack", amountCents: 630, currency: "eur", paidAt: "2026-11-01 10:00:00" },
  ] }));
  assert.match(html, /Paiements et factures/);
  assert.match(html, /14,90 €/);
  assert.match(html, /6,30 €/);
  assert.match(html, /href="\/api\/billing\/invoices\/cs_1"/);
  assert.match(html, /href="\/api\/billing\/invoices\/in_2"/);
  assert.match(html, /Abonnement Pro/);
  assert.match(html, /Pack de crédits/);
  const none = await render(base({ payments: [] }));
  assert.ok(!/Paiements et factures/.test(none), "rien à télécharger : pas de section");
});
