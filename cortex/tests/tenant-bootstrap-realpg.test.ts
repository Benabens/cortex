/**
 * PREMIER ACCÈS À UN TENANT (27/12/2026), vrai Postgres, vrais process. Chaque process (serveur,
 * worker) rejouait toute la DDL du tenant, dont des CREATE INDEX IF NOT EXISTS qui attendent sans
 * délai la moindre écriture longue de l'ancien conteneur, toutes les écritures suivantes derrière eux.
 * CORTEX_TEST_PG_URL : base DÉDIÉE (nom contenant « test »), vidée ici ; test sauté sinon.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import { after, before, test } from "node:test";
import { tenantSchema } from "../db/context";

const URL_ = process.env.CORTEX_TEST_PG_URL ?? "";
const ENABLED = /\/[^/?]*test[^/?]*(\?|$)/i.test(URL_);
const skip = ENABLED ? false : "CORTEX_TEST_PG_URL absente (ou base sans « test » dans son nom)";

let sql: import("postgres").Sql;
const A = tenantSchema("ua", "ml"), N = tenantSchema("neuf", "ml");

async function wipe() {
  for (const s of await sql.unsafe(`SELECT nspname FROM pg_namespace WHERE nspname LIKE 't\\_%'`)) await sql.unsafe(`DROP SCHEMA "${s.nspname}" CASCADE`);
  await sql.unsafe(`DROP SCHEMA IF EXISTS public CASCADE`);
  await sql.unsafe(`CREATE SCHEMA public`);
}
/** Un process neuf : premier accès au tenant, puis les ensureTable de toutes les tables. Rend sa durée (12 s au plus). */
function firstAccess(user: string): Promise<{ code: number | null; ms: number }> {
  const child = spawn(process.execPath, ["--import", "tsx", "-e", `
    (async () => {
      const load = async (p) => { const m = await import(p); return { ...m.default, ...m }; }; // Node 22 : exports sous default
      const { runWithCourse } = await load("./db/client.ts"); const { runWithUser } = await load("./db/context.ts");
      const { q } = await load("./db/q.ts"); const { TABLES } = await load("./db/tables.ts");
      await (await load("./lib/courses.ts")).ensureCoursesLoaded();
      const t0 = Date.now();
      setTimeout(() => process.exit(3), 12000);
      await runWithUser("${user}", () => runWithCourse("ml", async () => {
        await q.get("SELECT count(credit_ref) n FROM jobs");
        for (const t of TABLES) await q.ensureTable(t.name);
      }));
      console.log("MS " + (Date.now() - t0)); process.exit(0);
    })().catch((e) => { console.error(e); process.exit(1); });`],
  { cwd: path.join(__dirname, ".."), env: { ...process.env, DB_DRIVER: "postgres", DATABASE_URL: URL_ }, stdio: ["ignore", "pipe", "inherit"] });
  let out = "";
  child.stdout.on("data", (d) => { out += d; });
  return new Promise((r) => child.once("exit", (code) => r({ code, ms: Number(/MS (\d+)/.exec(out)?.[1] ?? NaN) })));
}
async function shape(schema: string): Promise<string[]> {
  const cols = await sql.unsafe(`SELECT table_name || '.' || column_name || ' ' || data_type || ' ' || is_nullable || ' ' || coalesce(column_default, '') AS l FROM information_schema.columns WHERE table_schema = '${schema}'`);
  const idx = await sql.unsafe(`SELECT indexdef AS l FROM pg_indexes WHERE schemaname = '${schema}'`);
  return [...cols, ...idx].map((r) => String(r.l).replaceAll(schema, "S")).sort();
}
async function holdLock(statement: string): Promise<() => Promise<void>> {
  const c = await sql.reserve();
  await c.unsafe("BEGIN");
  try { await c.unsafe(statement); } catch (e) { await c.unsafe("ROLLBACK"); c.release(); throw e; }
  let released = false;
  return async () => { if (released) return; released = true; await c.unsafe("ROLLBACK"); c.release(); };
}

before(async () => {
  if (!ENABLED) return;
  sql = (await import("postgres")).default(URL_, { max: 4, onnotice: () => {} });
  await wipe();
  assert.equal((await firstAccess("ua")).code, 0);
});
after(async () => { if (ENABLED) { await wipe(); await sql.end(); } });

test("tenant à jour : un process neuf n'attend pas une écriture longue de l'ancien conteneur", { skip }, async () => {
  const release = await holdLock(`LOCK TABLE "${A}".items, "${A}".exercise_skips, "${A}".jobs IN ROW EXCLUSIVE MODE`);
  try {
    const r = await firstAccess("ua");
    assert.equal(r.code, 0, "premier accès bloqué derrière la transaction ouverte");
    assert.ok(r.ms < 2_500, `${r.ms} ms`);
  } finally { await release(); }
});

test("tenant neuf : quatre process à la fois, un seul schéma complet et une ligne de registre", { skip }, async () => {
  const rs = await Promise.all([1, 2, 3, 4].map(() => firstAccess("neuf")));
  assert.deepEqual(rs.map((r) => r.code), [0, 0, 0, 0]);
  assert.deepEqual(await shape(N), await shape(A));
  assert.equal((await sql.unsafe(`SELECT 1 FROM public.tenants WHERE user_id = 'neuf'`)).length, 1);
});

test("tenant en retard : rattrapé au premier accès ; face à une transaction longue, les autres n'attendent pas plus de 3 s", { skip }, async () => {
  const full = await shape(A);
  await sql.unsafe(`ALTER TABLE "${A}".jobs DROP COLUMN credit_ref; DROP TABLE "${A}".exercise_skips; DROP INDEX "${A}".items_search_idx`);
  const release = await holdLock(`LOCK TABLE "${A}".items, "${A}".jobs IN ROW EXCLUSIVE MODE`);
  const timer = setTimeout(() => void release(), 6_000);
  const access = firstAccess("ua");
  let worst = 0, done = false;
  void access.then(() => { done = true; });
  while (!done) {
    const t0 = Date.now();
    await sql.unsafe(`INSERT INTO "${A}".jobs (type) VALUES ('sonde')`);
    worst = Math.max(worst, Date.now() - t0);
    await new Promise((r) => setTimeout(r, 50));
  }
  clearTimeout(timer);
  await release();
  assert.equal((await access).code, 0);
  assert.ok(worst < 3_500, `écriture bloquée ${worst} ms`);
  assert.deepEqual(await shape(A), full);
});
