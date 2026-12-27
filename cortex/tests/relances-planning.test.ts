/**
 * RELANCES : l'assemblage base → moteur (lib/relances/planning), sur SQLite jetable. C'est ce
 * qu'appellent la tâche d'envoi (lot B) et la console (lot C) : planning, contrôle refait, relecture.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-relances-plan-"));
process.env.CORTEX_DATA_DIR = tmp;
delete process.env.DB_DRIVER;
delete process.env.DATABASE_URL;
process.env.CORTEX_OWNER_USER_ID = "owner";

const H = 3_600_000;
const D = 24 * H;
const START = Date.UTC(2027, 0, 4, 8, 0); // lundi, mise en marche
const NOW = Date.UTC(2027, 0, 5, 9, 0); // mardi, 10 h à Paris
const iso = (t: number) => new Date(t).toISOString();

before(async () => {
  const { authRun } = await import("../db/auth-store");
  const { saveSettings } = await import("../lib/relances/store");
  await authRun(`INSERT INTO users (id, email, name, created_at) VALUES ('old', 'old@example.test', 'old', ?)`, iso(START - 30 * D));
  await authRun(`INSERT INTO users (id, email, name, created_at) VALUES ('new', 'new@example.test', 'new', ?)`, iso(NOW - 3 * H));
  await authRun(`INSERT INTO users (id, email, name, created_at) VALUES ('owner', 'ben@example.test', 'ben', ?)`, iso(NOW - 3 * H));
  await saveSettings({ enabled: true }, "owner", START);
});
after(() => {
  for (const k of ["CORTEX_DATA_DIR", "CORTEX_OWNER_USER_ID"]) delete process.env[k];
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("planning : le nouvel inscrit attend ton accord ; l'ancien compte et le propriétaire, rien", async () => {
  const { planAll } = await import("../lib/relances/planning");
  const { decisions } = await planAll({ now: NOW });
  assert.deepEqual(decisions.map((d) => [d.studentId, d.rule, d.status]), [["new", "premier_cours", "a_valider"]]);
});

test("validé : à envoyer ; contrôle refait juste avant l'envoi = oui", async () => {
  const { planAll, recheck } = await import("../lib/relances/planning");
  const { setOverride } = await import("../lib/relances/store");
  const [d] = (await planAll({ now: NOW })).decisions;
  await setOverride(d.key, "new", "approve", "owner", NOW);
  assert.equal((await planAll({ now: NOW })).decisions[0].status, "a_envoyer");
  assert.equal((await recheck(d.key, "new", NOW)).ok, true);
});

test("désinscrit entre la validation et l'envoi : le contrôle refait dit non", async () => {
  const { planAll, recheck } = await import("../lib/relances/planning");
  const { savePrefs } = await import("../lib/relances/store");
  const [d] = (await planAll({ now: NOW })).decisions;
  await savePrefs("new", { tipsOff: true }, NOW - 60_000);
  const r = await recheck(d.key, "new", NOW);
  assert.equal(r.ok, false);
  assert.equal(r.decision?.reason, "refuse_conseils");
  await savePrefs("new", { tipsOff: false }, NOW);
});

test("parti : n'est plus à envoyer, le contrôle refait dit non", async () => {
  const { planAll, recheck } = await import("../lib/relances/planning");
  const { claimSend, markSent } = await import("../lib/relances/store");
  const [d] = (await planAll({ now: NOW })).decisions;
  const c = await claimSend({ key: d.key, userId: "new", rule: d.rule }, NOW);
  assert.equal(c.state, "won");
  if (c.state === "won") await markSent(d.key, c.token, { sentAt: NOW });
  assert.equal((await recheck(d.key, "new", NOW + 60_000)).ok, false);
  assert.equal((await planAll({ now: NOW + 60_000 })).decisions[0].status, "envoye");
});

test("relecture des 30 jours : les réglages proposés appliqués au passé, sans rien écrire", async () => {
  const { replay } = await import("../lib/relances/planning");
  const { readSettings } = await import("../lib/relances/store");
  const before = await readSettings();
  const ds = await replay({ now: NOW + 3 * D, settings: { ...before, modes: { ...before.modes, premier_cours: "off" } } });
  assert.equal(ds.some((d) => d.rule === "premier_cours"), false);
  const all = await replay({ now: NOW + 3 * D });
  assert.ok(all.some((d) => d.studentId === "old" || d.studentId === "new"));
  assert.ok(all.every((d) => d.status !== "a_envoyer" && d.status !== "a_valider"), "en relecture, le passé est simulé");
  assert.deepEqual(await readSettings(), before);
});
