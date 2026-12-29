import assert from "node:assert/strict";
import { after, before, test } from "node:test";

/**
 * NOTE D'UN TYPE (POST /api/program/score) — SAISIES INVALIDES. Postgres réel (PGlite), route appelée telle quelle.
 * `Number(null)`, `Number("")`, `Number([])`, `Number(false)` valent 0 : une note absente était enregistrée comme
 * un 0 (maîtrise abaissée, faiblesse créée). Seul un vrai nombre (ou une chaîne numérique non vide) est une note.
 */
process.env.DB_DRIVER = "postgres";
process.env.DATABASE_URL = "pglite://memory";
process.env.CORTEX_SANDBOX = "none";

import { NextRequest } from "next/server";
import { insertCourse } from "../db/courses-store";
import { runWithCourse } from "../db/client";
import { q } from "../db/q";
import { buildCourseRow } from "../lib/course-create";
import { ensureCoursesLoaded, reloadCourses, resetCoursesCache } from "../lib/courses";

let courseId = "";
let topicId = 0;

async function post(body: unknown): Promise<{ status: number; json: { code?: string; ok?: boolean } }> {
  const { POST } = await import("../app/api/program/score/route");
  const req = new NextRequest(`http://cortex.test/api/program/score?course=${encodeURIComponent(courseId)}`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  const res = await (POST as (r: NextRequest, c: { params: Promise<Record<string, string>> }) => Promise<Response>)(req, { params: Promise.resolve({}) });
  return { status: res.status, json: await res.json() };
}

const attempts = () => runWithCourse(courseId, async () => (await q.get<{ n: number }>(`SELECT COALESCE(SUM(attempts),0)::int AS n FROM mastery`))?.n ?? 0);

before(async () => {
  delete process.env.CORTEX_USER;
  resetCoursesCache();
  await ensureCoursesLoaded();
  const row = buildCourseRow({ name: "Analyse III", code: "MATH-203" }, "owner");
  await insertCourse(row);
  await reloadCourses();
  courseId = row.id;
  const { ensureProgramSchema } = await import("../lib/program");
  await runWithCourse(courseId, async () => {
    await ensureProgramSchema();
    topicId = await q.insert(`INSERT INTO topics (label, method, exam_weight, exam_count) VALUES (?,?,?,?)`, "Intégrales", null, 3, 1);
  });
});

after(async () => {
  const { closePostgres } = await import("../db/driver-postgres");
  await closePostgres();
  delete process.env.DB_DRIVER;
  delete process.env.DATABASE_URL;
  delete process.env.CORTEX_SANDBOX;
  resetCoursesCache();
});

test("une note qui n'est pas un nombre est refusée (400 topic_and_score_required) et rien n'est enregistré", async () => {
  const before = await attempts();
  for (const score of [null, "", "  ", [], [5], false, true, {}, "abc", "5x", NaN as unknown, "Infinity", -1, 11]) {
    const r = await post({ topicId, score });
    assert.equal(r.status, 400, `score ${JSON.stringify(score)}`);
    assert.equal(r.json.code, "topic_and_score_required", `score ${JSON.stringify(score)}`);
  }
  assert.equal(await attempts(), before, "aucune tentative enregistrée");
});

test("topicId et examId qui ne sont pas des nombres sont refusés", async () => {
  for (const topic of [null, "", [], false, true, "abc", 0, -3, 1.5]) {
    const r = await post({ topicId: topic, score: 5 });
    assert.equal(r.status, 400, `topicId ${JSON.stringify(topic)}`);
    assert.equal(r.json.code, "topic_and_score_required", `topicId ${JSON.stringify(topic)}`);
  }
  for (const exam of [[], false, true, "abc", "", -2, 1.5, {}]) {
    const r = await post({ topicId, score: 5, examId: exam });
    assert.equal(r.status, 400, `examId ${JSON.stringify(exam)}`);
    assert.equal(r.json.code, "topic_and_score_required", `examId ${JSON.stringify(exam)}`);
  }
});

test("0 et 10 sont de vraies notes ; une chaîne numérique aussi", async () => {
  const start = await attempts();
  for (const score of [0, 10, "7", 4.4]) {
    const r = await post({ topicId, score });
    assert.equal(r.status, 200, `score ${JSON.stringify(score)} : ${JSON.stringify(r.json)}`);
    assert.equal(r.json.ok, true);
  }
  assert.equal(await attempts(), start + 4);
  // examId absent ou null : pas d'examen lié, pas un refus.
  assert.equal((await post({ topicId, score: 6, examId: null })).status, 200);
});
