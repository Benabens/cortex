process.env.CREDITS_COST_JSON = JSON.stringify({ exam: 6, qcm: 4, exercise: 1, "lab-exercise": 1, blueprint: 1, format: 1, prepare: 2, assist: 0.3 });

/**
 * DEUX CONTENEURS, UNE BASE — pendant un déploiement sans coupure, l'ancien et le nouveau conteneur
 * voient les mêmes jobs (60 s de recouvrement, puis jusqu'à 30 min de drain). Verrouillé ici : un job
 * n'a jamais deux workers (double dépense), n'est remboursé qu'une fois, s'annule d'un conteneur à
 * l'autre sans tuer de PID étranger, et un worker dépossédé n'écrit plus rien.
 *
 * Un conteneur = setWorkerHostForTests. SQLite par défaut ; avec CORTEX_TEST_PG_URL (nom contenant
 * « test »), les mêmes tests tournent sur un vrai Postgres, dans une base à eux, sur 8 connexions.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { after, afterEach, before, beforeEach, test } from "node:test";

const PG = process.env.CORTEX_TEST_PG_URL ?? "";
const PG_ON = !!PG && /test/i.test((() => { try { return new URL(PG).pathname; } catch { return ""; } })());
const DB = `cortextest_conteneurs_${process.pid}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-conteneurs-"));
const ENV: Record<string, string> = {
  CORTEX_DATA_DIR: tmp, BILLING_ENABLED: "1", SIGNUP_FREE_CREDITS: "20", AI_BUDGET_MARGIN: "unlimited",
  DAILY_GEN_QUOTA: "unlimited", DAILY_ASSIST_QUOTA: "unlimited", RATE_LIMIT_PER_USER_MIN: "unlimited", MAX_ACTIVE_JOBS: "unlimited",
  SPEND_CAP_USD: "unlimited", SPEND_CAP_PER_USER_USD: "unlimited",
  // Moteur local qui ne répond jamais : un worker en plein appel au modèle, sans dépense.
  LLM_PROVIDER: "openai-compatible", LLM_API_KEY: "test", LLM_MODEL_OPUS: "claude-sonnet-5-5", LLM_MAX_RETRIES: "0",
  CORTEX_LLM_TEST_AUTH: "1", CORTEX_JOB_HEARTBEAT_MS: "500",
  ...(PG_ON ? { DB_DRIVER: "postgres", DATABASE_URL: (() => { const u = new URL(PG); u.pathname = `/${DB}`; return u.toString(); })(), PG_POOL_MAX: "8", PG_AUTH_POOL_MAX: "8" } : {}),
};
Object.assign(process.env, ENV);

// Chargés dans before() : un import statique passe avant l'environnement ci-dessus (dossier de données réel).
let runWithCourse: typeof import("../db/client").runWithCourse;
let runWithUser: typeof import("../db/context").runWithUser;
let q: typeof import("../db/q").q;
let nowStr: typeof import("../db/q").nowStr;
let jobs: typeof import("../lib/jobs");
let credits: typeof import("../lib/billing/credits");
type JobType = import("../lib/jobs").JobType;

const ABSENT_PID = 999_999;
const MIN = 60_000;
const COURSE = "ml";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
/** Le process joue désormais ce conteneur. */
const onHost = (host: string) => jobs.setWorkerHostForTests(host);

let llm: http.Server;
let llmCalls = 0;
let hungUp = 0;

async function admin(sqlText: string): Promise<void> {
  const sql = (await import("postgres")).default(PG, { max: 1, onnotice: () => {} });
  try { await sql.unsafe(sqlText); } finally { await sql.end(); }
}

