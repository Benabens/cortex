/**
 * UNE TRANSACTION N'ATTEND JAMAIS UN ensureTable LANCÉ HORS D'ELLE (sqlite, mode de développement) —
 * 14/12/2026 : `ensureTable` partage une opération en cours entre tous les appelants du tenant. Une
 * transaction qui la rejoignait attendait une requête elle-même en file derrière le verrou de cette
 * transaction : blocage sans fin. Cas Postgres : tests/cours-neuf-depot-pg.test.ts.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

const env = process.env as Record<string, string | undefined>;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-ensure-tx-"));
env.NODE_ENV = "development";
env.CORTEX_DATA_DIR = tmp;
delete env.DB_DRIVER;
delete env.DATABASE_URL;

before(async () => {
  delete env.CORTEX_USER;
  const { ensureCoursesLoaded } = await import("../lib/courses");
  await ensureCoursesLoaded();
});
after(() => {
  for (const k of ["CORTEX_DATA_DIR", "NODE_ENV"]) delete env[k];
  fs.rmSync(tmp, { recursive: true, force: true });
});

/** Lance `outside` pendant que la transaction est ouverte, puis `inside` dans la transaction. */
async function duringTx(outside: () => Promise<void>, inside: () => Promise<void>): Promise<"fini" | "bloqué"> {
  const { q } = await import("../db/q");
  let open!: () => void;
  const opened = new Promise<void>((r) => { open = r; });
  const work = Promise.all([
    opened.then(outside),
    q.tx(async () => { open(); await new Promise((r) => setImmediate(r)); await inside(); }),
  ]);
  let timer: NodeJS.Timeout | undefined;
  const blocked = new Promise<"bloqué">((r) => { timer = setTimeout(() => r("bloqué"), 2000); });
  try { return await Promise.race([work.then(() => "fini" as const), blocked]); } finally { clearTimeout(timer); }
}

test("ensureTable hors transaction puis dans la transaction ouverte : les deux finissent", async () => {
  const { q } = await import("../db/q");
  const { runWithCourse } = await import("../db/client");
  await runWithCourse("ml", async () => {
    const ensure = () => q.ensureTable("exam_refs");
    assert.equal(await duringTx(ensure, ensure), "fini");
    assert.deepEqual(await q.all(`SELECT path FROM exam_refs`), []);
  });
});

test("deux ensureColumns simultanés dans une transaction : la colonne est ajoutée une fois", async () => {
  const { q } = await import("../db/q");
  const { runWithCourse } = await import("../db/client");
  // Un autre cours : si le test précédent bloque, le verrou du sien reste pris.
  await runWithCourse("algo", async () => {
    await q.ensureTable("exam_refs");
    await q.exec(`ALTER TABLE exam_refs DROP COLUMN kind`); // base d'avant l'ajout de la colonne
    const ensure = () => q.ensureColumns("exam_refs", ["kind"]);
    await q.tx(async () => { await Promise.all([ensure(), ensure()]); });
    assert.equal((await q.columns("exam_refs")).filter((c) => c === "kind").length, 1);
  });
});
