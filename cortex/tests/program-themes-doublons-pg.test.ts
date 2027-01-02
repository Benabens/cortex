/**
 * THÈMES DÉDOUBLÉS EN VRAI POSTGRES — mêmes scénarios que tests/program-themes-doublons.test.ts : renommage,
 * réunion et découpe suivis par leurs preuves, historique repris, aller-retour stable, cours dédoublé réparé.
 *
 * Base réelle requise : CORTEX_TEST_PG_URL (nom contenant « test »), sinon sauté. Base DÉDIÉE.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { FAKE_MODEL_ENV, createCourse, startFakeModel } from "./helpers/themes-doublons";
import { assertDoubledCourseRepaired, assertRenamedAndResplitFollowed, assertStableAcrossPreparations } from "./helpers/themes-doublons-asserts";

const BASE_URL = process.env.CORTEX_TEST_PG_URL ?? "";
const baseDb = (() => { try { return new URL(BASE_URL).pathname.replace(/^\//, ""); } catch { return ""; } })();
const ENABLED = !!BASE_URL && /test/i.test(baseDb);
const skip = ENABLED ? false : "CORTEX_TEST_PG_URL absente (ou base sans « test » dans son nom)";
const DB = `cortextest_themes_doublons_${process.pid}`;
const DB_URL = (() => { try { const u = new URL(BASE_URL); u.pathname = `/${DB}`; return u.toString(); } catch { return ""; } })();
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-themes-doublons-pg-"));

const ENV: Record<string, string> = {
  CORTEX_DATA_DIR: DATA_DIR, DB_DRIVER: "postgres", DATABASE_URL: DB_URL, MAX_COURSES_CREATED_PER_HOUR: "unlimited",
};
if (ENABLED) Object.assign(process.env, ENV);

async function admin<T>(fn: (sql: import("postgres").Sql) => Promise<T>): Promise<T> {
  const postgres = (await import("postgres")).default;
  const sql = postgres(BASE_URL, { max: 1, onnotice: () => {} });
  try { return await fn(sql); } finally { await sql.end(); }
}

let model: Awaited<ReturnType<typeof startFakeModel>> | null = null;

before(async () => {
  if (!ENABLED) return;
  await admin((sql) => sql.unsafe(`CREATE DATABASE "${DB}" ENCODING 'UTF8' TEMPLATE template0`));
  model = await startFakeModel();
});

after(async () => {
  model?.close();
  if (ENABLED) {
    const { closePostgres } = await import("../db/driver-postgres");
    await closePostgres();
    await admin((sql) => sql.unsafe(`DROP DATABASE IF EXISTS "${DB}" WITH (FORCE)`));
    for (const k of [...Object.keys(ENV), ...FAKE_MODEL_ENV]) delete process.env[k];
  }
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

test("Postgres : notions renommées, réunies, découpées → historique repris, poids à 100", { skip }, async () => {
  await assertRenamedAndResplitFollowed(await createCourse(), model!);
});

test("Postgres : A → B → A, même nombre de thèmes et même historique", { skip }, async () => {
  await assertStableAcrossPreparations(await createCourse(), model!);
});

test("Postgres : cours déjà dédoublé réparé à la préparation suivante", { skip }, async () => {
  await assertDoubledCourseRepaired(await createCourse(), model!);
});