before(async () => {
  delete process.env.CORTEX_USER;
  if (PG_ON) await admin(`CREATE DATABASE "${DB}"`);
  llm = http.createServer((req, res) => { llmCalls++; req.resume(); res.on("close", () => { hungUp++; }); });
  await new Promise<void>((r) => llm.listen(0, "127.0.0.1", r));
  process.env.LLM_BASE_URL = `http://127.0.0.1:${(llm.address() as AddressInfo).port}/v1`;
  ({ runWithCourse } = await import("../db/client"));
  ({ runWithUser } = await import("../db/context"));
  ({ q, nowStr } = await import("../db/q"));
  jobs = await import("../lib/jobs");
  credits = await import("../lib/billing/credits");
  await (await import("../lib/courses")).ensureCoursesLoaded();
});
after(async () => {
  llm.closeAllConnections();
  await new Promise((r) => llm.close(r));
  if (PG_ON) {
    await (await import("../db/driver-postgres")).closePostgres();
    await admin(`DROP DATABASE IF EXISTS "${DB}" WITH (FORCE)`);
  }
  for (const k of [...Object.keys(ENV), "LLM_BASE_URL", "CREDITS_COST_JSON"]) delete process.env[k];
  fs.rmSync(tmp, { recursive: true, force: true });
});
beforeEach(() => onHost("A"));
afterEach(() => jobs.unbindWorkerRunForTests());

type Row = { status: string; pid: number | null; worker_id: string | null; heartbeat_at: string | null; attempts: number; progress: number; checkpoint_json: string | null; log_json: string; current_step: string | null; credit_ref: string };
const row = async (id: number) => (await q.get<Row>(`SELECT * FROM jobs WHERE id = ?`, id))!;

let seq = 0;
/** Un compte neuf, dans le cours ml (SQLite : une base par cours, partagée ; d'où les ids vérifiés un par un). */
async function tenant(fn: (user: string) => Promise<void>, user = `usr_deux_${++seq}`): Promise<void> {
  await runWithUser(user, () => runWithCourse(COURSE, async () => { await jobs.ensureJobsSchema(); await fn(user); }));
}

/** Job payé, revendiqué par le conteneur A, dont le worker a le PID `pid` (jamais lancé pour de vrai). */
async function claimedOnA(type: JobType = "exam", pid = ABSENT_PID): Promise<{ id: number; run: string }> {
  onHost("A");
  // SQLite : les comptes partagent la base du cours ; un job resté actif serait réutilisé.
  await q.run(`UPDATE jobs SET status = 'canceled' WHERE status IN ('queued','running','verifying','compiling')`);
  const { id } = await jobs.createJobExclusive(type);
  const run = jobs.newWorkerRun();
  assert.equal(await jobs.claimJobStart(id, run), true);
  await jobs.setJob(id, { pid });
  return { id, run };
}
/** Le worker tourne, son dernier battement date de `agoMs`. */
const beatAgo = (id: number, agoMs: number) =>
  q.run(`UPDATE jobs SET status = 'running', progress = 40, heartbeat_at = ?, updated_at = ? WHERE id = ?`, nowStr(-agoMs), nowStr(-agoMs), id);

test("job que A vient de lancer (worker en train de charger) : ni B ni A ne le remettent en file, B ne peut pas le démarrer", async () => {
  await tenant(async () => {
    const { id, run } = await claimedOnA();
    for (const host of ["B", "A"]) {
      onHost(host);
      await jobs.reconcileStaleJobs();
      await jobs.pumpQueuedJobs();
      assert.equal(await jobs.claimJobStart(id), false);
    }
    const r = await row(id);
    assert.deepEqual([r.status, r.attempts, r.worker_id, r.pid], ["queued", 0, run, ABSENT_PID]);
  });
});

test("spawn raté (aucun PID) : erreur et remboursement en un peu plus de 2 min, pas avant, battement de revendication compris", async () => {
  await tenant(async (user) => {
    const start = await credits.getBalanceCenti(user);
    const { id } = await claimedOnA();
    const age = (ms: number) => q.run(`UPDATE jobs SET pid = NULL, heartbeat_at = ?, updated_at = ? WHERE id = ?`, nowStr(-ms), nowStr(-ms), id);
    onHost("B");
    await age(100_000);
    await jobs.reconcileStaleJobs();
    assert.equal((await row(id)).status, "queued");
    await age(130_000);
    await jobs.reconcileStaleJobs();
    assert.equal((await row(id)).status, "error");
    assert.equal(await credits.getBalanceCenti(user), start);
  });
});

