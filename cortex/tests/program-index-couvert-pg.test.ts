/**
 * PROGRAMME COUVERT, CHEMIN INDEX, EN VRAI POSTGRES — même scénario que tests/program-index-couvert.test.ts
 * (annales indexables, EDP seulement dans la 14e série et une section du 6e chapitre). Les écritures du
 * regroupement (topics.supports, notions du programme, program_supports, notions périmées) passent aussi
 * par une base réelle : une requête acceptée par SQLite peut échouer sous Postgres.
 *
 * Base réelle requise : CORTEX_TEST_PG_URL (nom contenant « test »), sinon sauté. Base DÉDIÉE.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { FAKE_CLAUDE_ENV, assertForgottenReported, assertIndexRenameFollowed, assertNoFalsePositive, assertProgrammeNotion, createIndexedCourse, startFakeClaude } from "./helpers/programme-index";

const BASE_URL = process.env.CORTEX_TEST_PG_URL ?? "";
const baseDb = (() => { try { return new URL(BASE_URL).pathname.replace(/^\//, ""); } catch { return ""; } })();
const ENABLED = !!BASE_URL && /test/i.test(baseDb);
const skip = ENABLED ? false : "CORTEX_TEST_PG_URL absente (ou base sans « test » dans son nom)";
const DB = `cortextest_programme_index_${process.pid}`;
const DB_URL = (() => { try { const u = new URL(BASE_URL); u.pathname = `/${DB}`; return u.toString(); } catch { return ""; } })();
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-programme-index-pg-"));

const ENV: Record<string, string> = {
  CORTEX_DATA_DIR: DATA_DIR, DB_DRIVER: "postgres", DATABASE_URL: DB_URL, MAX_COURSES_CREATED_PER_HOUR: "unlimited",
};
if (ENABLED) Object.assign(process.env, ENV);

async function admin<T>(fn: (sql: import("postgres").Sql) => Promise<T>): Promise<T> {
  const postgres = (await import("postgres")).default;
  const sql = postgres(BASE_URL, { max: 1, onnotice: () => {} });
  try { return await fn(sql); } finally { await sql.end(); }
}

let fake: { close: () => void } | null = null;

before(async () => {
  if (!ENABLED) return;
  await admin((sql) => sql.unsafe(`CREATE DATABASE "${DB}" ENCODING 'UTF8' TEMPLATE template0`));
  fake = await startFakeClaude(DATA_DIR);
  delete process.env.CORTEX_USER;
  const { ensureCoursesLoaded } = await import("../lib/courses");
  await ensureCoursesLoaded();
});

after(async () => {
  fake?.close();
  if (ENABLED) {
    const { closePostgres } = await import("../db/driver-postgres");
    await closePostgres();
    await admin((sql) => sql.unsafe(`DROP DATABASE IF EXISTS "${DB}" WITH (FORCE)`));
    for (const k of [...Object.keys(ENV), ...FAKE_CLAUDE_ENV]) delete process.env[k];
  }
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

test("Postgres, chemin index : le thème oublié par le modèle ressort (série et section), sans appel de plus", { skip }, async () => {
  await assertForgottenReported(await createIndexedCourse());
});

test("Postgres, chemin index : le thème de la dernière série devient une notion jamais tombée, poids non nul", { skip }, async () => {
  await assertProgrammeNotion(await createIndexedCourse());
});

test("Postgres, chemin index : notions en anglais d'un cours en français, aucun faux positif", { skip }, async () => {
  await assertNoFalsePositive(await createIndexedCourse());
});

test("Postgres, chemin index : toutes les notions renommées d'une préparation à l'autre → aucune gardée en double, historique repris", { skip }, async () => {
  await assertIndexRenameFollowed(await createIndexedCourse());
});
