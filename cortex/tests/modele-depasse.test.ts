/**
 * MODÈLE DÉPASSÉ (07/12/2026) : une fois par jour au plus, Cortex lit GET /v1/models et compare
 * l'id envoyé pour chaque alias au plus récent de sa famille. Successeur disponible ou id retiré :
 * ligne en tête du bilan, et un mail immédiat la première fois seulement. Liste illisible : aucune
 * alerte. La liste vient d'un faux serveur local (LLM_BASE_URL), par le vrai client du SDK.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, beforeEach, test } from "node:test";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-modele-depasse-"));
process.env.CORTEX_DATA_DIR = tmp;
process.env.AUTH_ENABLED = "1";
process.env.LLM_PROVIDER = "anthropic";
process.env.LLM_API_KEY = "cle-de-test";
for (const k of ["LLM_MODEL_OPUS", "LLM_MODEL_SONNET", "LLM_MODEL_HAIKU", "LLM_ALLOW_OPUS", "ANTHROPIC_API_KEY"]) delete process.env[k];
delete process.env.CORTEX_USER;

type Listed = { id: string; created_at: string };
const CURRENT: Listed[] = [
  { id: "claude-opus-5-6", created_at: "2026-12-21T00:00:00Z" },
  { id: "claude-sonnet-5-6", created_at: "2026-12-21T00:00:00Z" },
  { id: "claude-opus-5-5", created_at: "2026-11-10T00:00:00Z" },
  { id: "claude-sonnet-5-5", created_at: "2026-11-10T00:00:00Z" },
  { id: "claude-sonnet-5", created_at: "2026-08-01T00:00:00Z" },
  { id: "claude-haiku-5-5", created_at: "2026-11-20T00:00:00Z" },
  { id: "claude-haiku-4-5-20251001", created_at: "2025-10-01T00:00:00Z" },
];
let listing: Listed[] = CURRENT;
let hits = 0;
let server: http.Server;
let base = "";

const DAY = 86_400_000;
const NOW = new Date("2026-12-28T08:00:00Z");
const later = (ms: number) => new Date(NOW.getTime() + ms);

before(async () => {
  server = http.createServer((req, res) => {
    hits++;
    assert.match(req.url ?? "", /^\/v1\/models/);
    assert.equal(req.headers["x-api-key"], "cle-de-test");
    res.setHeader("content-type", "application/json");
    const data = listing.map((m) => ({ type: "model", id: m.id, display_name: m.id, created_at: m.created_at }));
    res.end(JSON.stringify({ data, has_more: false, first_id: data[0]?.id ?? null, last_id: data.at(-1)?.id ?? null }));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.LLM_BASE_URL = base;
});

after(() => {
  server.close();
  for (const k of ["CORTEX_DATA_DIR", "AUTH_ENABLED", "LLM_PROVIDER", "LLM_API_KEY", "LLM_BASE_URL"]) delete process.env[k];
  fs.rmSync(tmp, { recursive: true, force: true });
});

beforeEach(async () => {
  const { authRun } = await import("../db/auth-store");
  await authRun(`DELETE FROM app_meta WHERE key LIKE 'model_%' OR key LIKE 'ops_instant:%'`).catch(() => {});
  listing = CURRENT;
  hits = 0;
  process.env.LLM_BASE_URL = base;
  delete process.env.LLM_MODEL_HAIKU;
});

test("comparaison pure : un instantané daté vaut son alias ; un id partagé par deux alias fait une seule ligne", async () => {
  const { modelFindings, findingText } = await import("../lib/model-freshness");
  const used = new Map([["claude-haiku-4-5", ["haiku"]], ["claude-sonnet-5-5", ["opus", "sonnet"]]]);
  const f = modelFindings([...CURRENT, { id: "claude-sonnet-6", created_at: "2026-12-25T00:00:00Z" }], used);
  assert.equal(f.length, 2);
  const haiku = f.find((x) => x.used === "claude-haiku-4-5")!;
  assert.equal(haiku.gone, false, "claude-haiku-4-5-20251001 est l'instantané de claude-haiku-4-5");
  assert.equal(haiku.newer?.id, "claude-haiku-5-5");
  assert.equal(findingText(f.find((x) => x.used === "claude-sonnet-5-5")!), "Modèle à mettre à jour : opus et sonnet utilisent claude-sonnet-5-5, claude-sonnet-6 est disponible depuis le 25/12.");
  // Un id hors famille Claude (fournisseur compatible OpenAI) n'est pas comparé.
  assert.deepEqual(modelFindings(CURRENT, new Map([["gpt-5.6-sol", ["opus"]]])), []);
});

test("à jour : aucune alerte, la liste lue une seule fois par jour", async () => {
  const { readModelFreshness } = await import("../lib/model-freshness");
  const r = await readModelFreshness({ now: NOW });
  assert.equal(r.state, "ok");
  assert.deepEqual(r.state === "ok" ? r.findings : null, []);
  await readModelFreshness({ now: later(23 * 3_600_000) });
  assert.equal(hits, 1, "relue au plus une fois par jour");
  await readModelFreshness({ now: later(DAY + 60_000) });
  assert.equal(hits, 2);
});

test("plus récent disponible : « haiku utilise X, Y est disponible depuis le JJ/MM »", async () => {
  listing = [...CURRENT, { id: "claude-haiku-6", created_at: "2026-12-03T10:00:00Z" }];
  const { readModelFreshness, findingText } = await import("../lib/model-freshness");
  const r = await readModelFreshness({ now: NOW });
  assert.ok(r.state === "ok");
  assert.deepEqual(r.findings.map(findingText), ["Modèle à mettre à jour : haiku utilise claude-haiku-5-5, claude-haiku-6 est disponible depuis le 03/12."]);
});

test("les 5.6 sorties le 21/12 : les défauts du code sont à jour, un id 5.5 forcé par variable est signalé", async () => {
  const { readModelFreshness, findingText } = await import("../lib/model-freshness");
  const r = await readModelFreshness({ now: NOW });
  assert.ok(r.state === "ok");
  assert.deepEqual(r.findings, [], "opus → claude-opus-5-6, sonnet → claude-sonnet-5-6 : rien de plus récent");
  await (await import("../db/auth-store")).authRun(`DELETE FROM app_meta WHERE key LIKE 'model_%'`);
  process.env.LLM_MODEL_OPUS = "claude-opus-5-5";
  try {
    const old = await readModelFreshness({ now: NOW });
    assert.ok(old.state === "ok");
    assert.deepEqual(old.findings.map(findingText), ["Modèle à mettre à jour : opus utilise claude-opus-5-5, claude-opus-5-6 est disponible depuis le 21/12."]);
  } finally { delete process.env.LLM_MODEL_OPUS; }
});

test("déprécié : l'id utilisé n'apparaît plus dans la liste", async () => {
  process.env.LLM_MODEL_HAIKU = "claude-haiku-4-0";
  const { readModelFreshness, findingText } = await import("../lib/model-freshness");
  const r = await readModelFreshness({ now: NOW });
  assert.ok(r.state === "ok");
  assert.equal(r.findings.length, 1);
  assert.equal(r.findings[0].gone, true);
  assert.equal(findingText(r.findings[0]), "Modèle à mettre à jour : haiku utilise claude-haiku-4-0, claude-haiku-5-5 est disponible depuis le 20/11 ; claude-haiku-4-0 n'est plus dans la liste des modèles de l'API (retiré ?).");
});

test("réseau KO : silencieux (aucune alerte, règle non mesurée), pas de nouvel essai avant un jour", async () => {
  process.env.LLM_BASE_URL = "http://127.0.0.1:9";
  const { readModelFreshness } = await import("../lib/model-freshness");
  const r = await readModelFreshness({ now: NOW });
  assert.equal(r.state, "unknown");
  const { currentRuleAlerts } = await import("../lib/ops-digest");
  const { envThresholds } = await import("../lib/admin/alert-settings");
  const reading = await currentRuleAlerts(envThresholds({}), later(60_000));
  assert.ok(!reading.alerts.some((a) => a.key === "model"), "aucune alerte");
  assert.ok(reading.unmeasured.some((u) => u.rule === "model" && !u.unreadable), "non mesurée, sans ligne « non vérifié » dans le mail");
  // L'essai raté compte : pas de relance toutes les 10 minutes.
  process.env.LLM_BASE_URL = base;
  await readModelFreshness({ now: later(3_600_000) });
  assert.equal(hits, 0);
  // Une liste déjà lue reste valable quand le réseau tombe le lendemain.
  await readModelFreshness({ now: later(DAY + 60_000) });
  assert.equal(hits, 1);
  process.env.LLM_BASE_URL = "http://127.0.0.1:9";
  const kept = await readModelFreshness({ now: later(2 * DAY + 120_000) });
  assert.equal(kept.state, "ok");
});

test("hors fournisseur anthropic : rien n'est lu", async () => {
  process.env.LLM_PROVIDER = "claude-code";
  try {
    const { readModelFreshness } = await import("../lib/model-freshness");
    assert.equal((await readModelFreshness({ now: NOW })).state, "off");
    assert.equal(hits, 0);
  } finally {
    process.env.LLM_PROVIDER = "anthropic";
  }
});

async function settingsOn() {
  const { resolveSettings } = await import("../lib/admin/alert-settings");
  // Seule la règle « model » en mail immédiat : le volume de la machine de test ne doit pas s'en mêler.
  return resolveSettings({ instant: ["model"], v: 2, mail: { enabled: true, to: "proprietaire@exemple.test", digest: "alerts" } }, {});
}

test("bilan : la ligne « Modèle à mettre à jour » vient en tête du mail", async () => {
  listing = [...CURRENT, { id: "claude-haiku-6", created_at: "2026-12-03T10:00:00Z" }];
  const { runOpsDigest } = await import("../lib/ops-digest");
  const r = await runOpsDigest({ now: NOW, dryRun: true, settings: await settingsOn() });
  assert.equal(r.status, "sent");
  assert.equal(r.reason?.split("\n")[0], "Modèle à mettre à jour : haiku utilise claude-haiku-5-5, claude-haiku-6 est disponible depuis le 03/12.");
});

test("mail immédiat : la première fois qu'un nouvel id apparaît, pas les jours suivants ; un autre id repart une fois", async () => {
  listing = [...CURRENT, { id: "claude-haiku-6", created_at: "2026-12-03T10:00:00Z" }];
  const { runInstantAlerts } = await import("../lib/ops-digest");
  const settings = await settingsOn();
  const mails: Array<{ subject: string; text: string }> = [];
  const send = async (m: { subject: string; text: string }) => { mails.push(m); return { ok: true as const }; };
  assert.equal((await runInstantAlerts({ now: NOW, settings, send })).status, "sent");
  assert.equal(mails.length, 1);
  assert.match(mails[0].subject, /Modèle à mettre à jour/);
  assert.match(mails[0].text, /claude-haiku-6 est disponible/);
  // Toujours dépassé le lendemain et après la fenêtre de silence : pas de second mail.
  assert.equal((await runInstantAlerts({ now: later(7 * 3_600_000), settings, send })).status, "quiet");
  assert.equal((await runInstantAlerts({ now: later(DAY + 3_600_000), settings, send })).status, "quiet");
  assert.equal(mails.length, 1);
  // Un id encore plus récent : un mail, une fois.
  listing = [...listing, { id: "claude-haiku-6-5", created_at: "2026-12-08T10:00:00Z" }];
  assert.equal((await runInstantAlerts({ now: later(2 * DAY + 3_600_000), settings, send })).status, "sent");
  assert.equal(mails.length, 2);
  assert.match(mails[1].text, /claude-haiku-6-5/);
  assert.equal((await runInstantAlerts({ now: later(2 * DAY + 2 * 3_600_000), settings, send })).status, "quiet");
});

test("mail immédiat : le bilan qui vient de partir avec la ligne vaut annonce (pas de doublon)", async () => {
  listing = [...CURRENT, { id: "claude-haiku-6", created_at: "2026-12-03T10:00:00Z" }];
  const { runInstantAlerts } = await import("../lib/ops-digest");
  const settings = await settingsOn();
  let mails = 0;
  const send = async () => { mails++; return { ok: true as const }; };
  assert.equal((await runInstantAlerts({ now: NOW, settings, send, absorb: true })).status, "absorbed");
  assert.equal((await runInstantAlerts({ now: later(3_600_000), settings, send })).status, "quiet");
  assert.equal(mails, 0);
});
