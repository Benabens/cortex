import type Stripe from "stripe";
import { authRun } from "@/db/auth-store";

/**
 * RELANCES, le fait « paiement interrompu » venu de Stripe : une session de paiement Cortex expirée
 * sans être finie (`checkout.session.expired`). LECTURE SEULE pour la facturation : le webhook
 * Stripe l'appelle à côté de son traitement, sans rien changer à sa réponse ni à ses tables ; on
 * garde seulement la session, le compte et le début du paiement (relance_checkout_expired).
 * Idempotent : une ligne par session, quel que soit le nombre de livraisons de l'événement.
 */

export type ExpiredCheckout = { sessionId: string; userId: string; startedAt: number; expiredAt: number };

/** Le fait porté par l'événement, ou null (autre type, autre application, compte inconnu). Pur. */
export function expiredCheckoutOf(event: Pick<Stripe.Event, "type" | "created" | "data">): ExpiredCheckout | null {
  if (event.type !== "checkout.session.expired") return null;
  const s = event.data.object as Partial<Stripe.Checkout.Session>;
  const meta = s.metadata ?? {};
  if (typeof meta.app === "string" && meta.app.toLowerCase() !== "cortex") return null;
  const userId = typeof meta.cortexUserId === "string" ? meta.cortexUserId.trim() : "";
  if (!userId || typeof s.id !== "string" || !s.id) return null;
  const expiredAt = Number(event.created) * 1000;
  const startedAt = Number.isFinite(Number(s.created)) && Number(s.created) > 0 ? Number(s.created) * 1000 : expiredAt;
  return { sessionId: s.id, userId, startedAt, expiredAt: Number.isFinite(expiredAt) ? expiredAt : startedAt };
}

/** Garde le fait de l'événement s'il en porte un. Ne lève que sur une panne de base (l'appelant l'avale). */
export async function noteExpiredCheckout(event: Pick<Stripe.Event, "type" | "created" | "data">): Promise<boolean> {
  const f = expiredCheckoutOf(event);
  if (!f) return false;
  await authRun(
    `INSERT INTO relance_checkout_expired (session_id, user_id, started_at, expired_at) VALUES (?, ?, ?, ?) ON CONFLICT (session_id) DO NOTHING`,
    f.sessionId, f.userId, new Date(f.startedAt).toISOString(), new Date(f.expiredAt).toISOString(),
  );
  return true;
}