test("ligne d'un conteneur de la version d'avant, worker en train de charger (« spawn », sans battement) : pas doublée", async () => {
  await tenant(async () => {
    const { id } = await claimedOnA();
    const legacy = (ageMs: number) => q.run(`UPDATE jobs SET worker_id = 'spawn', heartbeat_at = NULL, updated_at = ? WHERE id = ?`, nowStr(-ageMs), id);
    onHost("B");
    await legacy(10_000);
    await jobs.reconcileStaleJobs();
    assert.equal((await row(id)).worker_id, "spawn");
    await legacy(3 * MIN);
    await jobs.reconcileStaleJobs();
    assert.deepEqual([(await row(id)).worker_id, (await row(id)).attempts], [null, 1], "mort : repris comme avant");
  });
});

test("worker d'un autre conteneur muet depuis 10 min : jugé vivant ; mort sur le sien ; repris partout après 15 min", async () => {
  await tenant(async () => {
    const { id } = await claimedOnA();
    await beatAgo(id, 10 * MIN);
    onHost("B");
    await jobs.reconcileStaleJobs();
    assert.equal((await row(id)).status, "running", "B ne peut pas savoir : il attend");
    await beatAgo(id, 16 * MIN);
    await jobs.reconcileStaleJobs();
    assert.equal((await row(id)).status, "queued", "conteneur tué brutalement : récupéré");
    const again = await claimedOnA();
    await beatAgo(again.id, 6 * MIN);
    await jobs.reconcileStaleJobs();
    assert.equal((await row(again.id)).status, "queued", "sur son propre conteneur, le PID tranche dès 5 min");
  });
});

test("un PID étranger qui existe aussi ici ne fait pas passer un worker mort pour vivant", async () => {
  await tenant(async () => {
    const { id } = await claimedOnA("exam", process.pid);
    await beatAgo(id, 16 * MIN);
    onHost("B");
    await jobs.reconcileStaleJobs();
    assert.equal((await row(id)).status, "queued");
  });
});

test("8 réconciliations simultanées d'un worker mort : une seule remise en file, une tentative, un message", async () => {
  await tenant(async () => {
    const { id } = await claimedOnA();
    await beatAgo(id, 20 * MIN);
    onHost("B");
    const fixed = await Promise.all(Array.from({ length: 8 }, () => jobs.reconcileStaleJobs()));
    assert.equal(fixed.reduce((a, b) => a + b, 0), 1);
    const r = await row(id);
    assert.deepEqual([r.status, r.attempts], ["queued", 1]);
    assert.equal((r.log_json.match(/reprise automatique/g) ?? []).length, 1);
    const wins = await Promise.all(Array.from({ length: 8 }, () => jobs.claimJobStart(id)));
    assert.equal(wins.filter(Boolean).length, 1, "un seul worker relancé");
  });
});

test("8 réconciliations simultanées, tentatives épuisées : une seule erreur, un seul remboursement", async () => {
  await tenant(async (user) => {
    const start = await credits.getBalanceCenti(user);
    const { id } = await claimedOnA();
    await beatAgo(id, 20 * MIN);
    await q.run(`UPDATE jobs SET attempts = max_attempts WHERE id = ?`, id);
    onHost("B");
    const fixed = await Promise.all(Array.from({ length: 8 }, () => jobs.reconcileStaleJobs()));
    assert.equal(fixed.reduce((a, b) => a + b, 0), 1);
    const r = await row(id);
    assert.equal(r.status, "error");
    assert.equal((r.log_json.match(/Worker interrompu/g) ?? []).length, 1);
    assert.equal(await credits.getBalanceCenti(user), start, "rendu une fois, pas plus");
  });
});

