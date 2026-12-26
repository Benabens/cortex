/**
 * CACHE D'EXTRACTION : étanche entre comptes, effacé avec le cours et avec le compte (chantier
 * extraction-cache, 21/12/2026). Deux comptes déposent le MÊME PDF : chacun a son entrée, l'extraction
 * du second n'est pas évitée par le cache du premier (un cache partagé révélerait qu'un autre compte a
 * déjà ce contenu). Seams : lib/extraction-cache.extractPdfPages, course-deletion.deleteCourseWithData,
 * account-deletion.deleteAccount.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { tinyPdf } from "./helpers/tiny-pdf";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-extraction-suppr-"));
process.env.CORTEX_DATA_DIR = tmp;
process.env.DB_DRIVER = "postgres";
process.env.DATABASE_URL = "pglite://memory";
process.env.AUTH_ENABLED = "1";
delete process.env.CORTEX_USER;
delete process.env.CORTEX_OWNER_EMAIL;
delete process.env.CORTEX_OWNER_USER_ID;

const PDF = tinyPdf(["Meme contenu", "Deposé par deux comptes."].map((s) => s.replace("é", "e")));
const inCourse = async <T,>(user: string, course: string, fn: () => Promise<T> | T): Promise<T> => {
  const { runWithUser } = await import("../db/context");
  const { runWithCourse } = await import("../db/client");
  return runWithUser(user, () => runWithCourse(course, async () => fn()));
};
const extractionDir = (user: string, course: string) => inCourse(user, course, async () => {
  const { pageCacheDirFor } = await import("../lib/page-cache");
  return path.join(pageCacheDirFor(course), ".extraction");
});
const entries = (dir: string) => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => n.endsWith(".json")) : []);

before(async () => {
  const { authRun } = await import("../db/auth-store");
  const { ensureCoursesLoaded, reloadCourses } = await import("../lib/courses");
  await ensureCoursesLoaded();
  const { insertCourse } = await import("../db/courses-store");
  for (const [user, course] of [["alice", "algo-a"], ["alice", "algo-b"], ["bob", "algo-c"]] as const) {
    await authRun(`INSERT INTO users (id, email, name) VALUES (?,?,?) ON CONFLICT DO NOTHING`, user, `${user}@example.com`, user);
    await insertCourse({
      id: course, owner_user_id: user, name: course, short: course, code: null, exam_name: course, exam_kind: "Final", university: null,
      university_lines: "[]", faculty: null, teachers: "[]", language: "fr", profile_id: null, duration_min: 120, exam_date: null,
      db_file: null, refs_rel: null, exams_rel: null, uploads_rel: null, content_rel: null, created_at: "2026-09-01 00:00:00",
    });
  }
  await reloadCourses();
});
after(async () => {
  const { closePostgres } = await import("../db/driver-postgres");
  await closePostgres?.();
  for (const k of ["CORTEX_DATA_DIR", "DB_DRIVER", "DATABASE_URL", "AUTH_ENABLED"]) delete process.env[k];
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("même PDF chez deux comptes : une entrée chacun, aucune extraction évitée par le cache de l'autre ; effacé avec le cours puis avec le compte", async () => {
  const { extractPdfPages, extractionStats } = await import("../lib/extraction-cache");
  const run = (user: string, course: string) => inCourse(user, course, () => extractPdfPages(course, PDF, { ocr: null }));
  await run("alice", "algo-a");
  await run("bob", "algo-c");
  await run("alice", "algo-b");
  assert.deepEqual(extractionStats, { extracted: 3, cached: 0 }, "le cache d'un compte ou d'un cours ne sert jamais à un autre");
  await run("alice", "algo-a");
  assert.deepEqual(extractionStats, { extracted: 3, cached: 1 });

  const dirs = { aa: await extractionDir("alice", "algo-a"), ab: await extractionDir("alice", "algo-b"), ba: await extractionDir("bob", "algo-c") };
  assert.equal(new Set(Object.values(dirs)).size, 3, "trois dossiers distincts");
  for (const d of Object.values(dirs)) assert.equal(entries(d).length, 1);

  // Suppression d'un cours : son cache part, celui de l'autre cours du même compte et de l'autre compte restent.
  const { deleteCourseWithData } = await import("../lib/course-deletion");
  await deleteCourseWithData("alice", "algo-a");
  assert.equal(entries(dirs.aa).length, 0);
  assert.equal(fs.existsSync(dirs.aa), false);
  assert.equal(entries(dirs.ab).length, 1);
  assert.equal(entries(dirs.ba).length, 1);

  // Suppression du compte : tout son cache part, rien de celui de bob.
  const { deleteAccount } = await import("../lib/account-deletion");
  const res = await deleteAccount("alice", { cancelSubscription: async () => ({}) });
  assert.equal(res.deleted, true);
  assert.equal(fs.existsSync(dirs.ab), false);
  assert.equal(entries(dirs.ba).length, 1);
});
