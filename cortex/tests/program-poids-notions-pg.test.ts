/**
 * POIDS DES NOTIONS EN VRAI POSTGRES — même scénario que tests/program-poids-notions.test.ts (final
 * de 4 × 25 points + long corrigé + 2 mi-semestres). Un premier jet lisait les annales avec
 * `s.year year` : sous Postgres, un alias `year` sans AS est une erreur de syntaxe, le `catch` la
 * taisait et la carte d'examen partait SANS aucune annale ; SQLite l'acceptait. Les deux chemins de
 * poids (analyse résumée, index exercice par exercice) passent donc aussi par une base réelle.
 *
 * Base réelle requise : CORTEX_TEST_PG_URL (nom contenant « test »), sinon sauté. Base DÉDIÉE.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { FAKE_MODEL_ENV, assertIndexPath, assertSummaryPath, createCourse, startFakeModel } from "./helpers/annales-poids";

const BASE_URL = process.env.CORTEX_TEST_PG_URL ?? "";
const baseDb = (() => { try { return new URL(BASE_URL).pathname.replace(/^\//, ""); } catch { return ""; } })();
const ENABLED = !!BASE_URL && /test/i.test(baseDb);
const skip = ENABLED ? false : "CORTEX_TEST_PG_URL absente (ou base sans « test » dans son nom)";
const DB = `cortextest_poids_notions_${process.pid}`;
const DB_URL = (() => { try { const u = new URL(BASE_URL); u.pathname = `/${DB}`; return u.toString(); } catch { return ""; } })();
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-poids-notions-pg-"));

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
let course = "";

before(async () => {
  if (!ENABLED) return;
  await admin((sql) => sql.unsafe(`CREATE DATABASE "${DB}" ENCODING 'UTF8' TEMPLATE template0`));
  model = await startFakeModel();
  course = await createCourse();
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

test("Postgres : le 4e exercice du final est lu par le modèle et sa notion n'est pas marginale", { skip }, async () => {
  await assertSummaryPath(course, model!.prompts);
});

test("Postgres : par l'index, le barème et le genre de l'épreuve font le poids", { skip }, async () => {
  await assertIndexPath(course, model!.prompts);
});