test("un battement arrivé entre la lecture et l'écriture de la réconciliation la fait renoncer", async () => {
  await tenant(async () => {
    const { id } = await claimedOnA();
    await beatAgo(id, 20 * MIN);
    onHost("B");
    // La vérification de la réservation sépare la lecture de l'écriture : le worker y donne signe de vie.
    const run = q.run.bind(q);
    q.run = async (sql, ...params) => {
      if (/SET status = 'queued', pid = NULL/.test(sql)) await run(`UPDATE jobs SET heartbeat_at = ? WHERE id = ?`, nowStr(), id);
      return run(sql, ...params);
    };
    try { assert.equal(await jobs.reconcileStaleJobs(), 0); } finally { q.run = run; }
    const r = await row(id);
    assert.deepEqual([r.status, r.attempts, r.pid], ["running", 0, ABSENT_PID]);
  });
});

test("worker dépossédé (job repris ailleurs) : il n'écrit plus rien, ne livre pas, ne rembourse pas ; le nouveau finit", async () => {
  await tenant(async (user) => {
    const { id, run } = await claimedOnA("qcm");
    const paid = await credits.getBalanceCenti(user);
    await beatAgo(id, 20 * MIN);
    onHost("B");
    await jobs.reconcileStaleJobs();
    const run2 = jobs.newWorkerRun();
    assert.equal(await jobs.claimJobStart(id, run2), true);
    const before = await row(id);

    jobs.bindWorkerRun(id, run); // l'ancien worker, qui se réveille
    assert.equal(await jobs.heartbeatJob(id), false, "il l'apprend au battement");
    assert.equal(await jobs.ownsJob(id), false);
    assert.equal(await jobs.setJob(id, { status: "running", currentStep: "ancien", progress: 80 }), false);
    await jobs.saveJobCheckpoint(id, { ancien: true });
    await jobs.logJob(id, "ancien");
    assert.equal(await jobs.settleShortfallDetail({ id, type: "qcm" }, 10, 20), null);
    assert.equal(await jobs.recordJobFailure(id, "échec de l'ancien"), "skipped");
    assert.equal(await jobs.refundJobCredits({ id, type: "qcm" }, "failed"), 0);
    assert.equal(await jobs.setJob(id, { status: "done", progress: 100 }), false);
    assert.deepEqual(await row(id), before, "la ligne n'a pas bougé");
    assert.equal(await credits.getBalanceCenti(user), paid);

    jobs.bindWorkerRun(id, run2);
    assert.equal(await jobs.heartbeatJob(id), true);
    assert.equal(await jobs.setJob(id, { status: "done", progress: 100 }), true);
    assert.equal(await jobs.heartbeatJob(id), true, "sa propre fin n'est pas une dépossession");
    assert.equal((await row(id)).status, "done");
  });
});

test("« done » après « canceled » : refusé, même du worker d'origine, et sans second remboursement", async () => {
  await tenant(async (user) => {
    const start = await credits.getBalanceCenti(user);
    const { id, run } = await claimedOnA();
    onHost("B");
    assert.equal((await jobs.cancelJob(id))?.status, "canceled");
    assert.equal(await credits.getBalanceCenti(user), start);
    jobs.bindWorkerRun(id, run);
    assert.equal(await jobs.heartbeatJob(id), false);
    assert.equal(await jobs.setJob(id, { status: "done", progress: 100 }), false);
    assert.equal(await jobs.recordJobFailure(id, "coupé"), "skipped");
    jobs.unbindWorkerRunForTests();
    assert.equal(await jobs.setJob(id, { status: "done" }), false, "ni d'un autre process");
    assert.equal((await row(id)).status, "canceled");
    assert.equal(await credits.getBalanceCenti(user), start);
  });
});

