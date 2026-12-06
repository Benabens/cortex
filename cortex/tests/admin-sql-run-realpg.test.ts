/**
 * CONSOLE « DONNÉES » EN VRAI POSTGRES — le pilote de la prod (postgres.js) : lignes en tableaux, délai
 * de 5 s qui coupe vraiment, transaction en lecture seule, plan qui refuse les tables des cours.
 *
 * Base réelle requise : CORTEX_TEST_PG_URL (nom contenant « test »), sinon sauté ; base DÉDIÉE créée puis supprimée.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

const BASE_URL = process.env.CORTEX_TEST_PG_URL ?? "";
const baseDb = (() => { try { return new URL(BASE_URL).pathname.replace(/^\//, ""); } catch { return ""; } })();
const ENABLED = !!BASE_URL && /test/i.test(baseDb);
const skip = ENABLED ? false : "CORTEX_TEST_PG_URL absente (ou base sans « test » dans son nom)";
const DB = `cortextest_sqlrun_${process.pid}`;
const DB_URL = (() => { try { const u = new URL(BASE_URL); u.pathname = `/${DB}`; return u.toString(); } catch { return ""; } })();
const DATA_DIR = ENABLED ? fs.mkdtempSync(path.join(os.tmpdir(), "cortex-sqlrun-pg-")) : "";
if (ENABLED) Object.assign(process.env, { CORTEX_DATA_DIR: DATA_DIR, DB_DRIVER: "postgres", DATABASE_URL: DB_URL });

async function admin<T>(fn: (sql: import("postgres").Sql) => Promise<T>): Promise<T> {
  const postgres = (await import("postgres")).default;
  const sql = postgres(BASE_URL, { max: 1, onnotice: () => {} });
  try { return await fn(sql); } finally { await sql.end(); }
}

before(async () => {
  if (!ENABLED) return;
  await admin((sql) => sql.unsafe(`CREATE DATABASE "${DB}"`));
  const { authRun } = await import("../db/auth-store");
  await authRun(`INSERT INTO users (id, email, created_at) VALUES ('u1', 'a@x.test', '2026-12-01 10:00:00')`);
  await authRun(`CREATE SCHEMA IF NOT EXISTS t_cours`);
  await authRun(`CREATE TABLE IF NOT EXISTS t_cours.jobs (id integer)`);
});

after(async () => {
  if (!ENABLED) return;
  const { closePostgres } = await import("../db/driver-postgres");
  await closePostgres();
  await admin((sql) => sql.unsafe(`DROP DATABASE IF EXISTS "${DB}" WITH (FORCE)`));
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

test("postgres.js : lignes en tableaux, deux colonnes de même nom, entiers en nombres", { skip }, async () => {
  const { runReadOnlySql } = await import("../lib/admin/sql-run");
  const r = await runReadOnlySql("SELECT u.id, s.id, count(*) OVER () AS n FROM users u CROSS JOIN (SELECT 'x' AS id) s");
  assert.equal(r.ok, true, r.ok ? "" : r.reason);
  if (!r.ok) return;
  assert.deepEqual(r.result.columns, ["id", "id", "n"]);
  assert.deepEqual(r.result.rows, [["u1", "x", 1]]);
});

test("une requête trop longue est coupée à 5 s et le dit", { skip }, async () => {
  const { runReadOnlySql } = await import("../lib/admin/sql-run");
  const t0 = Date.now();
  const r = await runReadOnlySql("SELECT count(*) FROM generate_series(1, 100000000000) AS g");
  assert.equal(r.ok, false);
  if (r.ok) return;
  assert.match(r.reason, /Délai dépassé/);
  assert.ok(Date.now() - t0 < 15_000);
});

test("la transaction refuse d'écrire et le plan refuse les tables des cours", { skip }, async () => {
  const { authReadOnly, authGet } = await import("../db/auth-store");
  const { runReadOnlySql } = await import("../lib/admin/sql-run");
  await assert.rejects(authReadOnly(5000, (read) => read("UPDATE users SET email = 'pris@x.test'")), /read-only/);
  assert.equal((await authGet<{ email: string }>(`SELECT email FROM users WHERE id = 'u1'`))?.email, "a@x.test");
  const r = await runReadOnlySql("SELECT * FROM t_cours.jobs");
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.stage, "plan");
});
