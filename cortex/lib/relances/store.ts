import { createHash, randomUUID } from "node:crypto";
import { authAll, authGet, authRun, authTx, type AuthTx } from "@/db/auth-store";
import { ROBOT_CLICK_MS } from "./engine";
import { DEFAULT_SETTINGS, RULE_ORDER } from "./rules";
import type { Decision, Mode, Pause, Reason, RuleId, SentMail, Settings, Status } from "./types";

/**
 * RELANCES, la base : réglages, préférences de l'étudiant, envois (claim d'envoi unique), journal
 * des décisions, accords et retraits de l'admin. Aucune règle ici : elles sont dans engine.ts.
 * Tables : relance_settings, relance_prefs, relance_sends, relance_decisions, relance_overrides
 * (db/auth-store). Dates en ISO 8601 UTC, rendues en millisecondes.
 */

const iso = (ms: number) => new Date(ms).toISOString();
const ms = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const t = Date.parse(String(v));
  return Number.isFinite(t) ? t : null;
};
const isMode = (v: unknown): v is Mode => v === "auto" || v === "ask" || v === "off";

// ---------------- réglages ----------------

type SettingsRow = {
  enabled: number | string; first_started_at: string | null; modes_json: string; weekly_max: number | string; daily_max: number | string;
  hour_from: number | string; hour_to: number | string; sunday: number | string; sleep_after: number | string; sleep_days: number | string;
  keep_days: number | string; holdout: number | string; holdout_share: number | string; delays_json: string;
};

function fromRow(r: SettingsRow | undefined): Settings {
  if (!r) return structuredClone(DEFAULT_SETTINGS);
  const stored = safeJson<Record<string, unknown>>(r.modes_json, {});
  const modes = { ...DEFAULT_SETTINGS.modes };
  for (const id of RULE_ORDER) if (isMode(stored[id])) modes[id] = stored[id];
  const delays: Settings["delays"] = {};
  for (const [k, v] of Object.entries(safeJson<Record<string, unknown>>(r.delays_json, {}))) {
    if ((RULE_ORDER as string[]).includes(k) && typeof v === "number" && v >= 0) delays[k as RuleId] = v;
  }
  return {
    enabled: Number(r.enabled) === 1,
    modes,
    weeklyMax: Number(r.weekly_max),
    dailyMax: Number(r.daily_max),
    hourFrom: Number(r.hour_from),
    hourTo: Number(r.hour_to),
    sunday: Number(r.sunday) === 1,
    sleepAfter: Number(r.sleep_after),
    sleepDays: Number(r.sleep_days),
    keepDays: Number(r.keep_days),
    holdout: Number(r.holdout) === 1,
    holdoutShare: Number(r.holdout_share),
    delays,
    firstStartedAt: ms(r.first_started_at),
  };
}

