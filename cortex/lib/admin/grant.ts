// i18n-allow-file: console interne du seul propriétaire (404 pour tout autre compte), en français
/**
 * CONSOLE ADMIN — offrir des crédits à un compte, le seul geste de la console qui touche un compte
 * (l'autre écriture : les réglages des alertes, lib/admin/alert-store).
 *
 *  - borné (1 à 50 crédits entiers par geste), motivé (motif obligatoire), jamais à soi-même ;
 *  - idempotent : le jeton tiré par le formulaire devient la ref UNIQUE du ledger, un double
 *    clic ou un renvoi n'offre qu'une fois ;
 *  - ligne marquée OFFERTE (`offered = 1`) : consommée après les crédits achetés et comptée
 *    par le budget des offerts (lib/billing/budget), jamais comme du revenu ;
 *  - ledger et journal d'audit écrits dans la même transaction : pas de crédit sans trace.
 *
 * Le client voit la raison du ledger dans son historique : libellé neutre là, motif dans
 * `admin_audit`, qui ne ressort que dans l'export de ses données (lib/account-export, sans
 * l'identité de qui l'a écrit). Supprimer le compte efface ses lignes d'audit
 * (lib/account-deletion).
 */
import { authAll, authGet, authTx } from "@/db/auth-store";
import { nowStr } from "@/db/q";
import { ensureLedgerUnit, ledgerBalanceCenti, toCenti } from "@/lib/billing/credits";
import { refusal, type Refusal } from "@/lib/i18n/user-error";

export const GRANT_MAX_CREDITS = 50;
/** Code de la ligne du ledger, traduit dans l'historique du client (account.billing.reasons). */
export const GRANT_LEDGER_REASON = "admin_grant";
const NONCE = /^[A-Za-z0-9_-]{8,64}$/;

export type GrantInput = { userId: string; credits: number; reason: string; nonce: string };
export type GrantResult = { ok: true; duplicate: boolean; ledgerCenti: number } | ({ ok: false } & Refusal<400 | 404 | 409>);

const refOf = (nonce: string) => `admin_grant:${nonce}`;
const refuse = (status: 400 | 404 | 409, code: Parameters<typeof refusal>[1], params?: Parameters<typeof refusal>[2]): GrantResult =>
  ({ ok: false, ...refusal(status, code, params) });

export async function grantCredits(actorId: string, input: GrantInput): Promise<GrantResult> {
  const reason = String(input.reason ?? "").trim();
  if (!Number.isInteger(input.credits) || input.credits < 1 || input.credits > GRANT_MAX_CREDITS) {
    return refuse(400, "admin_grant_credits", { max: GRANT_MAX_CREDITS });
  }
  if (reason.length < 3 || reason.length > 300) return refuse(400, "admin_grant_reason");
  if (!NONCE.test(String(input.nonce ?? ""))) return refuse(400, "admin_grant_nonce");
  if (input.userId === actorId) return refuse(400, "admin_grant_self");

  await ensureLedgerUnit();
  const target = await authGet<{ id: string }>(`SELECT id FROM users WHERE id = ?`, input.userId);
  if (!target) return refuse(404, "admin_account_not_found");

  const ref = refOf(input.nonce);
  const seen = () => authGet<{ user_id: string }>(`SELECT user_id FROM credit_transactions WHERE ref = ?`, ref);
  /** Le jeton a déjà servi : même compte = renvoi sans effet, autre compte = refus. */
  const replay = async (row: { user_id: string }): Promise<GrantResult> =>
    row.user_id !== input.userId ? refuse(409, "admin_grant_nonce_conflict") : { ok: true, duplicate: true, ledgerCenti: await ledgerBalanceCenti(input.userId) };
  const already = await seen();
  if (already) return replay(already);

  const actor = await authGet<{ email: string | null }>(`SELECT email FROM users WHERE id = ?`, actorId);
  const now = nowStr();
  try {
    await authTx(async (tx) => {
      await tx.run(
        `INSERT INTO credit_transactions (user_id, delta, reason, ref, unit, offered, created_at) VALUES (?,?,?,?,'centi',1,?)`,
        input.userId, toCenti(input.credits), GRANT_LEDGER_REASON, ref, now,
      );
      await tx.run(
        `INSERT INTO admin_audit (actor_id, action, target_user_id, detail_json, created_at) VALUES (?,?,?,?,?)`,
        actorId, "grant_credits", input.userId, JSON.stringify({ credits: input.credits, reason, ref, actorEmail: actor?.email ?? null }), now,
      );
    });
  } catch (e) {
    // Deux envois simultanés du même jeton : la ref UNIQUE en arrête un, la transaction est
    // annulée. Toute autre erreur (y compris une autre contrainte) remonte telle quelle.
    const row = await seen().catch(() => undefined);
    if (row) return replay(row);
    throw e;
  }
  return { ok: true, duplicate: false, ledgerCenti: await ledgerBalanceCenti(input.userId) };
}

export type AuditEntry = { id: number; at: string; actorId: string; action: string; detail: Record<string, unknown> };

function parse(json: string): Record<string, unknown> {
  try {
    const v = JSON.parse(json);
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}

/** Gestes de la console qui visent un compte, du plus récent au plus ancien. */
export async function listAudit(userId: string, limit = 50): Promise<AuditEntry[]> {
  const rows = await authAll<{ id: number | string; created_at: string; actor_id: string; action: string; detail_json: string }>(
    `SELECT id, created_at, actor_id, action, detail_json FROM admin_audit WHERE target_user_id = ? ORDER BY id DESC LIMIT ?`, userId, limit,
  );
  return rows.map((r) => ({ id: Number(r.id), at: r.created_at, actorId: r.actor_id, action: r.action, detail: parse(r.detail_json) }));
}
