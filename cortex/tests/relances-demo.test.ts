/**
 * RELANCES : données de démonstration LOCALES (lib/relances/demo, scripts/relances-seed.ts). Le
 * seed refuse toute base qui n'est pas locale ; sur une base locale, il donne de quoi afficher
 * chaque état du planning et du journal, et se relance sans doublon.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-relances-demo-"));
process.env.CORTEX_DATA_DIR = tmp;
delete process.env.DB_DRIVER;
delete process.env.DATABASE_URL;
delete process.env.CORTEX_OWNER_USER_ID;
delete process.env.CORTEX_OWNER_EMAIL;

after(() => {
  delete process.env.CORTEX_DATA_DIR;
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("refus hors d'une base locale : production, Railway, Postgres distant", async () => {
  const { seedRefusal } = await import("../lib/relances/demo");
  assert.equal(seedRefusal({}), null);
  assert.equal(seedRefusal({ DB_DRIVER: "postgres", DATABASE_URL: "pglite://memory" }), null);
  assert.equal(seedRefusal({ DB_DRIVER: "postgres", DATABASE_URL: "postgres://postgres@127.0.0.1:5432/cortex" }), null);
  assert.equal(seedRefusal({ DB_DRIVER: "postgres", DATABASE_URL: "postgres://postgres@localhost/cortex" }), null);
  assert.match(seedRefusal({ NODE_ENV: "production" }) ?? "", /production/);
  assert.match(seedRefusal({ RAILWAY_ENVIRONMENT_NAME: "production" }) ?? "", /Railway/);
  assert.match(seedRefusal({ RAILWAY_PROJECT_ID: "x" }) ?? "", /Railway/);
  assert.match(seedRefusal({ DB_DRIVER: "postgres", DATABASE_URL: "postgres://u:p@db.internal.example:5432/cortex" }) ?? "", /locale/);
  assert.match(seedRefusal({ DB_DRIVER: "postgres", DATABASE_URL: "pas une adresse" }) ?? "", /locale/);
});

test("seed local : chaque état du planning et du journal a de quoi s'afficher, sans doublon au second passage", async () => {
  const { seedRelancesDemo } = await import("../lib/relances/demo");
  const { planAll } = await import("../lib/relances/planning");
  const { readJournal, readSettings } = await import("../lib/relances/store");
  const now = Date.UTC(2027, 0, 12, 9, 0);
  const first = await seedRelancesDemo(now);
  const second = await seedRelancesDemo(now);
  assert.equal(first.students, second.students);
  assert.ok(first.students >= 10);
  const settings = await readSettings();
  // Allumé (une pause générale retiendrait tout ce qui devient dû) ; base locale sans RELANCES_ENABLED : rien ne part.
  assert.equal(settings.enabled, true, "le seed laisse l'interrupteur allumé");
  assert.ok(settings.firstStartedAt !== null && settings.firstStartedAt < now);
  const { decisions, students } = await planAll({ now });
  assert.equal(students.length, first.students);
  assert.ok(students.every((s) => s.id.startsWith("demo-relances-")));
  const statuses = new Set(decisions.map((d) => d.status));
  for (const s of ["envoye", "a_valider", "prevu", "retenu", "annule"]) assert.ok(statuses.has(s as never), `état ${s} absent du planning`);
  const journal = await readJournal({});
  assert.ok(journal.length >= 5);
  assert.ok(journal.some((j) => j.status === "envoye") && journal.some((j) => j.status === "retenu"));
});
