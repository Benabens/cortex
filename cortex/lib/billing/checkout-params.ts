import type Stripe from "stripe";
import { PLANS, type PlanKey } from "./stripe-events";
import { publicOrigin } from "@/lib/public-url";
import { checkoutBranding } from "./brand";

/** Paramètres de la session Checkout, testables sans réseau hors du module de route Next.js. */
export function checkoutParams(o: {
  plan: PlanKey; priceId: string; userId: string; email?: string | null;
  /** Client Stripe du compte (lib/billing/checkout-session) : exclusif de customer_email et customer_creation. */
  customer?: string;
  /** Expiration de la session (secondes Unix ; entre 30 min et 24 h chez Stripe). */
  expiresAt?: number;
}): Stripe.Checkout.SessionCreateParams & { metadata: Record<string, string> } {
  const origin = publicOrigin();
  if (!origin) throw new Error("AUTH_URL manquante");
  const spec = PLANS[o.plan];
  // `app` : le compte Stripe peut être PARTAGÉ avec d'autres applications — le webhook ne traite que ce qui porte Cortex.
  const metadata: Record<string, string> = { app: "cortex", cortexUserId: o.userId, plan: o.plan, ...(spec.credits ? { credits: String(spec.credits) } : {}) };
  return {
    mode: spec.mode,
    // Pas de `payment_method_types` : les moyens proposés (carte, Apple Pay, Google Pay,
    // Link) sont ceux activés dans le tableau de bord Stripe. Une liste écrite ici
    // prendrait sa place : ['card'] retirerait Link (docs/STRIPE-LIVE.md § 2).
    line_items: [{ price: o.priceId, quantity: 1 }],
    // Cortex en haut de la page, pas le nom public du compte partagé (lib/billing/brand).
    branding_settings: checkoutBranding(origin),
    // Champ « code promo » : seuls les codes créés dans le tableau de bord fonctionnent.
    // Un pack à 0 € n'est crédité que si son code est dans STRIPE_FREE_PROMO_CODES (webhook).
    // Pas de code sur la méthode à vie : un code à 100 % y donnerait une session à 0 €, que le webhook n'honore pas.
    allow_promotion_codes: o.plan !== "methode_lifetime",
    success_url: `${origin}/compte?achat=ok`,
    cancel_url: `${origin}/compte?achat=annule`,
    ...(o.customer ? { customer: o.customer } : o.email ? { customer_email: o.email } : {}),
    ...(o.expiresAt ? { expires_at: o.expiresAt } : {}),
    // Le webhook lit CES métadonnées pour attribuer au bon compte (source de vérité).
    metadata,
    ...(spec.mode === "payment"
      // Pack : facture émise (obligation légale), client Stripe créé pour rattacher remboursements et litiges.
      // …et métadonnées sur le PaymentIntent : la charge d'un remboursement les porte, même si l'achat est inconnu en base.
      ? {
          invoice_creation: { enabled: true },
          ...(o.customer ? {} : { customer_creation: "always" as const }),
          payment_intent_data: { metadata, statement_descriptor_suffix: "CORTEX" },
        }
      // Abonnement : métadonnées aussi sur l'abonnement → une facture arrivée avant le checkout retrouve l'utilisateur.
      : { subscription_data: { metadata } }),
  };
}
