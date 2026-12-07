/**
 * DÉDOUBLONNAGE DES ÉCHECS DE JOB EN VRAI POSTGRES — la prod : la clé (job, nature, code) est
 * réclamée dans app_meta (lib/claim-once), et l'oubli des clés passées (forgetClaims) compare
 * préfixe et dates en SQL. sqlite seul ne prouve pas ce SQL.
 *
 * Base réelle requise : CORTEX_TEST_PG_URL (nom contenant « test »), sinon sauté ;
 * base DÉDIÉE créée puis supprimée. Transport Sentry factice, aucun appel au modèle.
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
const DB = `cortextest_failrep_${process.pid}`;
const DB_URL = (() => { try { const u = new URL(BASE_URL); u.pathname = `/${DB}`; return u.toString(); } catch { return ""; } })();
const DATA_DIR = ENABLED ? fs.mkdtempSync(path.join(os.tmpdir(), "cortex-failrep-pg-")) : "";
if (ENABLED) Object.assign(process.env, {
  CORTEX_DATA_DIR: DATA_DIR, DB_DRIVER: "postgres", DATABASE_URL: DB_URL,
  AUTH_ENABLED: "1", SENTRY_DSN: "https://exemple@o0.ingest.sentry.io/1",
  LLM_PROVIDER: "claude-code", CORTEX_CLAUDE_BIN: "/usr/bin/false",
});

const STUDENT = "etudiant.fictif@exemple.test";
const captured: { tags: Record<string, string> }[] = [];

async function admin<T>(fn: (sql: import("postgres").Sql) => Promise<T>): Promise<T> {
  const postgres = (await import("postgres")).default;
  const sql = postgres(BASE_URL, { max: 1, onnotice: () => {} });
  try { return await fn(sql); } finally { await sql.end(); }
}

before(async () => {
  if (!ENABLED) return;
  delete process.env.CORTEX_USER;
  await admin((sql) => sql.unsafe(`CREATE DATABASE "${DB}"`));
  const { initErrorTracking } = await import("../lib/observability");
  await initErrorTracking({
    load: async () => ({
      init: () => {},
      captureException: (_e: unknown, hint?: { tags?: Record<string, string> }) => { captured.push({ tags: hint?.tags ?? {} }); },
      flush: async () => true,
    }),
  });
  const { ensureCoursesLoaded } = await import("../lib/courses");
  await ensureCoursesLoaded();
});

after(async () => {
  if (!ENABLED) return;
  const { resetErrorTrackingForTests } = await import("../lib/observability");
  resetErrorTrackingForTests();
  const { closePostgres } = await import("../db/driver-postgres");
  await closePostgres();
  await admin((sql) => sql.unsafe(`DROP DATABASE IF EXISTS "${DB}" WITH (FORCE)`));
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

test("Postgres : la même panne d'un job ne part qu'une fois, la clé ne porte rien en clair, et s'oublie passé un jour", { skip }, async () => {
  const { reportFailure } = await import("../lib/failure-report");
  const { flushErrorTracking, resetErrorTrackingThrottleForTests } = await import("../lib/observability");
  const { authAll, authRun } = await import("../db/auth-store");
  const { runWithUser } = await import("../db/context");
  const { runWithCourse } = await import("../db/client");
  const report = (jobId: number, code: string) => runWithUser(STUDENT, () => runWithCourse("algo", () =>
    reportFailure({ failure: "generation_degraded", level: "warning", code, jobId })));

  await Promise.all([report(41, "qcm_distractors"), report(41, "qcm_distractors"), report(41, "qcm_final_review")]);
  // Un autre process (mémoire vide) : seule la base le retient.
  resetErrorTrackingThrottleForTests();
  await report(41, "qcm_distractors");
  await flushErrorTracking();
  assert.deepEqual(captured.map((c) => c.tags.error_code).sort(), ["qcm_distractors", "qcm_final_review"]);

  const keys = (await authAll<{ key: string }>(`SELECT key FROM app_meta WHERE key LIKE 'failure-report:%'`)).map((r) => r.key);
  assert.equal(keys.length, 2, JSON.stringify(keys));
  for (const k of keys) assert.ok(!k.includes(STUDENT) && !k.includes("algo") && !k.includes(":41:"), k);

  // Envoyée il y a deux jours, une clé voisine qu'un LIKE « failure_report » emporterait, et une réclamation abandonnée.
  const old = new Date(Date.now() - 2 * 86_400_000).toISOString();
  await authRun(`UPDATE app_meta SET value = ? WHERE key LIKE 'failure-report:%'`, `sent ${old}`);
  await authRun(`INSERT INTO app_meta (key, value) VALUES (?, ?)`, "failureXreport:voisine", `sent ${old}`);
  await authRun(`INSERT INTO app_meta (key, value) VALUES (?, ?)`, "failure-report:abandonnee", `${old} chaine jeton`);
  resetErrorTrackingThrottleForTests();
  captured.length = 0;
  await report(41, "qcm_distractors");
  await flushErrorTracking();
  assert.equal(captured.length, 1, "passé un jour, la clé est libre");
  const left = (await authAll<{ key: string }>(`SELECT key FROM app_meta WHERE key LIKE 'failure%'`)).map((r) => r.key);
  assert.ok(left.includes("failureXreport:voisine"), "le préfixe est comparé tel quel");
  assert.ok(!left.includes("failure-report:abandonnee"), "une réclamation abandonnée depuis plus d'un jour est oubliée");
  assert.equal(left.filter((k) => k.startsWith("failure-report:")).length, 1, JSON.stringify(left));
});
