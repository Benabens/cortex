/**
 * IDENTIFIANTS STABLES DU CORPUS, en VRAI Postgres (le chemin de prod : le script d'ingestion est un
 * sous-processus qui ouvre la même base). Scénario : tests/helpers/stable-ids-scenario.ts.
 *
 * Base réelle requise : CORTEX_TEST_PG_URL (nom contenant « test »), sinon sauté. Une base DÉDIÉE est
 * créée pour ce fichier puis supprimée (d'autres fichiers vident la base partagée).
 *
 *   CORTEX_TEST_PG_URL=postgres://postgres@127.0.0.1:55432/cortextest npx tsx --test tests/ingest-ids-stables-realpg.test.ts
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { stableIdScenarios } from "./helpers/stable-ids-scenario";

const BASE_URL = process.env.CORTEX_TEST_PG_URL ?? "";
const baseDb = (() => { try { return new URL(BASE_URL).pathname.replace(/^\//, ""); } catch { return ""; } })();
const ENABLED = !!BASE_URL && /test/i.test(baseDb);
const skip = ENABLED ? false : "CORTEX_TEST_PG_URL absente (ou base sans « test » dans son nom)";
const DB = `cortextest_ids_${process.pid}`;
const DB_URL = (() => { try { const u = new URL(BASE_URL); u.pathname = `/${DB}`; return u.toString(); } catch { return ""; } })();
const DATA_DIR = ENABLED ? fs.mkdtempSync(path.join(os.tmpdir(), "cortex-ids-stables-pg-")) : "";

const ENV: Record<string, string> = {
  CORTEX_DATA_DIR: DATA_DIR, DB_DRIVER: "postgres", DATABASE_URL: DB_URL,
  MAX_COURSES_CREATED_PER_HOUR: "unlimited", STORAGE_QUOTA_MB: "unlimited",
};
if (ENABLED) {
  Object.assign(process.env, ENV);
  delete process.env.CORTEX_OWNER_EMAIL;
  delete process.env.CORTEX_OWNER_USER_ID;
}

async function admin<T>(fn: (sql: import("postgres").Sql) => Promise<T>): Promise<T> {
  const postgres = (await import("postgres")).default;
  const sql = postgres(BASE_URL, { max: 1, onnotice: () => {} });
  try { return await fn(sql); } finally { await sql.end(); }
}

before(async () => {
  if (!ENABLED) return;
  delete process.env.CORTEX_USER;
  await admin((sql) => sql.unsafe(`CREATE DATABASE "${DB}"`));
});

after(async () => {
  if (!ENABLED) return;
  const { closePostgres } = await import("../db/driver-postgres");
  await closePostgres();
  await admin((sql) => sql.unsafe(`DROP DATABASE IF EXISTS "${DB}" WITH (FORCE)`));
  for (const k of Object.keys(ENV)) delete process.env[k];
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

stableIdScenarios(test, skip);
