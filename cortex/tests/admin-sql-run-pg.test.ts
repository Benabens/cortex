/** Console « Données » sur Postgres (PGlite) : transaction en lecture seule, plan vérifié, colonnes en double gardées. */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-sql-run-pg-"));
process.env.CORTEX_DATA_DIR = tmp; // AVANT tout import de la base
process.env.DB_DRIVER = "postgres";
process.env.DATABASE_URL = "pglite://memory";

after(async () => {
  const { closePostgres } = await import("../db/driver-postgres");
  await closePostgres();
  for (const k of ["DB_DRIVER", "CORTEX_DATA_DIR", "DATABASE_URL"]) delete process.env[k];
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("une lecture rend ses lignes en tableaux : deux colonnes de même nom restent deux", async () => {
  const { authRun } = await import("../db/auth-store");
  const { runReadOnlySql } = await import("../lib/admin/sql-run");
  await authRun(`INSERT INTO users (id, email, created_at) VALUES ('u1', 'a@x.test', '2026-12-01 10:00:00')`);
  const r = await runReadOnlySql("SELECT u.id, s.id FROM users u CROSS JOIN (SELECT 'x' AS id) s");
  assert.equal(r.ok, true, r.ok ? "" : r.reason);
  if (!r.ok) return;
  assert.deepEqual(r.result.columns, ["id", "id"]);
  assert.deepEqual(r.result.rows, [["u1", "x"]]);
  assert.equal(r.result.dialect, "postgres");
});

test("le plan refuse une table hors du schéma public que le garde lexical ne connaît pas", async () => {
  const { authRun } = await import("../db/auth-store");
  const { runReadOnlySql } = await import("../lib/admin/sql-run");
  await authRun(`CREATE SCHEMA IF NOT EXISTS t_cours`);
  await authRun(`CREATE TABLE IF NOT EXISTS t_cours.jobs (id integer)`);
  const r = await runReadOnlySql("SELECT * FROM t_cours.jobs");
  assert.equal(r.ok, false);
  if (r.ok) return;
  assert.equal(r.stage, "plan");
  assert.match(r.reason, /« t_cours\.jobs »/);
});

test("la transaction de la console refuse d'écrire, même si une écriture lui arrivait", async () => {
  const { authReadOnly, authGet } = await import("../db/auth-store");
  await assert.rejects(authReadOnly(5000, (read) => read("UPDATE users SET email = 'pris@x.test'")), /read-only/);
  await assert.rejects(authReadOnly(5000, (read) => read("CREATE TABLE piege (a integer)")), /read-only/);
  assert.equal((await authGet<{ email: string }>(`SELECT email FROM users WHERE id = 'u1'`))?.email, "a@x.test");
});

test("une table cachée de Postgres est refusée avant même le plan", async () => {
  const { runReadOnlySql } = await import("../lib/admin/sql-run");
  const r = await runReadOnlySql("SELECT token_hash FROM oauth_tokens");
  assert.equal(r.ok, false);
  if (r.ok) return;
  assert.equal(r.stage, "guard");
});

test("chaque requête d'exemple passe les barrières et tourne sur ce dialecte", async () => {
  const { runReadOnlySql } = await import("../lib/admin/sql-run");
  const { sqlPresets } = await import("../lib/admin/sql-presets");
  for (const p of sqlPresets(Date.parse("2026-12-06T12:00:00Z"))) {
    const r = await runReadOnlySql(p.sql);
    assert.equal(r.ok, true, `${p.id} : ${r.ok ? "" : r.reason}`);
  }
});

test("le schéma ne liste que les tables exposées, avec leurs colonnes (Postgres)", async () => {
  const { readExposedSchema } = await import("../lib/admin/sql-run");
  const schema = await readExposedSchema();
  assert.ok(schema.find((t) => t.name === "llm_usage")?.columns.includes("cost_usd"));
  assert.equal(schema.some((t) => t.name === "accounts"), false);
});
