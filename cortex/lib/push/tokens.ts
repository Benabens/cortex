import { authAll, authGet, authRun, authTx } from "@/db/auth-store";
import { nowStr } from "@/db/q";
import { lockAccountInTx } from "@/lib/billing/credits";
import { UserFacingError } from "@/lib/i18n/user-error";
import { digest, newId, newSecret } from "@/lib/oauth/secrets";
import { PUSH_TOKEN_NAME_MAX } from "@/lib/push/config";

/**
 * JETON PERSONNEL DE `cortex push` — la commande locale envoie un dossier de cours en HTTPS, sans
 * session ni assistant. Le jeton est créé depuis la page Compte et montré une seule fois ; la base
 * n'en garde que l'empreinte SHA-256. Portée unique, celle des routes /api/push/ : lister ses cours
 * (id, code, nom) et y envoyer des fichiers. Il ne lit aucun contenu et n'ouvre aucune autre route
 * (`/mcp` exige un jeton `cx_at_`, le reste de l'app une session). Révoqué : sa ligne est effacée,
 * il est refusé à l'appel suivant. Expiré : refusé, montré comme tel puis oublié après EXPIRED_KEPT_DAYS.
 */

const DAY_MS = 86400_000;
export const PUSH_TOKEN_TTL_DAYS = 365;
/** Jetons actifs par compte : un par ordinateur, avec de la marge. */
export const MAX_PUSH_TOKENS = 5;
const EXPIRED_KEPT_DAYS = 30;
const TOKEN_RE = /^cx_push_[A-Za-z0-9_-]{43}$/;

export type PushToken = { id: string; name: string; createdAt: string; lastUsedAt: string | null; expiresAt: string; expired: boolean };

function cleanName(raw: unknown): string {
  const name = typeof raw === "string" ? raw.normalize("NFC").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim() : "";
  if (!name || name.length > PUSH_TOKEN_NAME_MAX) throw new UserFacingError({ code: "push_token_name_invalid", params: { max: PUSH_TOKEN_NAME_MAX } }, 400);
  return name;
}

/** Crée un jeton ; `token` n'est rendu qu'ici, une seule fois. */
export async function createPushToken(userId: string, rawName: unknown): Promise<PushToken & { token: string }> {
  const name = cleanName(rawName);
  const token = newSecret("push");
  const id = newId("ptk");
  const createdAt = nowStr();
  const expiresAt = nowStr(PUSH_TOKEN_TTL_DAYS * DAY_MS);
  await authRun(`DELETE FROM push_tokens WHERE user_id = ? AND expires_at < ?`, userId, nowStr(-EXPIRED_KEPT_DAYS * DAY_MS));
  await authTx(async (tx) => {
    await lockAccountInTx(tx, userId);
    const active = await tx.get<{ n: number }>(`SELECT count(*) n FROM push_tokens WHERE user_id = ? AND expires_at > ?`, userId, createdAt);
    if (Number(active?.n ?? 0) >= MAX_PUSH_TOKENS) throw new UserFacingError({ code: "push_token_limit", params: { max: MAX_PUSH_TOKENS } }, 409);
    await tx.run(`INSERT INTO push_tokens (id, token_hash, user_id, name, created_at, expires_at) VALUES (?,?,?,?,?,?)`, id, digest(token), userId, name, createdAt, expiresAt);
  });
  return { token, id, name, createdAt, lastUsedAt: null, expiresAt, expired: false };
}

/** Jetons du compte, le plus récent d'abord ; jamais leur secret ni son empreinte. */
export async function listPushTokens(userId: string): Promise<PushToken[]> {
  const now = nowStr();
  const rows = await authAll<{ id: string; name: string; created_at: string; last_used_at: string | null; expires_at: string }>(
    `SELECT id, name, created_at, last_used_at, expires_at FROM push_tokens WHERE user_id = ? ORDER BY created_at DESC, id`, userId,
  );
  return rows.map((r) => ({ id: r.id, name: r.name, createdAt: r.created_at, lastUsedAt: r.last_used_at, expiresAt: r.expires_at, expired: r.expires_at <= now }));
}

/** false : jeton inconnu, ou d'un autre compte. */
export async function revokePushToken(userId: string, id: string): Promise<boolean> {
  return !!(await authTx((tx) => tx.get(`DELETE FROM push_tokens WHERE id = ? AND user_id = ? RETURNING id`, id, userId)));
}

/** Le compte d'un en-tête `Authorization: Bearer cx_push_…` valable, sinon null (sans dire pourquoi). */
export async function pushTokenUser(authorization: string | null): Promise<string | null> {
  const token = /^Bearer\s+(\S+)$/i.exec(authorization?.trim() ?? "")?.[1] ?? "";
  if (!TOKEN_RE.test(token)) return null;
  const now = nowStr();
  const row = await authGet<{ id: string; user_id: string; last_used_at: string | null }>(
    `SELECT id, user_id, last_used_at FROM push_tokens WHERE token_hash = ? AND expires_at > ?`, digest(token), now,
  );
  if (!row) return null;
  // Une écriture par minute au plus : un envoi fait des centaines d'appels.
  if (!row.last_used_at || row.last_used_at < nowStr(-60_000)) await authRun(`UPDATE push_tokens SET last_used_at = ? WHERE id = ?`, now, row.id);
  return row.user_id;
}
