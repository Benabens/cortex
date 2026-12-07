/** Réglages des alertes gardés dans app_meta (SQLite, le pilote par défaut), écrits avec leur trace d'audit. */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-alert-store-"));
process.env.CORTEX_DATA_DIR = tmp; // AVANT tout import de la base
process.env.DB_DRIVER = "sqlite";

after(() => {
  for (const k of ["DB_DRIVER", "CORTEX_DATA_DIR"]) delete process.env[k];
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("jamais réglé : les variables seules ; réglé : relu tel quel, avec une ligne d'audit par enregistrement", async () => {
  const { authAll } = await import("../db/auth-store");
  const { readAlertSettings, saveAlertSettings, readAlertAudit } = await import("../lib/admin/alert-store");
  const env = { OPS_ALERT_STUCK_MIN: "30" };
  const before = await readAlertSettings(env);
  assert.equal(before.thresholds.stuckMinutes, 30);
  assert.equal(before.mail.enabled, false);

  await saveAlertSettings("owner-1", { thresholds: { failRate: 0.2 }, muted: ["refunds"], mail: { enabled: true } });
  const s = await readAlertSettings(env);
  assert.equal(s.thresholds.failRate, 0.2);
  assert.equal(s.thresholds.stuckMinutes, 30);
  assert.deepEqual(s.muted, ["refunds"]);
  assert.equal(s.mail.enabled, true);
  assert.equal(s.mail.enabledBy, "console");

  await saveAlertSettings("owner-1", {});
  assert.equal((await readAlertSettings(env)).mail.enabled, false, "revenir aux défauts efface la console");

  const audit = await authAll<{ action: string; actor_id: string; target_user_id: string | null }>(`SELECT action, actor_id, target_user_id FROM admin_audit ORDER BY id`);
  assert.deepEqual(audit, [
    { action: "alert_settings", actor_id: "owner-1", target_user_id: null },
    { action: "alert_settings", actor_id: "owner-1", target_user_id: null },
  ]);
  const recent = await readAlertAudit(5);
  assert.equal(recent.length, 2);
  assert.equal(recent[0].action, "alert_settings");
});

test("valeur gardée abîmée : les variables, sans casser la page ni le bilan", async () => {
  const { authRun } = await import("../db/auth-store");
  const { readAlertSettings } = await import("../lib/admin/alert-store");
  await authRun(`INSERT INTO app_meta (key, value) VALUES ('admin_alert_settings', '{abîmé') ON CONFLICT (key) DO UPDATE SET value = excluded.value`);
  const s = await readAlertSettings({});
  assert.equal(s.thresholds.failRate, 0.05);
  assert.equal(s.mail.enabledBy, "env");
});

test("journal des envois : issue du dernier bilan et dernier mail immédiat, lus dans les clés d'envoi unique", async () => {
  const { parseDigestRow, lastInstant } = await import("../lib/admin/alert-store");
  assert.deepEqual(parseDigestRow("ops_digest:2026-12-06", "sent 2026-12-06T07:00:12.000Z"), { day: "2026-12-06", outcome: "sent", at: Date.parse("2026-12-06T07:00:12.000Z"), status: null });
  assert.equal(parseDigestRow("ops_digest:2026-12-05", "sent quiet").outcome, "quiet");
  assert.deepEqual(parseDigestRow("ops_digest:2026-12-04", "sent refused 422"), { day: "2026-12-04", outcome: "refused", at: null, status: 422 });
  assert.equal(parseDigestRow("ops_digest:2026-12-03", "2026-12-03T07:00:00.000Z abc 1").outcome, "pending");
  assert.deepEqual(lastInstant([
    { key: "ops_instant:stuck:100", value: "sent 2026-12-06T09:00:00.000Z" },
    { key: "ops_instant:refunds:100", value: "sent 2026-12-06T09:00:00.000Z" },
    { key: "ops_instant:db:99", value: "sent 2026-12-05T09:00:00.000Z" },
    { key: "ops_instant:cap:101", value: "2026-12-06T10:00:00.000Z jeton 1" },
    { key: "ops_instant:inconnue:100", value: "sent 2026-12-07T09:00:00.000Z" },
  ]), { at: Date.parse("2026-12-06T09:00:00.000Z"), rules: ["stuck", "refunds"] });
  assert.equal(lastInstant([]), null);
});

