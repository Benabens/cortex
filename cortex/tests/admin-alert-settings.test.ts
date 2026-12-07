import assert from "node:assert/strict";
import { test } from "node:test";
import { envThresholds, parseStored, resolveSettings, validateInput } from "../lib/admin/alert-settings";

test("défauts : les variables OPS_ALERT_* du bilan, prises telles quelles ; e-mails coupés sans OPS_DIGEST_ENABLED=1", () => {
  const t = envThresholds({});
  assert.deepEqual([t.failRate, t.failMinJobs, t.stuckMinutes, t.dbLimitMb, t.dbRatio, t.capWarn, t.capCritical], [0.05, 5, 60, 0, 0.8, 0.8, 1]);
  assert.equal(envThresholds({ OPS_ALERT_REFUNDS_MIN: "0" }).refundsMin, 0, "0 coupe l'alerte comme avant : pas de borne sur les variables");
  assert.equal(envThresholds({ OPS_ALERT_FAIL_RATE: " " }).failRate, 0.05, "vide : défaut");
  const s = resolveSettings({}, {});
  assert.equal(s.mail.enabled, false, "invariant : rien d'imposé par défaut");
  assert.equal(s.mail.enabledBy, "env");
  assert.deepEqual([s.mail.digest, s.mail.hour, s.mail.to, s.silenceHours], ["daily", 8, null, 6]);
  assert.deepEqual(s.instant, ["paying_loss", "cap", "stuck", "volume", "db", "model"]);
  assert.deepEqual(s.muted, []);
  assert.equal(resolveSettings({}, { OPS_DIGEST_ENABLED: "1", OPS_DIGEST_HOUR: "7" }).mail.enabled, true);
  assert.equal(resolveSettings({}, { OPS_DIGEST_HOUR: "7" }).mail.hour, 7);
});

test("réglages de la console : posés sur les défauts, l'interrupteur de la console l'emporte sur la variable", () => {
  const s = resolveSettings({ thresholds: { failRate: 0.15 }, muted: ["refunds"], mail: { enabled: false, to: "ben@cortexexam.com", digest: "alerts" } }, { OPS_DIGEST_ENABLED: "1", OPS_ALERT_STUCK_MIN: "30" });
  assert.equal(s.thresholds.failRate, 0.15);
  assert.equal(s.thresholds.stuckMinutes, 30, "le reste vient toujours des variables");
  assert.deepEqual(s.muted, ["refunds"]);
  assert.equal(s.mail.enabled, false);
  assert.equal(s.mail.enabledBy, "console");
  assert.deepEqual([s.mail.to, s.mail.digest], ["ben@cortexexam.com", "alerts"]);
});

test("lecture de ce qui est gardé : tout ce qui est illisible ou hors bornes est ignoré, jamais une alerte muette par accident", () => {
  const stored = parseStored(JSON.stringify({
    thresholds: { failRate: 0.15, stuckMinutes: 2, capWarn: 0.9, capCritical: 0.85, inconnu: 3 },
    muted: ["refunds", "inconnue"], instant: ["stuck"], silenceHours: 500,
    mail: { enabled: "oui", to: "pas une adresse", digest: "alerts", hour: 6 },
  }));
  assert.deepEqual(stored.thresholds, { failRate: 0.15, capWarn: 0.9 }, "2 min est sous la borne ; critique sous attention : ignoré");
  assert.deepEqual(stored.muted, ["refunds"]);
  assert.deepEqual(stored.instant, ["stuck"]);
  assert.equal(stored.silenceHours, undefined);
  assert.deepEqual(stored.mail, { digest: "alerts", hour: 6 });
  assert.deepEqual(parseStored("{abîmé"), {});
  assert.deepEqual(parseStored(null), {});
});

test("saisie de la console : refusée en nommant le champ, jamais corrigée en silence", () => {
  assert.deepEqual(validateInput({ thresholds: { failRate: 0.15, stuckMinutes: 45 }, instant: ["stuck", "cap"], mail: { enabled: true, to: " Ben@CortexExam.com ", digest: "daily", hour: 8 }, silenceHours: 12 }), {
    ok: true,
    stored: { thresholds: { failRate: 0.15, stuckMinutes: 45 }, instant: ["cap", "stuck"], mail: { enabled: true, to: "ben@cortexexam.com", digest: "daily", hour: 8 }, silenceHours: 12 },
  });
  assert.deepEqual(validateInput({ thresholds: { stuckMinutes: 2 } }), { ok: false, field: "stuckMinutes" });
  assert.deepEqual(validateInput({ thresholds: { capWarn: 0.9, capCritical: 0.8 } }), { ok: false, field: "capCritical" });
  assert.deepEqual(validateInput({ thresholds: { capCritical: 0.7 } }), { ok: false, field: "capCritical" }, "sous l'attention par défaut (80 %)");
  // SPEND_CAP_USD coupe à 100 % : une alerte critique au-delà ne sonnerait jamais.
  assert.deepEqual(validateInput({ thresholds: { capCritical: 1.2 } }), { ok: false, field: "capCritical" });
  assert.deepEqual(validateInput({ muted: ["inconnue"] }), { ok: false, field: "muted" });
  assert.deepEqual(validateInput({ mail: { to: "x@" } }), { ok: false, field: "to" });
  assert.deepEqual(validateInput({ mail: { to: "" } }), { ok: true, stored: { mail: {} } }, "adresse vide : retour au destinataire par défaut");
  assert.deepEqual(validateInput("texte"), { ok: false, field: "body" });
});

test("règle arrivée après des réglages gardés (« model », 07/12/2026) : cochée « immédiat » sur une liste d'avant, liste d'après prise telle quelle", () => {
  // Liste gardée avant la règle (sans v) : elle la reçoit, le reste est respecté.
  assert.deepEqual(resolveSettings({ instant: ["cap"] }, {}).instant, ["cap", "model"]);
  assert.deepEqual(resolveSettings({ instant: [] }, {}).instant, ["model"]);
  // Liste gardée depuis (v: 2) : décochée exprès, elle reste décochée.
  assert.deepEqual(resolveSettings({ instant: ["cap"], v: 2 }, {}).instant, ["cap"]);
  const check = validateInput({ instant: ["cap"], v: 2 });
  assert.ok(check.ok && check.stored.v === 2);
  assert.deepEqual(validateInput({ v: 3 }), { ok: false, field: "v" });
  assert.equal(parseStored(JSON.stringify({ instant: ["cap"], v: 2 })).v, 2);
  assert.equal(parseStored(JSON.stringify({ instant: ["cap"], v: "2" })).v, undefined);
});
