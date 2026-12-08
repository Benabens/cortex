/** Lectures de la page santé sur SQLite, le pilote par défaut : latences du modèle (llm_usage). */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-health-"));
process.env.CORTEX_DATA_DIR = tmp; // AVANT tout import de la base
process.env.DB_DRIVER = "sqlite";

after(() => {
  for (const k of ["DB_DRIVER", "CORTEX_DATA_DIR"]) delete process.env[k];
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("latences : toute la période est lue, y compris les heures du même jour UTC que son début", async () => {
  const { authRun } = await import("../db/auth-store");
  const { readLlmLatencies } = await import("../lib/admin/health-facts");
  const { parsePeriod } = await import("../lib/admin/period");
  const now = Date.parse("2026-12-06T16:30:00Z");
  const period = parsePeriod({ p: "24h" }, now); // de 2026-12-05 17 h à maintenant (UTC)
  // Format réel de llm_usage.created_at (nowStr) : « AAAA-MM-JJ HH:MM:SS », sans « T ».
  const rows: Array<[string, string, number]> = [
    ["2026-12-05 16:00:00", "trop-tot", 9_000], // avant la période
    ["2026-12-05 18:15:00", "veille", 1_000], // même jour UTC que le début de la période
    ["2026-12-06 09:00:00", "matin", 2_000],
    ["2026-12-06 16:10:00", "maintenant", 3_000],
  ];
  for (const [at, site, ms] of rows) {
    await authRun(
      `INSERT INTO llm_usage (user_id, course, provider, model, call_site, latency_ms, created_at) VALUES (?,?,?,?,?,?,?)`,
      "u1", "cs-101", "anthropic", "m", site, ms, at,
    );
  }
  const read = await readLlmLatencies(period);
  assert.ok(read.ok);
  assert.deepEqual(read.calls.map((c) => c.site).sort(), ["maintenant", "matin", "veille"]);
  assert.equal(read.truncated, false);
});

test("durée des jobs : le worker pose le départ de chaque tentative, la console le lit (reprises comprises)", async () => {
  const { ensureCoursesLoaded, listCourses } = await import("../lib/courses");
  const { runWithCourse } = await import("../db/client");
  const { runWithUser } = await import("../db/context");
  const { q } = await import("../db/q");
  const { createJob, markJobStarted } = await import("../lib/jobs");
  const { readAllJobs } = await import("../lib/admin/jobs");
  await ensureCoursesLoaded();
  const course = listCourses()[0];
  const id = await runWithUser(course.ownerUserId, () => runWithCourse(course.id, async () => {
    const jobId = await createJob("qcm");
    // Première tentative coupée puis reprise : seule la seconde compte.
    await q.run(`UPDATE jobs SET created_at = ?, attempts = 1, status = 'running' WHERE id = ?`, "2026-12-06 06:00:00", jobId);
    await markJobStarted(jobId);
    return jobId;
  }));
  const before = Date.now();
  const read = await readAllJobs();
  const job = read.jobs.find((j) => j.owner === course.ownerUserId && j.type === "qcm" && j.attempts === 1);
  assert.ok(job, JSON.stringify(read.jobs));
  assert.ok(job.started && Math.abs(job.started - before) < 120_000, `départ de la dernière tentative lu (${job.started})`);
  assert.ok(job.created < job.started, "la création reste celle du premier lancement");
  assert.ok(id > 0);
});
