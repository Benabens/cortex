import { authGet, authTx, type AuthTx } from "@/db/auth-store";
import { dbDriverName, nowStr } from "@/db/q";
import { log } from "@/lib/metrics";
import type { PlanKey } from "./stripe-events";

/**
 * DROITS PERMANENTS d'un compte (table `entitlements`, une ligne par compte et par droit).
 *
 * Un seul droit aujourd'hui : `methode`, la méthode Cortex achetée en paiement unique (décision du
 * 16/12/2026 : accès à vie, SANS les crédits mensuels du Pro), ou accordée à la main (`grant`).
 * lib/method/access le lit après l'abonnement ; un achat de crédits seul ne le donne jamais.
 *
 * Idempotence : la clé (user_id, kind) est unique, et un achat est reconnu par sa session Checkout
 * (`stripe_ref`). Accorder deux fois le même achat ne change rien ; un achat remboursé ou contesté
 * (retiré) ne revient pas si son événement est rejoué ; un NOUVEL achat (autre session) le rend.
 * Le retrait garde la ligne (revoked_at, revoked_why) : la console voit pourquoi.
 */

export type EntitlementKind = "methode";
export type EntitlementSource = "purchase" | "grant";

type Row = { user_id: string; stripe_ref: string | null; revoked_at: string | null };
type Db = Pick<AuthTx, "get" | "run">;

/** Le compte a-t-il ce droit, non retiré ? */
export async function hasEntitlement(userId: string, kind: EntitlementKind): Promise<boolean> {
  const row = await authGet<{ revoked_at: string | null }>(`SELECT revoked_at FROM entitlements WHERE user_id = ? AND kind = ?`, userId, kind);
  return !!row && !row.revoked_at;
}

/**
 * Accorde le droit. true si le compte vient de le recevoir (ou de le retrouver), false s'il l'avait
 * déjà, ou si c'est le même achat, retiré depuis. Dans la transaction `tx` quand elle est donnée.
 */
export async function grantEntitlement(
  g: { userId: string; kind: EntitlementKind; source: EntitlementSource; stripeRef?: string | null; paymentIntent?: string | null },
  tx?: AuthTx,
): Promise<boolean> {
  if (!tx) return authTx((t) => grantEntitlement(g, t));
  const db: Db = tx;
  // Verrou du compte (Postgres) : deux événements simultanés lisent l'un après l'autre. SQLite : BEGIN IMMEDIATE.
  if (dbDriverName() === "postgres") await db.run(`SELECT pg_advisory_xact_lock(hashtext(?))`, `entitlement:${g.userId}:${g.kind}`);
  const ref = g.stripeRef ?? null;
  const row = await db.get<Row>(`SELECT user_id, stripe_ref, revoked_at FROM entitlements WHERE user_id = ? AND kind = ?`, g.userId, g.kind);
  if (row && !row.revoked_at) return false;
  if (row && ref && row.stripe_ref === ref) return false;
  if (row) {
    await db.run(
      `UPDATE entitlements SET source = ?, stripe_ref = ?, payment_intent = ?, granted_at = ?, revoked_at = NULL, revoked_why = NULL WHERE user_id = ? AND kind = ?`,
      g.source, ref, g.paymentIntent ?? null, nowStr(), g.userId, g.kind,
    );
    return true;
  }
  // ON CONFLICT plutôt qu'une erreur rattrapée : sous Postgres, une erreur avorte la transaction.
  await db.run(
    `INSERT INTO entitlements (user_id, kind, source, stripe_ref, payment_intent, granted_at) VALUES (?,?,?,?,?,?) ON CONFLICT (user_id, kind) DO NOTHING`,
    g.userId, g.kind, g.source, ref, g.paymentIntent ?? null, nowStr(),
  );
  return true;
}

/**
 * Retire le droit : celui qu'a donné le paiement `paymentIntent` (remboursement, litige), ou celui du
 * compte. true si un droit actif vient d'être retiré.
 */
export async function revokeEntitlement(
  r: ({ paymentIntent: string } | { userId: string; kind: EntitlementKind }) & { why: string },
): Promise<boolean> {
  return authTx(async (tx) => {
    const row = "paymentIntent" in r
      ? await tx.get<Row & { kind: string }>(`SELECT user_id, kind, stripe_ref, revoked_at FROM entitlements WHERE payment_intent = ?`, r.paymentIntent)
      : await tx.get<Row & { kind: string }>(`SELECT user_id, kind, stripe_ref, revoked_at FROM entitlements WHERE user_id = ? AND kind = ?`, r.userId, r.kind);
    if (!row || row.revoked_at) return false;
    await tx.run(`UPDATE entitlements SET revoked_at = ?, revoked_why = ? WHERE user_id = ? AND kind = ?`, nowStr(), r.why.slice(0, 200), row.user_id, row.kind);
    log("info", "billing.entitlement_revoked", { kind: row.kind, why: r.why.slice(0, 80) });
    return true;
  });
}

/** Le droit né du paiement `paymentIntent`, s'il existe (actif ou retiré). */
export async function entitlementOfPayment(paymentIntent: string): Promise<{ userId: string; revoked: boolean } | null> {
  const row = await authGet<Row>(`SELECT user_id, stripe_ref, revoked_at FROM entitlements WHERE payment_intent = ?`, paymentIntent);
  return row ? { userId: row.user_id, revoked: !!row.revoked_at } : null;
}

/** Refus d'un checkout qui achèterait un droit déjà possédé (code d'erreur API), sinon null. */
export async function methodePurchaseRefusal(userId: string, plan: PlanKey): Promise<"methode_already_owned" | null> {
  if (plan !== "methode_lifetime") return null;
  return (await hasEntitlement(userId, "methode")) ? "methode_already_owned" : null;
}
