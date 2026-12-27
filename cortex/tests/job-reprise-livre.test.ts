/**
 * WORKER TUÉ ENTRE L'ENREGISTREMENT DE L'EXAMEN ET « done » (envoi des fichiers au seau) : la reprise
 * ne refait que le PDF, sans le modèle ni second examen en base. Tous les genres d'examen écrit.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, afterEach, before, test } from "node:test";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-reprise-livre-"));
Object.assign(process.env, { CORTEX_DATA_DIR: tmp, CORTEX_TEST_STUB_BATCH: "1", CORTEX_CLAUDE_BIN: "/usr/bin/false" });

let jobs: typeof import("../lib/jobs");
let q: typeof import("../db/q").q;
let inCourse: <T>(fn: () => Promise<T>) => Promise<T>;
before(async () => {
  delete process.env.CORTEX_USER;
  jobs = await import("../lib/jobs");
  ({ q } = await import("../db/q"));
  const { runWithCourse } = await import("../db/client");
  inCourse = (fn) => runWithCourse("ml", fn);
  await (await import("../lib/courses")).ensureCoursesLoaded();
});
afterEach(() => jobs.unbindWorkerRunForTests());
after(() => {
  for (const k of ["CORTEX_DATA_DIR", "CORTEX_TEST_STUB_BATCH"]) delete process.env[k];
  fs.rmSync(tmp, { recursive: true, force: true });
});

const examCount = async () => (await q.get<{ n: number }>(`SELECT count(*) n FROM exams`))?.n ?? 0;
/** Un job revendiqué, dont ce process est le worker. */
async function ownedJob(type: import("../lib/jobs").JobType): Promise<number> {
  const id = await jobs.createJob(type);
  const run = jobs.newWorkerRun();
  await jobs.claimJobStart(id, run);
  jobs.bindWorkerRun(id, run);
  return id;
}
const EXERCISE = { category: "General", concept: "Notion fictive", statement_tex: "Énoncé.", solution_tex: "Corrigé.", points: 10 };

test("examen d'exercices : même examen, mêmes comptes, fichiers refaits", async () => {
  await inCourse(async () => {
    const { generateExamViaClaudeCode } = await import("../lib/exam");
    const { resumeDelivered } = await import("../lib/job-delivery");
    const { examsDir } = await import("../lib/paths");
    const id = await ownedJob("exam");
    const first = await generateExamViaClaudeCode({ count: 4, verify: false, jobId: id });
    const n = await examCount();
    fs.rmSync(examsDir(), { recursive: true, force: true }); // le conteneur suivant n'a pas ses fichiers
    const again = await resumeDelivered(id);
    assert.deepEqual([again?.id, again?.url, again?.produced, again?.requested], [first.id, first.url, 4, 4]);
    assert.equal(await examCount(), n);
    assert.ok(fs.readdirSync(examsDir()).some((f) => f.startsWith(`exam-${first.id}.`)), "artefact refait");
  });
});

test("exercice seul et questions composées : repris de même ; examen supprimé entre-temps : rien à reprendre", async () => {
  await inCourse(async () => {
    const { persistExercise, deleteExam } = await import("../lib/exam");
    const { saveBlockExam } = await import("../lib/blocks");
    const { resumeDelivered } = await import("../lib/job-delivery");
    const ex = await ownedJob("exercise");
    const one = await persistExercise(EXERCISE);
    assert.equal((await resumeDelivered(ex))?.id, one.id);

    const bl = await ownedJob("exam");
    const part = { kind: "short" as const, prompt: "Pourquoi ?", code: "", options: [], correct: -1, answer: "Parce que.", criteria: [{ label: "Dit pourquoi", points: 2 }], points: 2, explanation: "" };
    const examId = await saveBlockExam([{ title: "Bloc", section: null, scenario: "Contexte.", points: 2, verified: 1, parts: [part] }], { requested: 2, missing: ["Question 2"], cause: "llm_bad_output" });
    const n = await examCount();
    const r = await resumeDelivered(bl);
    assert.deepEqual([r?.id, r?.url, r?.produced, r?.requested, r?.shortfallCause], [examId, `/mock/${examId}`, 1, 2, "llm_bad_output"]);
    assert.equal((await q.get<{ status: string }>(`SELECT status FROM exams WHERE id = ?`, examId))?.status, "ready");
    assert.equal(await examCount(), n);
    await deleteExam(examId);
    assert.equal(await resumeDelivered(bl), null);
  });
});

test("worker dépossédé : il n'enregistre pas de second examen", async () => {
  await inCourse(async () => {
    const { persistExercise } = await import("../lib/exam");
    const id = await ownedJob("exercise");
    const n = await examCount();
    await q.run(`UPDATE jobs SET worker_id = 'B#repreneur' WHERE id = ?`, id);
    await assert.rejects(persistExercise(EXERCISE), /repris ailleurs/);
    assert.equal(await examCount(), n);
  });
});