function safeJson<T>(raw: string | null | undefined, fallback: T): T {
  try {
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

/** Réglages en vigueur ; sans ligne en base, ceux du premier démarrage (tout « Avec mon accord », en pause). */
export async function readSettings(): Promise<Settings> {
  return fromRow(await authGet<SettingsRow>(`SELECT * FROM relance_settings WHERE id = 1`));
}

/** Bornes des réglages : une valeur absurde (0 mail par semaine, fenêtre vide) ne casse pas le moteur. */
function clampSettings(s: Settings): Settings {
  const int = (v: number, lo: number, hi: number, d: number) => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : d);
  const hourFrom = int(s.hourFrom, 0, 22, DEFAULT_SETTINGS.hourFrom);
  return {
    ...s,
    weeklyMax: int(s.weeklyMax, 1, 14, DEFAULT_SETTINGS.weeklyMax),
    dailyMax: int(s.dailyMax, 1, 3, DEFAULT_SETTINGS.dailyMax),
    hourFrom,
    hourTo: int(s.hourTo, hourFrom + 2, 24, DEFAULT_SETTINGS.hourTo),
    sleepAfter: int(s.sleepAfter, 0, 10, DEFAULT_SETTINGS.sleepAfter),
    sleepDays: int(s.sleepDays, 1, 365, DEFAULT_SETTINGS.sleepDays),
    keepDays: int(s.keepDays, 0, 14, DEFAULT_SETTINGS.keepDays),
    holdoutShare: Number.isFinite(s.holdoutShare) ? Math.min(0.5, Math.max(0, s.holdoutShare)) : DEFAULT_SETTINGS.holdoutShare,
  };
}

/**
 * Change les réglages (geste de l'admin, tracé dans admin_audit). La première fois que l'interrupteur
 * s'allume, `firstStartedAt` est daté et ne bouge plus : aucun fait antérieur ne déclenchera rien.
 */
export async function saveSettings(patch: Partial<Omit<Settings, "firstStartedAt">>, actorId: string, now = Date.now()): Promise<Settings> {
  return authTx(async (tx) => {
    const prev = fromRow(await tx.get<SettingsRow>(`SELECT * FROM relance_settings WHERE id = 1`));
    const next = clampSettings({
      ...prev,
      ...patch,
      modes: { ...prev.modes, ...(patch.modes ?? {}) },
      delays: patch.delays ? { ...patch.delays } : prev.delays,
      firstStartedAt: prev.firstStartedAt ?? (patch.enabled === true ? now : null),
    });
    const cols = [
      next.enabled ? 1 : 0, next.firstStartedAt === null ? null : iso(next.firstStartedAt), JSON.stringify(next.modes), next.weeklyMax, next.dailyMax,
      next.hourFrom, next.hourTo, next.sunday ? 1 : 0, next.sleepAfter, next.sleepDays, next.keepDays, next.holdout ? 1 : 0, next.holdoutShare,
      JSON.stringify(next.delays), iso(now), actorId,
    ];
    await tx.run(
      `INSERT INTO relance_settings (id, enabled, first_started_at, modes_json, weekly_max, daily_max, hour_from, hour_to, sunday, sleep_after, sleep_days, keep_days, holdout, holdout_share, delays_json, updated_at, updated_by)
       VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET enabled = excluded.enabled, first_started_at = excluded.first_started_at, modes_json = excluded.modes_json,
         weekly_max = excluded.weekly_max, daily_max = excluded.daily_max, hour_from = excluded.hour_from, hour_to = excluded.hour_to,
         sunday = excluded.sunday, sleep_after = excluded.sleep_after, sleep_days = excluded.sleep_days, keep_days = excluded.keep_days,
         holdout = excluded.holdout, holdout_share = excluded.holdout_share, delays_json = excluded.delays_json,
         updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
      ...cols,
    );
    // Pause générale (après la première mise en marche) : ouverte quand l'interrupteur se coupe, fermée
    // quand il se rallume. Le moteur ne laisse rien partir à la reprise de ce qui est devenu dû entre-temps.
    if (prev.enabled && !next.enabled) {
      await tx.run(`INSERT INTO relance_pauses (started_at, ended_at) VALUES (?, NULL) ON CONFLICT (started_at) DO NOTHING`, iso(now));
    } else if (!prev.enabled && next.enabled) {
      await tx.run(`UPDATE relance_pauses SET ended_at = ? WHERE ended_at IS NULL`, iso(now));
    }
    await tx.run(
      `INSERT INTO admin_audit (actor_id, action, target_user_id, detail_json, created_at) VALUES (?, 'relances_settings', NULL, ?, ?)`,
      actorId, JSON.stringify({ patch }), iso(now),
    );
    return next;
  });
}

/** Les pauses générales, de la plus ancienne à la plus récente (`to` null = en cours). */
export async function readPauses(): Promise<Pause[]> {
  const rows = await authAll<{ started_at: string; ended_at: string | null }>(`SELECT started_at, ended_at FROM relance_pauses ORDER BY started_at`);
  return rows.map((r) => ({ from: ms(r.started_at) ?? 0, to: ms(r.ended_at) }));
}

// ---------------- accords et retraits de l'admin ----------------

/** Valide (« approve »), retire (« skip ») ou remet (null) un mail du planning ; tracé dans admin_audit. */
export async function setOverride(key: string, userId: string, action: "approve" | "skip" | null, actorId: string, now = Date.now()): Promise<void> {
  await authTx(async (tx) => {
    if (action === null) await tx.run(`DELETE FROM relance_overrides WHERE key = ?`, key);
    else {
      await tx.run(
        `INSERT INTO relance_overrides (key, user_id, action, actor_id, created_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (key) DO UPDATE SET action = excluded.action, actor_id = excluded.actor_id, created_at = excluded.created_at`,
        key, userId, action, actorId, iso(now),
      );
    }
    await tx.run(
      `INSERT INTO admin_audit (actor_id, action, target_user_id, detail_json, created_at) VALUES (?, 'relances_override', ?, ?, ?)`,
      actorId, userId, JSON.stringify({ key, action }), iso(now),
    );
  });
}

export async function readOverrides(): Promise<{ approved: Set<string>; skipped: Set<string> }> {
  const rows = await authAll<{ key: string; action: string }>(`SELECT key, action FROM relance_overrides`);
  return {
    approved: new Set(rows.filter((r) => r.action === "approve").map((r) => r.key)),
    skipped: new Set(rows.filter((r) => r.action === "skip").map((r) => r.key)),
  };
}

// ---------------- envois : claim unique ----------------

/** Au-delà, une réclamation jamais conclue est celle d'un processus mort : un autre peut la reprendre. */
export const STALE_SEND_CLAIM_MS = 15 * 60_000;
/** Au-delà, une réclamation sans issue n'est plus reprise : la clé d'idempotence de Resend ne vaut que 24 h. */
export const UNCERTAIN_RESEND_MAX_MS = 20 * 3_600_000;

/** Clé d'idempotence du transport (Resend) : la même pour toute reprise d'un même envoi. */
export function idempotencyKey(key: string): string {
  return `relance-${createHash("sha256").update(key).digest("hex").slice(0, 40)}`;
}

export type SendClaim = { state: "won"; token: string; idempotencyKey: string } | { state: "taken" };

/**
 * Réclame l'envoi d'une clé (étudiant + règle + fait déclencheur) : « won » pour UN seul processus,
 * même à plusieurs en même temps (clé UNIQUE). Écriture puis relecture d'un jeton propre à l'essai.
 * Une réclamation restée sans suite plus d'un quart d'heure est reprise, avec la même clé
 * d'idempotence : le transport dédoublonne si le processus mort avait en fait envoyé.
 */
export async function claimSend(d: { key: string; userId: string; rule: RuleId }, now = Date.now()): Promise<SendClaim> {
  const token = randomUUID();
  const idem = idempotencyKey(d.key);
  await authRun(
    `INSERT INTO relance_sends (key, user_id, rule, idempotency_key, status, claim_token, claimed_at, first_claimed_at) VALUES (?, ?, ?, ?, 'claimed', ?, ?, ?) ON CONFLICT (key) DO NOTHING`,
    d.key, d.userId, d.rule, idem, token, iso(now), iso(now),
  );
  const held = await authGet<{ status: string; claim_token: string | null; claimed_at: string; first_claimed_at: string | null }>(
    `SELECT status, claim_token, claimed_at, first_claimed_at FROM relance_sends WHERE key = ?`, d.key,
  );
  if (!held) return { state: "taken" };
  if (held.claim_token === token) return { state: "won", token, idempotencyKey: idem };
  if (held.status !== "claimed" || !(now - (ms(held.claimed_at) ?? now) > STALE_SEND_CLAIM_MS)) return { state: "taken" };
  // Issue inconnue depuis trop longtemps : Resend ne dédoublonnerait plus, un renvoi pourrait doubler le mail.
  if (now - (ms(held.first_claimed_at) ?? ms(held.claimed_at) ?? now) > UNCERTAIN_RESEND_MAX_MS) return { state: "taken" };
  const takeover = randomUUID();
  await authRun(
    `UPDATE relance_sends SET claim_token = ?, claimed_at = ? WHERE key = ? AND status = 'claimed' AND claim_token = ?`,
    takeover, iso(now), d.key, held.claim_token,
  );
  const after = await authGet<{ claim_token: string | null }>(`SELECT claim_token FROM relance_sends WHERE key = ?`, d.key);
  return after?.claim_token === takeover ? { state: "won", token: takeover, idempotencyKey: idem } : { state: "taken" };
}

/** Conclut l'envoi (parti). Seul le détenteur du jeton écrit. */
export async function markSent(key: string, token: string, info: { sentAt?: number; providerId?: string; detail?: Record<string, unknown> } = {}): Promise<void> {
  await authRun(
    `UPDATE relance_sends SET status = 'sent', sent_at = ?, provider_id = ?, detail_json = ? WHERE key = ? AND claim_token = ? AND status = 'claimed'`,
    iso(info.sentAt ?? Date.now()), info.providerId ?? null, info.detail ? JSON.stringify(info.detail) : null, key, token,
  );
}

/** Refus net du transport (rien n'est parti) : la clé est rendue, un prochain passage pourra réessayer. */
export async function releaseSend(key: string, token: string): Promise<void> {
  await authRun(`DELETE FROM relance_sends WHERE key = ? AND claim_token = ? AND status = 'claimed'`, key, token);
}

/**
 * Retour du transport sur un mail parti. Livraison et rebond : la première date. Clic : le premier
 * clic HUMAIN (un clic de scanner, quelques secondes après la livraison, est remplacé par le
 * suivant). Rebond ou plainte : l'adresse est marquée rejetée dans les préférences de l'étudiant.
 */
export async function recordSendEvent(key: string, kind: "delivered" | "clicked" | "bounced" | "complained", at: number): Promise<void> {
  const row = await authGet<{ user_id: string; sent_at: string | null; delivered_at: string | null; clicked_at: string | null }>(
    `SELECT user_id, sent_at, delivered_at, clicked_at FROM relance_sends WHERE key = ?`, key,
  );
  if (!row) return;
  // Un retour de Resend sur une réclamation restée sans issue (réponse perdue) : le mail est parti.
  // Il passe à « parti » (limites, journal) et n'est plus jamais repris.
  if (kind !== "clicked") {
    await authRun(
      `UPDATE relance_sends SET status = 'sent', sent_at = coalesce(sent_at, ?), claim_token = NULL WHERE key = ? AND status = 'claimed'`,
      iso(at), key,
    );
  }
  if (kind === "delivered") await authRun(`UPDATE relance_sends SET delivered_at = coalesce(delivered_at, ?) WHERE key = ?`, iso(at), key);
  if (kind === "clicked") {
    // Condition dans l'UPDATE lui-même : deux retours simultanés ne se marchent pas dessus. On écrit
    // si aucun clic n'est gardé, ou si le clic gardé est celui d'un robot (et le nouveau plus tard).
    const prev = ms(row.clicked_at);
    const ref = ms(row.delivered_at) ?? ms(row.sent_at) ?? at;
    const robotBefore = iso(ref + ROBOT_CLICK_MS);
    if (prev === null) {
      await authRun(`UPDATE relance_sends SET clicked_at = ? WHERE key = ? AND clicked_at IS NULL`, iso(at), key);
    } else if (prev - ref < ROBOT_CLICK_MS && at > prev) {
      await authRun(`UPDATE relance_sends SET clicked_at = ? WHERE key = ? AND clicked_at = ? AND clicked_at < ?`, iso(at), key, row.clicked_at, robotBefore);
    }
  }
  if (kind === "bounced" || kind === "complained") {
    const col = kind === "bounced" ? "bounced_at" : "complained_at";
    await authRun(`UPDATE relance_sends SET ${col} = coalesce(${col}, ?) WHERE key = ?`, iso(at), key);
    // Une plainte vaut un rebond : plus rien ne part vers cette adresse (bounced_at), et elle est datée à part.
    const cols = kind === "bounced" ? ["bounced_at"] : ["bounced_at", "complained_at"];
    await authRun(
      `INSERT INTO relance_prefs (user_id, ${cols.join(", ")}, updated_at) VALUES (?, ${cols.map(() => "?").join(", ")}, ?)
       ON CONFLICT (user_id) DO UPDATE SET ${cols.map((c) => `${c} = coalesce(relance_prefs.${c}, excluded.${c})`).join(", ")}, updated_at = excluded.updated_at`,
      row.user_id, ...cols.map(() => iso(at)), iso(at),
    );
  }
}

export type SendRow = {
  key: string; userId: string; rule: RuleId; status: "claimed" | "sent"; idempotencyKey: string; providerId: string | null;
  sentAt: number | null; deliveredAt: number | null; clickedAt: number | null; bouncedAt: number | null; complainedAt: number | null;
  detail: Record<string, unknown> | null;
};

/** Une ligne d'envoi, par sa clé, par l'identifiant Resend (`providerId`) ou par la clé d'idempotence (webhook). */
export async function readSend(key: string, by: "key" | "providerId" | "idempotencyKey" = "key"): Promise<SendRow | null> {
  const col = by === "key" ? "key" : by === "providerId" ? "provider_id" : "idempotency_key";
  const r = await authGet<{
    key: string; user_id: string; rule: string; status: string; idempotency_key: string; provider_id: string | null; sent_at: string | null;
    delivered_at: string | null; clicked_at: string | null; bounced_at: string | null; complained_at: string | null; detail_json: string | null;
  }>(`SELECT key, user_id, rule, status, idempotency_key, provider_id, sent_at, delivered_at, clicked_at, bounced_at, complained_at, detail_json
      FROM relance_sends WHERE ${col} = ? ORDER BY id LIMIT 1`, key);
  if (!r) return null;
  return {
    key: r.key, userId: r.user_id, rule: r.rule as RuleId, status: r.status === "sent" ? "sent" : "claimed", idempotencyKey: r.idempotency_key,
    providerId: r.provider_id, sentAt: ms(r.sent_at), deliveredAt: ms(r.delivered_at), clickedAt: ms(r.clicked_at), bouncedAt: ms(r.bounced_at),
    complainedAt: ms(r.complained_at), detail: r.detail_json ? safeJson<Record<string, unknown> | null>(r.detail_json, null) : null,
  };
}

/** Garde le chemin d'un clic HUMAIN (la réponse « pourquoi » du mail de résiliation, par exemple). */
export async function noteClickPath(key: string, path: string): Promise<void> {
  const row = await authGet<{ detail_json: string | null }>(`SELECT detail_json FROM relance_sends WHERE key = ?`, key);
  if (!row) return;
  const detail = { ...safeJson<Record<string, unknown>>(row.detail_json ?? "", {}), clickPath: path };
  await authRun(`UPDATE relance_sends SET detail_json = ? WHERE key = ?`, JSON.stringify(detail), key);
}

/** Mails partis, par étudiant : l'historique que le moteur reçoit en mode réel. */
export async function readHistory(userIds?: string[]): Promise<Map<string, SentMail[]>> {
  const rows = await authAll<{ key: string; user_id: string; rule: string; sent_at: string; delivered_at: string | null; clicked_at: string | null }>(
    `SELECT key, user_id, rule, sent_at, delivered_at, clicked_at FROM relance_sends WHERE status = 'sent' ORDER BY sent_at`,
  );
  const only = userIds ? new Set(userIds) : null;
  const out = new Map<string, SentMail[]>();
  for (const r of rows) {
    if (only && !only.has(r.user_id)) continue;
    const sentAt = ms(r.sent_at);
    if (sentAt === null || !(RULE_ORDER as string[]).includes(r.rule)) continue;
    const list = out.get(r.user_id) ?? [];
    list.push({ key: r.key, rule: r.rule as RuleId, sentAt, deliveredAt: ms(r.delivered_at), clickedAt: ms(r.clicked_at) });
    out.set(r.user_id, list);
  }
  return out;
}

// ---------------- journal des décisions ----------------

export type JournalRow = {
  key: string;
  userId: string;
  rule: RuleId;
  status: Status;
  reason: Reason | null;
  count?: number;
  at: number;
  decidedAt: number;
  detail: Pick<Decision, "factAt" | "dueAt" | "daysBefore" | "exams" | "log" | "outcome">;
};

/**
 * Inscrit une décision au journal : UNE ligne par clé, y compris les mails retenus, avec la raison.
 * Une décision plus récente remplace la précédente (un mail retenu puis parti), sauf qu'un envoi
 * (« envoye ») ne se réécrit jamais, et qu'une décision inchangée (même statut, même raison) garde
 * sa date : la tâche d'envoi la revoit toutes les 30 min sans la faire remonter dans le journal.
 */
export async function recordDecision(d: Decision, now = Date.now()): Promise<void> {
  const detail = { factAt: d.factAt, dueAt: d.dueAt, daysBefore: d.daysBefore, exams: d.exams, log: d.log, outcome: d.outcome, count: d.count };
  await authRun(
    `INSERT INTO relance_decisions (key, user_id, rule, status, reason, planned_at, decided_at, detail_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (key) DO UPDATE SET status = excluded.status, reason = excluded.reason, planned_at = excluded.planned_at,
       decided_at = excluded.decided_at, detail_json = excluded.detail_json
     WHERE relance_decisions.status <> 'envoye'
       AND (relance_decisions.status <> excluded.status OR coalesce(relance_decisions.reason, '') <> coalesce(excluded.reason, ''))`,
    d.key, d.studentId, d.rule, d.status, d.reason, iso(d.at), iso(now), JSON.stringify(detail),
  );
}

/** Journal, le plus récent d'abord. */
export async function readJournal(opts: { userId?: string; since?: number; limit?: number } = {}): Promise<JournalRow[]> {
  const where: string[] = [];
  const params: Array<string | number> = [];
  if (opts.userId) { where.push(`user_id = ?`); params.push(opts.userId); }
  if (opts.since !== undefined) { where.push(`decided_at >= ?`); params.push(iso(opts.since)); }
  const rows = await authAll<{ key: string; user_id: string; rule: string; status: string; reason: string | null; planned_at: string; decided_at: string; detail_json: string }>(
    `SELECT key, user_id, rule, status, reason, planned_at, decided_at, detail_json FROM relance_decisions
     ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY decided_at DESC, id DESC LIMIT ?`,
    ...params, Math.max(1, Math.min(5000, opts.limit ?? 500)),
  );
  return rows.map((r) => {
    const detail = safeJson<JournalRow["detail"] & { count?: number }>(r.detail_json, { factAt: 0, dueAt: 0, log: [] });
    const { count, ...rest } = detail;
    return {
      key: r.key, userId: r.user_id, rule: r.rule as RuleId, status: r.status as Status, reason: (r.reason as Reason | null) ?? null,
      ...(count !== undefined && count !== null ? { count } : {}),
      at: ms(r.planned_at) ?? 0, decidedAt: ms(r.decided_at) ?? 0, detail: rest,
    };
  });
}

// ---------------- préférences de l'étudiant ----------------

export type Prefs = {
  remindersOffAt: number | null;
  tipsOffAt: number | null;
  offersOptIn: boolean;
  offersOffAt: number | null;
  timezone: string | null;
  pausedAt: number | null;
  bouncedAt: number | null;
  complainedAt: number | null;
};

/** Ce que l'étudiant (lot D) ou l'admin (suspendre) change. Un refus se date ; le lever efface la date. */
export type PrefsPatch = {
  remindersOff?: boolean;
  tipsOff?: boolean;
  offersOptIn?: boolean;
  /** Refus des offres (lien de désinscription d'une offre, Compte) : l'emporte sur la case et sur le statut de client. */
  offersOff?: boolean;
  timezone?: string | null;
  paused?: boolean;
};

type PrefsRow = {
  user_id: string; reminders_off_at: string | null; tips_off_at: string | null; offers_optin: number | string; offers_off_at: string | null;
  timezone: string | null; paused_at: string | null; bounced_at: string | null; complained_at: string | null;
};
const PREFS_SELECT = `SELECT user_id, reminders_off_at, tips_off_at, offers_optin, offers_off_at, timezone, paused_at, bounced_at, complained_at FROM relance_prefs`;

function prefsFromRow(r: PrefsRow): Prefs {
  return {
    remindersOffAt: ms(r.reminders_off_at), tipsOffAt: ms(r.tips_off_at), offersOptIn: Number(r.offers_optin) === 1, offersOffAt: ms(r.offers_off_at), timezone: r.timezone,
    pausedAt: ms(r.paused_at), bouncedAt: ms(r.bounced_at), complainedAt: ms(r.complained_at),
  };
}

/** Toutes les préférences (planning, console). Pour un seul compte, `readPrefsOf`. */
export async function readPrefs(): Promise<Map<string, Prefs>> {
  const rows = await authAll<PrefsRow>(PREFS_SELECT);
  return new Map(rows.map((r) => [r.user_id, prefsFromRow(r)]));
}

/** Les préférences d'un seul compte (Compte, accueil) : une ligne lue, `null` sans ligne. */
export async function readPrefsOf(userId: string): Promise<Prefs | null> {
  const r = await authGet<PrefsRow>(`${PREFS_SELECT} WHERE user_id = ?`, userId);
  return r ? prefsFromRow(r) : null;
}

export async function savePrefs(userId: string, patch: PrefsPatch, now = Date.now()): Promise<void> {
  await authTx((tx) => writePrefs(tx, userId, patch, now));
}

/**
 * Suspend (ou rétablit) les relances d'un étudiant : geste de l'admin, écrit avec sa trace
 * admin_audit dans la même transaction.
 */
export async function pauseStudent(userId: string, paused: boolean, actorId: string, now = Date.now()): Promise<void> {
  await authTx(async (tx) => {
    await writePrefs(tx, userId, { paused }, now);
    await tx.run(
      `INSERT INTO admin_audit (actor_id, action, target_user_id, detail_json, created_at) VALUES (?, 'relances_pause', ?, ?, ?)`,
      actorId, userId, JSON.stringify({ paused }), iso(now),
    );
  });
}

async function writePrefs(tx: AuthTx, userId: string, patch: PrefsPatch, now: number): Promise<void> {
  patch = { ...patch };
  await tx.run(`INSERT INTO relance_prefs (user_id, updated_at) VALUES (?, ?) ON CONFLICT (user_id) DO NOTHING`, userId, iso(now));
  const set: string[] = [];
  const params: Array<string | number | null> = [];
  // Un refus déjà daté garde sa date : le reposer ne la rajeunit pas.
  const flag = (col: string, on: boolean | undefined) => {
    if (on === undefined) return;
    set.push(on ? `${col} = coalesce(${col}, ?)` : `${col} = NULL`);
    if (on) params.push(iso(now));
  };
  flag("reminders_off_at", patch.remindersOff);
  flag("tips_off_at", patch.tipsOff);
  flag("paused_at", patch.paused);
  flag("offers_off_at", patch.offersOff);
  if (patch.offersOff === true && patch.offersOptIn === undefined) patch = { ...patch, offersOptIn: false };
  if (patch.offersOptIn !== undefined) {
    set.push(`offers_optin = ?`, `offers_optin_at = ?`);
    params.push(patch.offersOptIn ? 1 : 0, patch.offersOptIn ? iso(now) : null);
  }
  if (patch.timezone !== undefined) { set.push(`timezone = ?`); params.push(patch.timezone); }
  set.push(`updated_at = ?`);
  params.push(iso(now));
  await tx.run(`UPDATE relance_prefs SET ${set.join(", ")} WHERE user_id = ?`, ...params, userId);
}

/** Ce que les messageries ont fait des relances parties depuis `since` : reçues, rejetées, signalées. */
export async function readDelivery(since: number): Promise<{ sent: number; bounced: number; complained: number }> {
  const [r] = await authAll<{ sent: number | string; bounced: number | string; complained: number | string }>(
    `SELECT count(*) AS sent, count(bounced_at) AS bounced, count(complained_at) AS complained FROM relance_sends WHERE status = 'sent' AND sent_at >= ?`, iso(since),
  );
  return { sent: Number(r?.sent ?? 0), bounced: Number(r?.bounced ?? 0), complained: Number(r?.complained ?? 0) };
}

// ---------------- suppression de compte ----------------

/** Efface toutes les lignes de relances d'un compte (appelé par lib/account-deletion). */
export async function deleteRelancesOf(userId: string): Promise<void> {
  for (const table of ["relance_prefs", "relance_sends", "relance_decisions", "relance_overrides", "relance_checkout_expired", "relance_cancels"]) {
    await authRun(`DELETE FROM ${table} WHERE user_id = ?`, userId);
  }
}
