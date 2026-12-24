/**
 * ANNONCE DU NOUVEAU DESIGN EN VRAI POSTGRES — la prod. Plusieurs conteneurs peuvent démarrer ensemble :
 * le marquage `pending` réclame sa clé dans app_meta et marque dans UNE instruction ; sur de vraies
 * connexions concurrentes, un seul marquage gagne, les autres ne touchent à rien. PGlite (une seule
 * connexion) ne prouve pas cette concurrence. Les colonnes sont en ajout seul : nullables, sans défaut.
 *
 * Base réelle requise : CORTEX_TEST_PG_URL (nom contenant « test »), sinon sauté ;
 * base DÉDIÉE créée puis supprimée. Aucun appel au modèle.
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
const DB = `cortextest_redesign_${process.pid}`;
const DB_URL = (() => { try { const u = new URL(BASE_URL); u.pathname = `/${DB}`; return u.toString(); } catch { return ""; } })();
const DATA_DIR = ENABLED ? fs.mkdtempSync(path.join(os.tmpdir(), "cortex-redesign-pg-")) : "";
if (ENABLED) Object.assign(process.env, {
  CORTEX_DATA_DIR: DATA_DIR, DB_DRIVER: "postgres", DATABASE_URL: DB_URL, AUTH_ENABLED: "1",
  LLM_PROVIDER: "claude-code", CORTEX_CLAUDE_BIN: "/usr/bin/false",
});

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
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

test("Postgres : colonnes en ajout seul, un seul marquage sur des connexions concurrentes, rien après une inscription", { skip }, async () => {
  const { authAll, authGet, authRun, markRedesignNoticeOnce } = await import("../db/auth-store");
  const { REDESIGN_NOTICE_MARK_KEY } = await import("../lib/onboarding/redesign-notice-config");
  const { cortexAdapter } = await import("../lib/auth");

  // Le premier accès monte le schéma (et réserve la clé sur une base sans compte : rien à marquer).
  await authGet(`SELECT 1 AS one`);
  const cols = await authAll<{ column_name: string; is_nullable: string; column_default: string | null; data_type: string }>(
    `SELECT column_name, is_nullable, column_default, data_type FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'users' AND column_name IN ('redesign_notice', 'redesign_notice_at')
      ORDER BY column_name`,
  );
  assert.deepEqual(cols.map((c) => [c.column_name, c.is_nullable, c.column_default, c.data_type]), [
    ["redesign_notice", "YES", null, "text"],
    ["redesign_notice_at", "YES", null, "text"],
  ]);

  // Une base d'avant ce code : des comptes, pas encore de clé.
  for (const [id, intro] of [["u-a", null], ["u-b", null], ["u-c", null], ["u-intro", "pending"]] as const) {
    await authRun(`INSERT INTO users (id, email, name, intro_state) VALUES (?, ?, ?, ?)`, id, `${id}@example.test`, id, intro);
  }
  await authRun(`DELETE FROM app_meta WHERE key = ?`, REDESIGN_NOTICE_MARK_KEY);

  // Cinq démarrages simultanés (cinq conteneurs) : un seul marque, les autres voient la clé prise.
  const results = await Promise.all(Array.from({ length: 5 }, () => markRedesignNoticeOnce(null)));
  assert.deepEqual(results.filter((r) => r !== null), [3], `un seul gagnant attendu : ${JSON.stringify(results)}`);
  const marked = await authAll<{ id: string; redesign_notice: string | null }>(`SELECT id, redesign_notice FROM users ORDER BY id`);
  assert.deepEqual(marked.map((r) => [r.id, r.redesign_notice]), [
    ["u-a", "pending"], ["u-b", "pending"], ["u-c", "pending"], ["u-intro", null],
  ]);

  // Une inscription, puis un redémarrage : le nouveau compte ne voit jamais l'annonce.
  const fresh = await cortexAdapter().createUser!({ id: "", email: "lea@example.test", name: "Léa", image: null, emailVerified: null });
  assert.equal(await markRedesignNoticeOnce(null), null);
  assert.equal((await authGet<{ redesign_notice: string | null }>(`SELECT redesign_notice FROM users WHERE id = ?`, fresh.id))?.redesign_notice, null);
});
