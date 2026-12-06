// i18n-allow-file: console interne du seul propriétaire (404 pour tout autre compte), en français
/**
 * CONSOLE ADMIN — réglages des alertes gardés dans app_meta (`admin_alert_settings`, un JSON
 * borné, aucune migration). Lu à chaque passage du bilan et à chaque page : une ligne, pas de
 * cache, un réglage vaut dès qu'il est enregistré. Écrit avec sa trace dans `admin_audit`, dans la
 * même transaction.
 */
import { authAll, authGet, authTx } from "@/db/auth-store";
import { nowStr } from "@/db/q";
import { log } from "@/lib/metrics";
import { parseStored, resolveSettings, RULES, SETTINGS_KEY, type AlertSettings, type RuleKey, type StoredSettings } from "./alert-settings";

type Env = Partial<Record<string, string>>;

export async function readStoredSettings(): Promise<StoredSettings> {
  const row = await authGet<{ value: string }>(`SELECT value FROM app_meta WHERE key = ?`, SETTINGS_KEY);
  return parseStored(row?.value);
}

/** Réglages en vigueur. Ne lève jamais : base illisible → les variables seules, et c'est journalisé. */
export async function readAlertSettings(env: Env = process.env): Promise<AlertSettings> {
  try {
    return resolveSettings(await readStoredSettings(), env);
  } catch (e) {
    log("error", "admin.alert_settings_unreadable", { message: e instanceof Error ? e.message.slice(0, 200) : String(e) });
    return resolveSettings({}, env);
  }
}

/** Remplace les réglages (déjà validés par validateInput) ; `{}` rend tout aux variables. */
export async function saveAlertSettings(actorId: string, stored: StoredSettings): Promise<void> {
  const now = nowStr();
  const value = JSON.stringify(stored);
  await authTx(async (tx) => {
    const prev = await tx.get<{ value: string }>(`SELECT value FROM app_meta WHERE key = ?`, SETTINGS_KEY);
    await tx.run(`INSERT INTO app_meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value`, SETTINGS_KEY, value);
    await tx.run(
      `INSERT INTO admin_audit (actor_id, action, target_user_id, detail_json, created_at) VALUES (?,?,?,?,?)`,
      actorId, "alert_settings", null, JSON.stringify({ before: parseStored(prev?.value), after: stored }), now,
    );
  });
}

/** Trace d'un mail de test envoyé depuis la console (qui, quand, ce qui est revenu). */
export async function auditAlertTest(actorId: string, detail: { status: string; reason?: string }): Promise<void> {
  await authTx(async (tx) => {
    await tx.run(
      `INSERT INTO admin_audit (actor_id, action, target_user_id, detail_json, created_at) VALUES (?,?,?,?,?)`,
      actorId, "alert_test", null, JSON.stringify({ status: detail.status, reason: detail.reason?.slice(0, 200) ?? null }), nowStr(),
    );
  });
}

export type AlertAuditRow = { id: number; created_at: string; action: "alert_settings" | "alert_test"; detail_json: string | null };

/** Derniers gestes sur les alertes, du plus récent au plus ancien. */
export async function readAlertAudit(limit: number): Promise<AlertAuditRow[]> {
  return authAll<AlertAuditRow>(
    `SELECT id, created_at, action, detail_json FROM admin_audit WHERE action IN ('alert_settings', 'alert_test') AND target_user_id IS NULL ORDER BY id DESC LIMIT ?`,
    Math.max(1, Math.min(50, Math.floor(limit))),
  );
}

// ── journal des envois (les clés de lib/claim-once du bilan et du mail immédiat) ─────────────

export type DigestLog = { day: string; outcome: "sent" | "quiet" | "refused" | "pending"; at: number | null; status: number | null };
export type InstantLog = { at: number; rules: RuleKey[] };

/** Ligne `ops_digest:AAAA-MM-JJ` : « sent <date> », « sent quiet », « sent refused 422 », sinon un jeton en cours. */
export function parseDigestRow(key: string, value: string): DigestLog {
  const day = key.slice("ops_digest:".length);
  const refused = /^sent refused (\d{3})/.exec(value);
  if (refused) return { day, outcome: "refused", at: null, status: Number(refused[1]) };
  if (value === "sent quiet") return { day, outcome: "quiet", at: null, status: null };
  if (value.startsWith("sent")) {
    const at = Date.parse(value.slice(5));
    return { day, outcome: "sent", at: Number.isFinite(at) ? at : null, status: null };
  }
  return { day, outcome: "pending", at: null, status: null };
}

/** Dernier mail immédiat parti : les règles d'un même envoi portent la même date. */
export function lastInstant(rows: Array<{ key: string; value: string }>): InstantLog | null {
  const byAt = new Map<number, RuleKey[]>();
  for (const r of rows) {
    const m = /^ops_instant:([a-z_]+):\d+$/.exec(r.key);
    const at = /^sent (\d{4}-\d{2}-\d{2}T[^ ]+)$/.exec(r.value);
    if (!m || !at || !(RULES as readonly string[]).includes(m[1])) continue;
    const t = Date.parse(at[1]);
    if (Number.isFinite(t)) byAt.set(t, [...(byAt.get(t) ?? []), m[1] as RuleKey]);
  }
  if (!byAt.size) return null;
  const at = Math.max(...byAt.keys());
  return { at, rules: RULES.filter((r) => byAt.get(at)!.includes(r)) };
}

export async function readMailLog(): Promise<{ digest: DigestLog | null; instant: InstantLog | null }> {
  const digest = await authGet<{ key: string; value: string }>(`SELECT key, value FROM app_meta WHERE key LIKE 'ops_digest:%' ORDER BY key DESC LIMIT 1`);
  const instant = await authAll<{ key: string; value: string }>(`SELECT key, value FROM app_meta WHERE key LIKE 'ops_instant:%' LIMIT 500`);
  return { digest: digest ? parseDigestRow(digest.key, digest.value) : null, instant: lastInstant(instant) };
}
