/**
 * DÉPOSER UNE ANNALE DÈS L'OUVERTURE D'UN COURS NEUF, EN VRAI POSTGRES — 14/12/2026 : les requêtes
 * simultanées d'un cours neuf rejouaient chacune toute la DDL du tenant. La dernière (GET /api/sources)
 * attendait dans Postgres le verrou du dépôt (POST /api/refs/upload) déjà en transaction, et le dépôt
 * attendait dans Node le `ensureTable("exam_refs")` de cette même requête : une attente sur deux étant
 * hors de Postgres, il ne voyait aucun interblocage et les deux requêtes ne répondaient jamais.
 * PGlite (une seule connexion) ne le montre pas.
 *
 * Base réelle requise : CORTEX_TEST_PG_URL (nom contenant « test »), sinon sauté ; base DÉDIÉE
 * créée puis supprimée.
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
const DB = `cortextest_coursneuf_${process.pid}`;
const DB_URL = (() => { try { const u = new URL(BASE_URL); u.pathname = `/${DB}`; return u.toString(); } catch { return ""; } })();
const DATA_DIR = ENABLED ? fs.mkdtempSync(path.join(os.tmpdir(), "cortex-coursneuf-pg-")) : "";
const ENV: Record<string, string> = { CORTEX_DATA_DIR: DATA_DIR, DB_DRIVER: "postgres", DATABASE_URL: DB_URL, PG_POOL_MAX: "8" };
if (ENABLED) Object.assign(process.env, ENV);

async function admin<T>(url: string, fn: (sql: import("postgres").Sql) => Promise<T>): Promise<T> {
  const postgres = (await import("postgres")).default;
  const sql = postgres(url, { max: 1, onnotice: () => {} });
  try { return await fn(sql); } finally { await sql.end(); }
}

/** Un blocage ne finit jamais : au-delà de ce délai (une exécution saine prend < 1 s), c'en est un. */
async function orBlocked(work: Promise<unknown>): Promise<"fini" | "bloqué"> {
  work.catch(() => {}); // bloqué : rejeté plus tard, à la fermeture des pools
  let timer: NodeJS.Timeout | undefined;
  const blocked = new Promise<"bloqué">((r) => { timer = setTimeout(() => r("bloqué"), 5000); });
  try { return await Promise.race([work.then(() => "fini" as const), blocked]); } finally { clearTimeout(timer); }
}

async function inCourse<T>(course: string, fn: () => Promise<T>): Promise<T> {
  const { runWithUser } = await import("../db/context");
  const { runWithCourse } = await import("../db/client");
  return runWithUser("neuf", () => runWithCourse(course, fn));
}

before(async () => {
  if (!ENABLED) return;
  delete process.env.CORTEX_USER;
  await admin(BASE_URL, (sql) => sql.unsafe(`CREATE DATABASE "${DB}"`));
});

after(async () => {
  if (!ENABLED) return;
  const { closePostgres } = await import("../db/driver-postgres");
  await closePostgres();
  await admin(BASE_URL, (sql) => sql.unsafe(`DROP DATABASE IF EXISTS "${DB}" WITH (FORCE)`));
  for (const k of Object.keys(ENV)) delete process.env[k];
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

test("cours neuf : une annale déposée dès la première réponse n'attend pas les autres requêtes de la page", { skip }, async () => {
  const { q } = await import("../db/q");
  const { listExamSources, writeRef } = await import("../lib/sources");
  await inCourse("ouverture", async () => {
    // Ouverture de /sources : trois GET /api/jobs, puis GET /api/sources.
    const jobs = [0, 1, 2].map(() => q.all(`SELECT id FROM jobs`));
    const sources = listExamSources();
    await Promise.race(jobs);
    const deposit = q.tx(() => writeRef({ relPath: "refs/final-2025.pdf", title: "Final 2025", pages: ["Exercice 1. Calculer."] }));
    assert.equal(await orBlocked(Promise.all([...jobs, sources, deposit])), "fini");
    assert.deepEqual((await listExamSources()).map((s) => s.path), ["refs/final-2025.pdf"]);
  });
});

test("amorce en échec : tous les appels simultanés la voient, le suivant réessaie et réussit", { skip }, async () => {
  const { q } = await import("../db/q");
  const { resolveTenantSchema } = await import("../db/driver-postgres");
  await inCourse("amorce-ratee", async () => {
    const schema = await resolveTenantSchema("neuf", "amorce-ratee");
    // Une vue « items » fait échouer la création de l'index de recherche, donc toute l'amorce.
    await admin(DB_URL, (sql) => sql.unsafe(`CREATE SCHEMA "${schema}"; CREATE VIEW "${schema}".items AS SELECT 1 AS id`));
    const results = await Promise.allSettled([0, 1, 2].map(() => q.all(`SELECT id FROM jobs`)));
    assert.deepEqual(results.map((r) => r.status), ["rejected", "rejected", "rejected"]);
    await admin(DB_URL, (sql) => sql.unsafe(`DROP VIEW "${schema}".items`));
    assert.equal((await q.all(`SELECT id FROM jobs`)).length, 0);
  });
});

test("cours supprimé puis rouvert sous le même identifiant : le schéma est recréé", { skip }, async () => {
  const { q } = await import("../db/q");
  const { forgetTenant, resolveTenantSchema } = await import("../db/driver-postgres");
  await inCourse("supprime", async () => {
    await q.run(`INSERT INTO sources (type, title, path) VALUES (?, ?, ?)`, "final", "A", "refs/a.pdf");
    const schema = await resolveTenantSchema("neuf", "supprime");
    await admin(DB_URL, (sql) => sql.unsafe(`DROP SCHEMA "${schema}" CASCADE`));
    forgetTenant("neuf", "supprime");
    assert.equal((await q.all(`SELECT id FROM sources`)).length, 0);
  });
});

/** Lance `ensure` hors d'une transaction qui a écrit dans schedule (il attend son verrou), puis dedans. */
async function ensureOutsideThenInside(ensure: () => Promise<void>): Promise<"fini" | "bloqué"> {
  const { q } = await import("../db/q");
  let open!: () => void;
  const opened = new Promise<void>((r) => { open = r; });
  const outside = opened.then(ensure);
  const inside = q.tx(async () => {
    await q.run(`INSERT INTO schedule (concept, next_due_at) VALUES (?, NULL)`, "intégrales");
    open();
    await new Promise((r) => setImmediate(r));
    await ensure();
  });
  return orBlocked(Promise.all([outside, inside]));
}

test("une transaction n'attend jamais un ensureTable lancé hors d'elle", { skip }, async () => {
  const { q } = await import("../db/q");
  await inCourse("hors-transaction", async () => {
    await q.all(`SELECT id FROM jobs`); // tenant amorcé : seul ensureTable est en jeu
    assert.equal(await ensureOutsideThenInside(() => q.ensureTable("schedule")), "fini");
    assert.equal((await q.all(`SELECT concept FROM schedule`)).length, 1);
  });
});

test("une transaction n'attend jamais un ensureColumns lancé hors d'elle", { skip }, async () => {
  const { q } = await import("../db/q");
  await inCourse("colonne-manquante", async () => {
    await q.exec(`ALTER TABLE schedule DROP COLUMN ease`); // cours d'avant l'ajout de la colonne
    assert.equal(await ensureOutsideThenInside(() => q.ensureColumns("schedule", ["ease"])), "fini");
    assert.equal((await q.columns("schedule")).filter((c) => c === "ease").length, 1);
  });
});
