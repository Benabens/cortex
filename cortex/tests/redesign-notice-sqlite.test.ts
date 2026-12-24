/**
 * ANNONCE DU NOUVEAU DESIGN — le vrai démarrage, en SQLite : une base d'avant ce code (sans les
 * colonnes redesign_notice*) reçoit les colonnes en ajout seul, puis ses comptes sont marqués une
 * fois. Le démarrage suivant ne marque plus rien, même pour un compte inscrit entre les deux.
 */
import assert from "node:assert/strict";
import { before, test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-redesign-sqlite-"));
process.env.CORTEX_DATA_DIR = tmp;
process.env.DB_DRIVER = "sqlite";
delete process.env.DATABASE_URL;
process.env.AUTH_ENABLED = "1";
delete process.env.CORTEX_USER;

before(() => {
  // La base telle que l'ancien code la laisse : users sans les nouvelles colonnes, app_meta sans la clé.
  const db = new Database(path.join(tmp, "auth.db"));
  db.exec(`CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT UNIQUE, name TEXT, image TEXT, email_verified TEXT,
    created_at TEXT, intro_state TEXT)`);
  db.exec(`CREATE TABLE app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`);
  const add = db.prepare(`INSERT INTO users (id, email, name, intro_state) VALUES (?, ?, ?, ?)`);
  add.run("u-a", "a@example.test", "A", null);
  add.run("u-b", "b@example.test", "B", "completed");
  add.run("u-new", "new@example.test", "Intro en attente", "pending");
  db.close();
});

test("premier démarrage : colonnes ajoutées nullables, comptes existants marqués une fois", async () => {
  const { authAll, authGet } = await import("../db/auth-store");
  const rows = await authAll<{ id: string; redesign_notice: string | null }>(`SELECT id, redesign_notice FROM users ORDER BY id`);
  assert.deepEqual(rows.map((r) => [r.id, r.redesign_notice]), [["u-a", "pending"], ["u-b", "pending"], ["u-new", null]]);
  const cols = await authAll<{ name: string; notnull: number; dflt_value: string | null }>(`PRAGMA table_info(users)`);
  for (const name of ["redesign_notice", "redesign_notice_at"]) {
    const c = cols.find((x) => x.name === name);
    assert.ok(c, name);
    assert.equal(c.notnull, 0);
    assert.equal(c.dflt_value, null);
  }
  assert.ok(await authGet(`SELECT value FROM app_meta WHERE key = 'redesign_notice_marked'`));
});

test("un compte inscrit après, puis un nouveau démarrage : il ne voit rien", async () => {
  const { authRun, markRedesignNoticeOnce, authGet } = await import("../db/auth-store");
  await authRun(`INSERT INTO users (id, email, name, created_at) VALUES (?, ?, ?, ?)`, "u-later", "later@example.test", "Plus tard", new Date().toISOString());
  assert.equal(await markRedesignNoticeOnce(null), null);
  const row = await authGet<{ redesign_notice: string | null }>(`SELECT redesign_notice FROM users WHERE id = ?`, "u-later");
  assert.equal(row?.redesign_notice, null);
});
