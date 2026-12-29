/**
 * authTx (sqlite) : si `BEGIN IMMEDIATE` lève (SQLITE_BUSY au-delà du busy_timeout : base verrouillée
 * par un autre process), la transaction ne s'ouvre jamais — mais le drapeau « transaction en cours »
 * ne doit pas rester posé, sinon toutes les écritures suivantes du process (authRun, authInsert,
 * authTx) attendent pour toujours.
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-authtx-begin-"));
process.env.CORTEX_DATA_DIR = tmp;
process.env.DB_DRIVER = "sqlite";

after(() => {
  for (const k of ["CORTEX_DATA_DIR", "DB_DRIVER"]) delete process.env[k];
  fs.rmSync(tmp, { recursive: true, force: true });
});

/** Rejette si `p` ne se règle pas dans `ms` (un test qui pend ne doit pas bloquer la suite). */
function borne<T>(p: Promise<T>, ms: number, quoi: string): Promise<T> {
  let timer: NodeJS.Timeout;
  const delai = new Promise<never>((_, rej) => {
    timer = setTimeout(() => rej(new Error(`${quoi} : pendu > ${ms} ms`)), ms);
  });
  return Promise.race([p, delai]).finally(() => clearTimeout(timer));
}

test("BEGIN IMMEDIATE qui échoue : authTx rejette, et les écritures suivantes aboutissent", async () => {
  const { authTx, authRun, authAll } = await import("../db/auth-store");
  await authAll("SELECT 1 AS x"); // ouvre la connexion et applique le DDL avant de piéger exec

  // Simule SQLITE_BUSY sur le premier BEGIN IMMEDIATE seulement (comme un autre process qui tient le verrou).
  const Database = createRequire(import.meta.url)("better-sqlite3") as { prototype: { exec: (sql: string) => unknown } };
  const execOrigine = Database.prototype.exec;
  let echecs = 0;
  Database.prototype.exec = function (this: unknown, sql: string) {
    if (sql === "BEGIN IMMEDIATE" && echecs === 0) {
      echecs++;
      throw Object.assign(new Error("database is locked"), { code: "SQLITE_BUSY" });
    }
    return execOrigine.call(this, sql);
  };
  try {
    await assert.rejects(
      borne(authTx(async () => "jamais"), 2000, "authTx"),
      /database is locked/,
    );
    assert.equal(echecs, 1);

    // La suite ne doit pas rester suspendue derrière un « transaction ouverte » fantôme.
    await borne(authRun("CREATE TABLE IF NOT EXISTS t_begin (v INTEGER)"), 2000, "authRun après échec du BEGIN");
    await borne(authRun("INSERT INTO t_begin (v) VALUES (?)", 1), 2000, "authRun après échec du BEGIN");
    const out = await borne(
      authTx(async (tx) => {
        await tx.run("INSERT INTO t_begin (v) VALUES (?)", 2);
        return (await tx.all<{ v: number }>("SELECT v FROM t_begin ORDER BY v")).map((r) => r.v);
      }),
      2000,
      "authTx après échec du BEGIN",
    );
    assert.deepEqual(out, [1, 2]);
  } finally {
    Database.prototype.exec = execOrigine;
  }
});