test("annulation qui croise la fin du job : le résultat reste, rien n'est remboursé", async () => {
  await tenant(async (user) => {
    const { id, run } = await claimedOnA();
    const paid = await credits.getBalanceCenti(user);
    onHost("B");
    const run0 = q.run.bind(q);
    let crossed = false;
    q.run = async (sql, ...params) => {
      if (!crossed && params.includes("canceled")) { crossed = true; await run0(`UPDATE jobs SET status = 'done', progress = 100 WHERE id = ? AND worker_id = ?`, id, run); }
      return run0(sql, ...params);
    };
    try { assert.equal((await jobs.cancelJob(id))?.status, "done"); } finally { q.run = run0; }
    assert.ok(crossed);
    assert.equal(await credits.getBalanceCenti(user), paid);
  });
});

test("remise en file à l'échéance du drain : un job déjà repris par un autre conteneur n'est pas touché", async () => {
  await tenant(async (user) => {
    const { id, run } = await claimedOnA();
    await beatAgo(id, 20 * MIN);
    onHost("B");
    await jobs.reconcileStaleJobs();
    const run2 = jobs.newWorkerRun();
    await jobs.claimJobStart(id, run2);
    onHost("A");
    assert.equal(await jobs.handOffJobs([{ jobId: id, user, course: COURSE, pid: ABSENT_PID, run }]), 0);
    assert.equal((await row(id)).worker_id, run2);
  });
});

/** Le cours ml historique appartient à « owner » : un vrai worker refuse tout autre compte. */
const OWNER = "owner";
/** Vrai worker lancé par A (drill, moteur qui ne répond jamais), en plein appel au modèle. */
async function realWorkerOnA(): Promise<{ id: number; pid: number }> {
  onHost("A");
  const calls = llmCalls;
  const { jobId: id } = await (await import("../lib/drill-job")).startDrillJob("Notion fictive", { fromWeb: true });
  for (const t0 = Date.now(); llmCalls === calls; await sleep(100)) {
    const r = await row(id);
    assert.ok(Date.now() - t0 < 60_000 && r.status !== "error", `le worker n'appelle pas le modèle : ${JSON.stringify(r)}`);
  }
  return { id, pid: (await row(id)).pid! };
}
const waitDead = async (pid: number, ms: number) => { for (const t0 = Date.now(); alive(pid) && Date.now() - t0 < ms;) await sleep(100); return !alive(pid); };

test("annulation depuis B d'un job de A : aucun PID tué d'ici, le worker s'arrête seul au battement, le job reste annulé", { timeout: 120_000 }, async () => {
  await tenant(async () => {
    const { id, pid } = await realWorkerOnA();
    const cut = hungUp;
    onHost("B");
    // Un même numéro de PID existe ici : c'est le vrai worker, B ne doit pas y toucher.
    // On ne compte que lui : un test précédent peut encore envoyer son SIGKILL différé à son faux PID.
    const kill = process.kill;
    const signals: unknown[] = [];
    process.kill = ((p: number, s?: string | number) => { if (s !== 0 && Math.abs(p) === pid) signals.push([p, s]); return kill(p, s); }) as typeof process.kill;
    try { assert.equal((await jobs.cancelJob(id))?.status, "canceled"); await sleep(100); } finally { process.kill = kill; }
    assert.deepEqual(signals, [], "B n'envoie aucun signal");
    assert.ok(await waitDead(pid, 15_000), "le worker de A s'est arrêté de lui-même");
    assert.ok(hungUp > cut, "son appel au modèle est coupé");
    const r = await row(id);
    assert.equal(r.status, "canceled");
    assert.doesNotMatch(r.log_json, /ERREUR/);
  }, OWNER);
});

test("annulation sur le conteneur du worker : tué tout de suite", { timeout: 120_000 }, async () => {
  await tenant(async () => {
    const { id, pid } = await realWorkerOnA();
    assert.equal((await jobs.cancelJob(id))?.status, "canceled");
    assert.ok(await waitDead(pid, 5_000));
  }, OWNER);
});

