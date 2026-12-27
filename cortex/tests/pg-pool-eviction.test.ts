/**
 * ÉVICTION D'UN POOL DE TENANT EN COURS D'USAGE, SUR UN VRAI POSTGRES — CI locale du 27/12/2026 :
 * l'e2e échouait sur « write CONNECTION_ENDED » (POST /api/courses rendait un 500 vide). Au-delà de
 * PG_MAX_TENANT_POOLS pools, le plus ancien était fermé (`end()`) alors qu'une requête le tenait
 * encore : l'amorce d'un cours neuf, ou une transaction ouverte, pendant que d'autres cours étaient
 * touchés (autres requêtes, worker). Sous charge, l'amorce dure : la fenêtre s'ouvre.
 * PGlite n'a qu'une connexion et aucun pool : seul un vrai Postgres le montre.
 *
 * Base réelle requise : CORTEX_TEST_PG_URL (nom contenant « test »), sinon sauté. Une base DÉDIÉE est
 * créée pour ce fichier puis supprimée.
 */
import assert from "node:assert/strict";
import { after, before, test } from "node:test";

const BASE_URL = process.env.CORTEX_TEST_PG_URL ?? "";
const baseDb = (() => { try { return new URL(BASE_URL).pathname.replace(/^\//, ""); } catch { return ""; } })();
const ENABLED = !!BASE_URL && /test/i.test(baseDb);
const skip = ENABLED ? false : "CORTEX_TEST_PG_URL absente (ou base sans « test » dans son nom)";
const DB = `cortextest_eviction_${process.pid}`;
const DB_URL = (() => { try { const u = new URL(BASE_URL); u.pathname = `/${DB}`; return u.toString(); } catch { return ""; } })();
const ENV: Record<string, string> = { DB_DRIVER: "postgres", DATABASE_URL: DB_URL, PG_MAX_TENANT_POOLS: "2", PG_POOL_MAX: "2" };

async function admin<T>(fn: (sql: import("postgres").Sql) => Promise<T>): Promise<T> {
  const postgres = (await import("postgres")).default;
  const sql = postgres(BASE_URL, { max: 1, onnotice: () => {} });
  try { return await fn(sql); } finally { await sql.end(); }
}

before(async () => {
  if (!ENABLED) return;
  delete process.env.CORTEX_USER;
  Object.assign(process.env, ENV);
  await admin((sql) => sql.unsafe(`CREATE DATABASE "${DB}"`));
});

after(async () => {
  if (!ENABLED) return;
  const { closePostgres } = await import("../db/driver-postgres");
  await closePostgres();
  await admin((sql) => sql.unsafe(`DROP DATABASE IF EXISTS "${DB}" WITH (FORCE)`));
  for (const k of Object.keys(ENV)) delete process.env[k];
});

const inCourse = async <T,>(course: string, fn: () => Promise<T>): Promise<T> => {
  const { runWithUser } = await import("../db/context");
  const { runWithCourse } = await import("../db/client");
  return runWithUser("eviction", () => runWithCourse(course, fn));
};
const one = async (course: string) => {
  const { q } = await import("../db/q");
  return inCourse(course, () => q.get<{ n: number }>("SELECT 1 AS n"));
};

test("cours neufs amorcés ensemble, plus nombreux que les pools : aucun pool fermé sous une amorce", { skip }, async () => {
  await one("premier"); // registre public.tenants créé, comme en prod dès le premier cours
  const courses = ["neuf-a", "neuf-b", "neuf-c", "neuf-d", "neuf-e"];
  const rows = await Promise.all(courses.map(one));
  assert.deepEqual(rows.map((r) => r?.n), courses.map(() => 1));
});

test("transaction ouverte dans un cours pendant que deux autres sont touchés : elle va au bout", { skip }, async () => {
  const { q } = await import("../db/q");
  for (const c of ["tx-a", "tx-b", "tx-c"]) await one(c); // schémas amorcés : seule l'éviction joue
  let touched = () => {};
  const othersDone = new Promise<void>((r) => { touched = r; });
  let opened = () => {};
  const txOpen = new Promise<void>((r) => { opened = r; });
  const inTx = inCourse("tx-a", () => q.tx(async () => {
    await q.get("SELECT 1");
    opened();
    await othersDone; // « tx-b » et « tx-c » ont ouvert leurs pools : celui de « tx-a » est le plus ancien
    return q.get<{ n: number }>("SELECT 2 AS n");
  }));
  await txOpen;
  await one("tx-b");
  await one("tx-c");
  touched();
  assert.equal((await inTx)?.n, 2);
});
