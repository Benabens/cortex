/**
 * MIGRATIONS DU DÉMARRAGE (27/12/2026), sur un vrai Postgres. Avec un volume, leur durée est une
 * coupure du site : un schéma à jour ne joue plus aucune DDL (180 allers-retours par tenant avant) et
 * n'attend plus aucun verrou ; un schéma en retard est rattrapé, d'où qu'il vienne.
 * CORTEX_TEST_PG_URL : base DÉDIÉE (nom contenant « test »), vidée ici ; test sauté sinon.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import { after, before, test } from "node:test";

const URL_ = process.env.CORTEX_TEST_PG_URL ?? "";
const ENABLED = /\/[^/?]*test[^/?]*(\?|$)/i.test(URL_);
const skip = ENABLED ? false : "CORTEX_TEST_PG_URL absente (ou base sans « test » dans son nom)";
if (ENABLED) { process.env.DB_DRIVER = "postgres"; process.env.DATABASE_URL = URL_; }

import { runWithCourse } from "../db/client";
import { runWithUser, tenantSchema } from "../db/context";
import { q } from "../db/q";
import { TABLES } from "../db/tables";

type Sql = import("postgres").Sql;
let sql: Sql;
const A = tenantSchema("ua", "ml"), B = tenantSchema("ub", "ml");
const inTenant = <T,>(user: string, fn: () => Promise<T>) => runWithUser(user, () => runWithCourse("ml", fn));
async function migrate(): Promise<{ logs: string[]; ms: number }> {
  const logs: string[] = [];
  const t0 = Date.now();
  await (await import("../lib/tenant-migrations")).migrateTenants((m) => logs.push(m));
  return { logs, ms: Date.now() - t0 };
}
/** Schéma observable : colonnes (type, nullité, défaut) et index. */
async function shape(schema: string): Promise<string[]> {
  const cols = await sql.unsafe(`SELECT table_name || '.' || column_name || ' ' || data_type || ' ' || is_nullable || ' ' || coalesce(column_default, '') || ' ' || is_identity AS l FROM information_schema.columns WHERE table_schema = '${schema}'`);
  const idx = await sql.unsafe(`SELECT replace(indexdef, '${schema}.', '') AS l FROM pg_indexes WHERE schemaname = '${schema}'`);
  return [...cols, ...idx].map((r) => String(r.l)).sort();
}
async function wipe() {
  for (const s of await sql.unsafe(`SELECT nspname FROM pg_namespace WHERE nspname LIKE 't\\_%'`)) await sql.unsafe(`DROP SCHEMA "${s.nspname}" CASCADE`);
  await sql.unsafe(`DROP SCHEMA IF EXISTS public CASCADE`);
  await sql.unsafe(`CREATE SCHEMA public`);
}
/** Transaction laissée ouverte, comme celle d'un job de l'ancien conteneur. */
async function holdLock(statement: string): Promise<() => Promise<void>> {
  const c = await sql.reserve();
  await c.unsafe("BEGIN");
  try { await c.unsafe(statement); } catch (e) { await c.unsafe("ROLLBACK"); c.release(); throw e; }
  let released = false;
  return async () => { if (released) return; released = true; await c.unsafe("ROLLBACK"); c.release(); };
}

before(async () => {
  if (!ENABLED) return;
  delete process.env.CORTEX_USER;
  sql = (await import("postgres")).default(URL_, { max: 4, onnotice: () => {} });
  await wipe();
  const { ensureCoursesLoaded } = await import("../lib/courses");
  await ensureCoursesLoaded();
});
after(async () => {
  if (!ENABLED) return;
  await wipe();
  await sql.end();
  await (await import("../db/driver-postgres")).closePostgres();
  delete process.env.DB_DRIVER; delete process.env.DATABASE_URL;
});

