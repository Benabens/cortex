/**
 * SUITE DU PROGRAMME COUVERT EN VRAI POSTGRES — mêmes scénarios que tests/program-couvert-suite.test.ts (cours en
 * français, notions en anglais, deux préparations de suite). Les requêtes nouvelles (citations relues avant d'être
 * effacées, notion gardée par UPDATE … CASE, program_supports sans les notes) passent aussi par une base réelle.
 *
 * Base réelle requise : CORTEX_TEST_PG_URL (nom contenant « test »), sinon sauté. Base DÉDIÉE.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { FAKE_MODEL_ENV, createCourse, startFakeModel } from "./helpers/programme-suite";
import { assertForgottenSeriesThemeReported, assertNotesNeverThemes, assertRepreparationKeepsNotion, assertRepreparationSignalsTheme, assertUnsplitAndUncitedSaid } from "./helpers/programme-suite-asserts";

const BASE_URL = process.env.CORTEX_TEST_PG_URL ?? "";
const baseDb = (() => { try { return new URL(BASE_URL).pathname.replace(/^\//, ""); } catch { return ""; } })();
const ENABLED = !!BASE_URL && /test/i.test(baseDb);
const skip = ENABLED ? false : "CORTEX_TEST_PG_URL absente (ou base sans « test » dans son nom)";
const DB = `cortextest_programme_suite_${process.pid}`;
const DB_URL = (() => { try { const u = new URL(BASE_URL); u.pathname = `/${DB}`; return u.toString(); } catch { return ""; } })();
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-programme-suite-pg-"));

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

test("Postgres : exercice de série et section sans notion signalés, même cités pour autre chose", { skip }, async () => {
  await assertForgottenSeriesThemeReported(await createCourse(), model!);
});

test("Postgres : deux préparations, thème oublié et repères rangés ailleurs → notion gardée", { skip }, async () => {
  await assertRepreparationKeepsNotion(await createCourse(), model!);
});

test("Postgres : deux préparations, thème oublié et signalé → notion non gardée", { skip }, async () => {
  await assertRepreparationSignalsTheme(await createCourse(), model!);
});

test("Postgres : notes de l'étudiant jamais dans les thèmes non couverts", { skip }, async () => {
  await assertNotesNeverThemes(await createCourse(), model!);
});

test("Postgres : épreuve d'un bloc et exercice sans notion dits dans l'étape finale", { skip }, async () => {
  await assertUnsplitAndUncitedSaid(await createCourse(), model!);
});
