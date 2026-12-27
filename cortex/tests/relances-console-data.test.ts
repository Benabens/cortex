/**
 * RELANCES, ce que lit la page /admin/relances (lib/relances/console-server loadConsole) : sur une
 * base vide, de vrais états vides ; sur les données de démonstration locales, chaque écran a de quoi
 * s'afficher, avec les noms des étudiants et sans aucun compte interne.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-relances-console-"));
process.env.CORTEX_DATA_DIR = tmp;
delete process.env.DB_DRIVER;
delete process.env.DATABASE_URL;
delete process.env.CORTEX_OWNER_USER_ID;
delete process.env.RELANCES_ENABLED;

after(() => {
  delete process.env.CORTEX_DATA_DIR;
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("base vide : réglages du premier démarrage, aucun étudiant, journal vide, rien n'est inventé", async () => {
  const { loadConsole } = await import("../lib/relances/console-server");
  const c = await loadConsole();
  assert.equal(c.settings.enabled, false);
  assert.equal(c.settings.firstStartedAt, null);
  assert.equal(c.envEnabled, false);
  assert.deepEqual(c.students, []);
  assert.deepEqual(c.decisions, []);
  assert.deepEqual(c.journal, []);
  assert.deepEqual(c.pressure.eq, { histogram: [0, 0, 0, 0, 0], total: 0, top: 0 });
  assert.deepEqual(c.delivery, { sent: 0, bounced: 0, complained: 0 });
});

test("données de démonstration : noms, planning, journal à jour des clics, relecture par préréglage", async () => {
  const { seedRelancesDemo } = await import("../lib/relances/demo");
  const { loadConsole } = await import("../lib/relances/console-server");
  const now = Date.now();
  const seeded = await seedRelancesDemo(now);
  const c = await loadConsole(now);
  assert.equal(c.students.length, seeded.students);
  assert.ok(c.students.some((s) => s.name === "Léa M."), "le nom du compte, pas son id");
  assert.ok(c.students.every((s) => s.email.endsWith("@example.test")));
  assert.ok(c.decisions.some((d) => d.status === "a_valider"), "des mails attendent l'accord");
  assert.equal(c.journal.length >= seeded.journal, true);
  assert.ok(c.journal.every((j, i) => i === 0 || c.journal[i - 1].at >= j.at), "le plus récent d'abord");
  assert.ok(c.journal.filter((j) => j.status === "envoye").every((j) => j.outcome !== undefined), "chaque mail parti a son résultat");
  assert.ok(c.clicked.length > 0, "les clics humains du seed");
  assert.ok(c.pressure.fort.total >= c.pressure.doux.total, "une limite plus haute laisse partir au moins autant");
  assert.equal(c.delivery.sent, seeded.sent);
  const emma = c.students.find((s) => s.name === "Emma L.");
  assert.equal(emma?.bounced, true);
});