test("base neuve : rien à migrer ; tenants à jour : aucune DDL, sans attendre les verrous en cours", { skip }, async () => {
  assert.match((await migrate()).logs.join("\n"), /aucun tenant enregistré/);
  for (const u of ["ua", "ub"]) await inTenant(u, async () => { for (const t of TABLES) await q.ensureTable(t.name); });
  const before = await shape(A);
  const release = await holdLock(`LOCK TABLE "${A}".items, "${A}".jobs, public.users, public.courses IN ROW EXCLUSIVE MODE`);
  try {
    const r = await migrate();
    assert.match(r.logs.join("\n"), /2 tenant\(s\), 2 déjà à jour, 0 rattrapé/);
    assert.ok(r.ms < 2_000, `${r.ms} ms`);
    // Le store global aussi : un process neuf (sa DDL de démarrage) n'attend pas la transaction.
    const code = await new Promise<number | null>((resolve) => {
      const c = spawn(process.execPath, ["--import", "tsx", "-e", `(async () => { const t = setTimeout(() => process.exit(3), 8000); const m = await import("./db/auth-store.ts"); await (m.authAll ?? m.default.authAll)("SELECT 1"); clearTimeout(t); process.exit(0); })();`], { cwd: path.join(__dirname, ".."), env: process.env, stdio: "inherit" });
      c.once("exit", resolve);
    });
    assert.equal(code, 0, "démarrage bloqué par une transaction ouverte");
  } finally { await release(); }
  assert.deepEqual(await shape(A), before);
});

test("tenant en retard (table, colonnes, index manquants) ou base restaurée : rattrapé, même schéma qu'un tenant neuf", { skip }, async () => {
  const fresh = (await shape(B)).map((l) => l.replaceAll(B, "S"));
  await sql.unsafe(`DROP TABLE "${A}".exercise_skips; ALTER TABLE "${A}".jobs DROP COLUMN credit_ref, DROP COLUMN step_json; ALTER TABLE "${A}".items DROP COLUMN text_norm; DROP INDEX "${A}".exercise_done_before_unique`);
  const r = await migrate();
  assert.match(r.logs.join("\n"), /migré : tenant ua × ml/);
  assert.match(r.logs.join("\n"), /1 déjà à jour, 1 rattrapé/);
  assert.deepEqual((await shape(A)).map((l) => l.replaceAll(A, "S")), fresh);
  // Restauration d'une vieille sauvegarde APRÈS un passage réussi : aucune empreinte ne la fait passer pour à jour.
  await sql.unsafe(`ALTER TABLE "${B}".jobs DROP COLUMN credit_ref`);
  assert.match((await migrate()).logs.join("\n"), /migré : tenant ub × ml/);
  // Registre restauré sans son schéma.
  await sql.unsafe(`DROP SCHEMA "${B}" CASCADE`);
  await migrate();
  assert.deepEqual((await shape(B)).map((l) => l.replaceAll(B, "S")), fresh);
});

test("nouvelle colonne dans db/tables.ts : ajoutée partout, comme q.ensureColumns", { skip }, async () => {
  const spec = TABLES.find((t) => t.name === "jobs")!;
  const added = [{ name: "zc_int", type: "int", nn: true, def: 7 }, { name: "zc_real", type: "real" }, { name: "zc_text", type: "text", nn: true, def: "'x'" }, { name: "zc_now", type: "text", def: "NOW" }] as const;
  spec.cols.push(...added);
  try {
    await inTenant("ub", () => q.ensureColumns("jobs", added.map((c) => c.name))); // la voie historique
    assert.match((await migrate()).logs.join("\n"), /1 déjà à jour, 1 rattrapé/);
    assert.deepEqual((await shape(A)).map((l) => l.replaceAll(A, "S")), (await shape(B)).map((l) => l.replaceAll(B, "S")));
  } finally {
    spec.cols.splice(-added.length);
    for (const s of [A, B]) await sql.unsafe(`ALTER TABLE "${s}".jobs ${added.map((c) => `DROP COLUMN IF EXISTS ${c.name}`).join(", ")}`);
  }
});

test("DDL réelle face à une transaction longue : les lectures ne font pas la queue plus de 3 s, puis elle passe", { skip }, async () => {
  await sql.unsafe(`ALTER TABLE "${A}".jobs DROP COLUMN credit_ref`);
  const release = await holdLock(`SELECT 1 FROM "${A}".jobs`);
  const timer = setTimeout(() => void release(), 4_500);
  const migration = migrate();
  await new Promise((r) => setTimeout(r, 300));
  const t0 = Date.now();
  await sql.unsafe(`SELECT count(*) FROM "${A}".jobs`);
  assert.ok(Date.now() - t0 < 3_500, `lecture bloquée ${Date.now() - t0} ms`);
  const r = await migration;
  clearTimeout(timer);
  await release();
  assert.ok(r.ms >= 3_000, "un premier essai a bien été refusé");
  assert.ok((await shape(A)).some((l) => l.startsWith("jobs.credit_ref ")));
});
