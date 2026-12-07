/** Console « Données » sur le store SQLite réel : lecture bornée, tables cachées à l'exécution, connexion en lecture seule. */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-sql-run-"));
process.env.CORTEX_DATA_DIR = tmp; // AVANT tout import de la base
process.env.DB_DRIVER = "sqlite";

after(() => {
  for (const k of ["DB_DRIVER", "CORTEX_DATA_DIR"]) delete process.env[k];
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("une lecture rend ses colonnes et ses lignes, dans l'ordre demandé", async () => {
  const { authRun } = await import("../db/auth-store");
  const { runReadOnlySql } = await import("../lib/admin/sql-run");
  await authRun(`INSERT INTO users (id, email, created_at) VALUES ('u1', 'a@x.test', '2026-12-01 10:00:00'), ('u2', 'b@x.test', '2026-12-02 10:00:00')`);
  const r = await runReadOnlySql("SELECT email, substr(created_at, 1, 10) AS jour FROM users ORDER BY created_at DESC;");
  assert.equal(r.ok, true, r.ok ? "" : r.reason);
  if (!r.ok) return;
  assert.deepEqual(r.result.columns, ["email", "jour"]);
  assert.deepEqual(r.result.rows, [["b@x.test", "2026-12-02"], ["a@x.test", "2026-12-01"]]);
  assert.equal(r.result.truncated, false);
  assert.equal(r.result.dialect, "sqlite");
});

test("au-delà de 500 lignes, la réponse s'arrête et le dit", async () => {
  const { runReadOnlySql, MAX_ROWS } = await import("../lib/admin/sql-run");
  const r = await runReadOnlySql("WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 600) SELECT i FROM n");
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.equal(r.result.rows.length, MAX_ROWS);
  assert.equal(r.result.truncated, true);
});

test("une table que la console n'expose pas est refusée, même créée après coup", async () => {
  const { authRun } = await import("../db/auth-store");
  const { runReadOnlySql } = await import("../lib/admin/sql-run");
  await authRun(`CREATE TABLE IF NOT EXISTS nouvelle_table (secret TEXT)`);
  const r = await runReadOnlySql("SELECT secret FROM nouvelle_table");
  assert.equal(r.ok, false);
  if (r.ok) return;
  assert.equal(r.stage, "guard");
  assert.match(r.reason, /« nouvelle_table » n'est pas exposée/);
  const tokens = await runReadOnlySql("SELECT access_token FROM accounts");
  assert.equal(tokens.ok, false);
});

test("l'erreur de la base est rendue telle quelle, sans rien casser", async () => {
  const { runReadOnlySql } = await import("../lib/admin/sql-run");
  const r = await runReadOnlySql("SELECT colonne_inconnue FROM users");
  assert.equal(r.ok, false);
  if (r.ok) return;
  assert.equal(r.stage, "database");
  assert.match(r.reason, /colonne_inconnue/);
});

test("les cellules restent lisibles : binaire nommé, texte long coupé", async () => {
  const { runReadOnlySql } = await import("../lib/admin/sql-run");
  const r = await runReadOnlySql("SELECT zeroblob(4) AS b, printf('%.2000c', 'x') AS long, 1.5 AS n, NULL AS vide");
  assert.equal(r.ok, true, r.ok ? "" : r.reason);
  if (!r.ok) return;
  const [b, long, n, vide] = r.result.rows[0];
  assert.equal(b, "<binaire, 4 octets>");
  assert.equal(typeof long === "string" && long.length <= 1001 && long.endsWith("…"), true);
  assert.equal(n, 1.5);
  assert.equal(vide, null);
});

test("la connexion de la console refuse d'écrire, même si une écriture lui arrivait", async () => {
  const { authReadOnly } = await import("../db/auth-store");
  await assert.rejects(authReadOnly(5000, (read) => read("DELETE FROM users")));
  await assert.rejects(authReadOnly(5000, (read) => read("CREATE TABLE x (a INTEGER)")));
});

test("chaque requête d'exemple passe les barrières et tourne sur ce dialecte", async () => {
  const { runReadOnlySql } = await import("../lib/admin/sql-run");
  const { sqlPresets } = await import("../lib/admin/sql-presets");
  for (const p of sqlPresets(Date.parse("2026-12-06T12:00:00Z"))) {
    const r = await runReadOnlySql(p.sql);
    assert.equal(r.ok, true, `${p.id} : ${r.ok ? "" : r.reason}`);
  }
});

test("le schéma ne liste que les tables exposées, avec leurs colonnes", async () => {
  const { readExposedSchema } = await import("../lib/admin/sql-run");
  const schema = await readExposedSchema();
  const users = schema.find((t) => t.name === "users");
  assert.ok(users?.columns.includes("email"));
  assert.equal(schema.some((t) => t.name === "accounts" || t.name === "oauth_tokens" || t.name === "nouvelle_table"), false);
});

test("un résultat trop lourd est coupé à ses premières lignes et le dit", async () => {
  const { runReadOnlySql } = await import("../lib/admin/sql-run");
  // 400 lignes de 10 cellules de 1 000 caractères : 4 M caractères, au-delà des 2 M permis.
  const cols = Array.from({ length: 10 }, (_, i) => `printf('%.1000c', 'x') AS c${i}`).join(", ");
  const r = await runReadOnlySql(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 400) SELECT ${cols} FROM n`);
  assert.equal(r.ok, true, r.ok ? "" : r.reason);
  if (!r.ok) return;
  assert.equal(r.result.truncated, true);
  assert.equal(r.result.rows.length, 200);
});