test("job repris ailleurs pendant que le vrai worker de A travaille : il s'arrête sans toucher à la ligne", { timeout: 120_000 }, async () => {
  await tenant(async () => {
    const { id, pid } = await realWorkerOnA();
    await q.run(`UPDATE jobs SET worker_id = 'B#nouveau', pid = NULL WHERE id = ?`, id);
    const before = await row(id);
    assert.ok(await waitDead(pid, 15_000));
    assert.deepEqual(await row(id), before);
  }, OWNER);
});

test("un PID d'ici qui n'est pas le worker de CE job n'est pas tué par l'annulation", async () => {
  await tenant(async () => {
    const { spawn } = await import("node:child_process");
    // Un autre worker (autre job) : même script, même cours.
    const other = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)", "scripts/run-job.ts", "987654", COURSE], { detached: true, stdio: "ignore" });
    try {
      const { id } = await claimedOnA("exam", other.pid!);
      await jobs.cancelJob(id);
      await sleep(300);
      assert.ok(alive(other.pid!));
    } finally { try { process.kill(-other.pid!, "SIGKILL"); } catch { /* mort */ } }
  });
});

test("volume attaché (jamais deux conteneurs vivants) : worker étranger muet repris dès 5 min", async () => {
  await tenant(async () => {
    const { id } = await claimedOnA();
    await beatAgo(id, 6 * MIN);
    onHost("B");
    await jobs.reconcileStaleJobs();
    assert.equal((await row(id)).status, "running", "sans volume : il peut encore travailler");
    process.env.RAILWAY_VOLUME_MOUNT_PATH = "/data";
    try {
      await beatAgo(id, 4 * MIN);
      await jobs.reconcileStaleJobs();
      assert.equal((await row(id)).status, "running", "un battement de moins de 5 min prime toujours");
      await beatAgo(id, 6 * MIN);
      await jobs.reconcileStaleJobs();
    } finally { delete process.env.RAILWAY_VOLUME_MOUNT_PATH; }
    assert.deepEqual([(await row(id)).status, (await row(id)).attempts], ["queued", 1]);
  });
});

test("le conteneur se lit une fois par process : un nom de machine qui change ne rend pas ses workers étrangers", () => {
  jobs.setWorkerHostForTests(null);
  process.env.CORTEX_WORKER_HOST = "premier";
  try {
    assert.equal(jobs.workerHost(), "premier");
    process.env.CORTEX_WORKER_HOST = "second";
    assert.equal(jobs.workerHost(), "premier");
  } finally { delete process.env.CORTEX_WORKER_HOST; }
});

test("échec d'un job payé : la phrase et le code disent les crédits rendus, le job reste en erreur", async () => {
  await tenant(async (user) => {
    const start = await credits.getBalanceCenti(user);
    const { id, run } = await claimedOnA();
    jobs.bindWorkerRun(id, run);
    assert.equal(await jobs.recordJobFailure(id, "Panne"), "failed");
    const r = (await q.get<{ status: string; error: string; error_json: string }>(`SELECT status, error, error_json FROM jobs WHERE id = ?`, id))!;
    assert.equal(r.status, "error");
    assert.match(r.error, /^Panne — .*crédits rendus/);
    assert.equal(JSON.parse(r.error_json).creditsBackCenti, 600);
    assert.equal(await credits.getBalanceCenti(user), start);
  });
});

for (const kind of ["drill", "check"] as const) {
  test(`${kind} : l'échec d'un worker dépossédé ne rend pas l'aide que le repreneur peut livrer ; celui du titulaire, si`, async () => {
    await tenant(async (user) => {
      const { assistReserve } = await import("../lib/billing/reserve");
      const execute = kind === "drill" ? (await import("../lib/drill-job")).executeDrillJob : (await import("../lib/check-job")).executeCheckJob;
      const ref = `job:${user}:${COURSE}:${kind}`;
      assert.ok(!("issue" in await assistReserve(kind === "drill" ? "drill" : "check-solution", ref)));
      const paid = await credits.getBalanceCenti(user);
      // Drill : moteur sans clé, refusé avant l'envoi (UNAVAILABLE). Correction : question disparue.
      const target = kind === "drill" ? { concept: "Notion fictive" } : { statement: "?", answer: "x", part: { examId: 999_999, partId: 1 } };
      const { id } = await jobs.insertReservedJob(kind, JSON.stringify(target), ref, "none");
      const run = jobs.newWorkerRun();
      await jobs.claimJobStart(id, run);
      const { LLM_API_KEY: key, LLM_PROVIDER: provider } = process.env;
      delete process.env.LLM_API_KEY;
      process.env.LLM_PROVIDER = "anthropic";
      try {
        jobs.bindWorkerRun(id, "A#ancien");
        assert.equal((await execute(id)).ok, false);
        assert.equal(await credits.getBalanceCenti(user), paid, "rien rendu par l'ancien worker");
        jobs.bindWorkerRun(id, run);
        assert.equal((await execute(id)).ok, false);
        assert.equal(await credits.getBalanceCenti(user), paid + 30, "rendu par le titulaire");
      } finally { process.env.LLM_API_KEY = key; process.env.LLM_PROVIDER = provider; }
    });
  });
}

/** Un worker tué avant « done » : le job est en file avec son point de reprise ; un vrai worker le reprend. */
async function resumedByRealWorker(type: JobType, checkpoint: unknown): Promise<Row & { result_id: number | null }> {
  await q.run(`UPDATE jobs SET status = 'canceled' WHERE status IN ('queued','running','verifying','compiling')`);
  const { id } = await jobs.createJobExclusive(type);
  await jobs.saveJobCheckpoint(id, checkpoint);
  await jobs.startWorker(id, COURSE);
  for (const t0 = Date.now(); ; await sleep(100)) {
    const r = (await q.get<Row & { result_id: number | null }>(`SELECT * FROM jobs WHERE id = ?`, id))!;
    if (r.status === "error" || (r.status === "done" && r.checkpoint_json === null)) return r; // effacé juste après « done »
    assert.ok(Date.now() - t0 < 60_000, JSON.stringify(r));
  }
}

test("examen enregistré puis worker tué avant « done » : le repreneur finit le MÊME examen, sans appeler le modèle", { timeout: 120_000 }, async () => {
  await tenant(async () => {
    const { persistExercise } = await import("../lib/exam");
    const { id: examId } = await persistExercise({ category: "C", concept: "Notion fictive", statement_tex: "Énoncé.", solution_tex: "Corrigé.", points: 10 });
    const before = (await q.get<{ n: number }>(`SELECT count(*) n FROM exams`))!.n;
    const calls = llmCalls;
    const r = await resumedByRealWorker("exercise", { delivered: { kind: "exercise", id: examId, question: { category: "C", concept: "Notion fictive", statement_tex: "Énoncé.", solution_tex: "Corrigé.", points: 10 }, summary: null, dateLabel: "2026-12-27", counts: {} } });
    assert.deepEqual([r.status, r.result_id, r.checkpoint_json], ["done", examId, null], r.log_json);
    assert.equal(llmCalls, calls);
    assert.equal((await q.get<{ n: number }>(`SELECT count(*) n FROM exams`))!.n, before);
  }, OWNER);
});

test("format détecté puis worker tué avant « done » : la reprise rend le résultat rangé, sans appeler le modèle", { timeout: 120_000 }, async () => {
  await tenant(async () => {
    const calls = llmCalls;
    const r = await resumedByRealWorker("format", { completed: { fields: { currentStep: "Format détecté : fictif ✓" } } });
    assert.deepEqual([r.status, r.current_step, r.checkpoint_json], ["done", "Format détecté : fictif ✓", null], r.log_json);
    assert.equal(llmCalls, calls);
  }, OWNER);
});
