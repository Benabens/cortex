/**
 * DÉBIT ET REMBOURSEMENT ATOMIQUES, chemin par chemin (chantier usage-debit-atomique, 16/12/2026).
 *
 * Ce que l'historique d'usage lira : pour chaque génération, UNE ligne de débit au ledger
 * (`credit_transactions.ref` = la référence de la réservation) et, si elle échoue, UNE ligne de
 * remboursement `refund:<ref>`. Ces tests le prouvent pour chaque type, à la grille réelle des prix
 * (aucun CREDITS_COST_JSON), quel que soit le chemin de l'échec : erreur du worker, annulation,
 * worker mort puis repris, job jamais démarré, aide en échec — et quel que soit le nombre de fois
 * où l'échec est signalé. Postgres (PGlite) : la logique ; la concurrence réelle des connexions est
 * dans usage-debit-atomique-realpg.test.ts.
 *
 * Seams : reserveGeneration / runAssistReserved / refundAssistFailure (lib/billing/reserve),
 * createJobExclusive / recordJobFailure / cancelJob / reconcileStaleJobs / refundJobCredits (lib/jobs).
 * Le jeton de confirmation MCP rejoué (un devis, une exécution) est prouvé de bout en bout dans
 * mcp-confirm.test.ts.
 */
import assert from "node:assert/strict";
import { after, before, test } from "node:test";

delete process.env.CREDITS_COST_JSON;
process.env.DB_DRIVER = "postgres";
process.env.DATABASE_URL = "pglite://memory";
process.env.BILLING_ENABLED = "1";
process.env.SIGNUP_FREE_CREDITS = "0";
// Budget lié au revenu et fusibles testés ailleurs : ici, des comptes financés par des crédits de test.
process.env.AI_BUDGET_MARGIN = "unlimited";
process.env.SPEND_CAP_USD = "unlimited";
process.env.SPEND_CAP_PER_USER_USD = "unlimited";
process.env.DAILY_GEN_QUOTA = "unlimited";
process.env.DAILY_ASSIST_QUOTA = "unlimited";
process.env.RATE_LIMIT_PER_USER_MIN = "unlimited";
process.env.MAX_ACTIVE_JOBS = "unlimited";

import { runWithCourse } from "../db/client";
import { runWithUser } from "../db/context";
import { q, nowStr } from "../db/q";
import type { JobType } from "../lib/jobs";

const ENV_KEYS = ["DB_DRIVER", "DATABASE_URL", "BILLING_ENABLED", "SIGNUP_FREE_CREDITS", "AI_BUDGET_MARGIN", "SPEND_CAP_USD", "SPEND_CAP_PER_USER_USD", "DAILY_GEN_QUOTA", "DAILY_ASSIST_QUOTA", "RATE_LIMIT_PER_USER_MIN", "MAX_ACTIVE_JOBS"];

before(async () => {
  delete process.env.CORTEX_USER;
  const { ensureCoursesLoaded } = await import("../lib/courses");
  await ensureCoursesLoaded();
});
after(async () => {
  const { closePostgres } = await import("../db/driver-postgres");
  await closePostgres();
  for (const k of ENV_KEYS) delete process.env[k];
});

/** Grille réelle, en centièmes (lib/billing/credits DEFAULT_COSTS ; une série au prix d'une préparation). */
const GRID: Record<Exclude<JobType, "ingest" | "drill" | "check">, number> = {
  exam: 1200, qcm: 1200, exercise: 200, "lab-exercise": 200, blueprint: 100, format: 100, prepare: 200, series: 200,
};
const TYPES = Object.keys(GRID) as Array<keyof typeof GRID>;
const ASSIST = 50;

const COURSE = "ml";
const inCourse = <T,>(user: string, fn: () => Promise<T>) => runWithUser(user, () => runWithCourse(COURSE, fn));

async function topUp(user: string, centi: number): Promise<void> {
  const { addTransaction } = await import("../lib/billing/credits");
  await addTransaction(user, centi, "test", `test:${user}:topup`);
}

async function balance(user: string): Promise<number> {
  const { ledgerBalanceCenti } = await import("../lib/billing/credits");
  return ledgerBalanceCenti(user);
}

/** Lignes du ledger d'une réservation : son débit et tout ce qui a été rendu dessus. */
async function ledgerOf(ref: string) {
  const { authAll } = await import("../db/auth-store");
  const { DELTA_CENTI } = await import("../lib/billing/credits");
  return authAll<{ ref: string; delta: number }>(
    `SELECT ref, ${DELTA_CENTI} AS delta FROM credit_transactions WHERE ref = ? OR ref LIKE ? OR ref LIKE ? ORDER BY id`,
    ref, `refund:${ref}%`, `offered:refund:${ref}%`,
  ).then((rows) => rows.map((r) => ({ ref: r.ref, delta: Number(r.delta) })));
}

async function creditRef(jobId: number): Promise<string> {
  const row = await q.get<{ credit_ref: string | null }>(`SELECT credit_ref FROM jobs WHERE id = ?`, jobId);
  assert.ok(row?.credit_ref, `le job ${jobId} doit porter la référence de son débit`);
  return row.credit_ref;
}

async function jobStatus(jobId: number): Promise<string | undefined> {
  return (await q.get<{ status: string }>(`SELECT status FROM jobs WHERE id = ?`, jobId))?.status;
}

const ABSENT_PID = 999_999;
/** Le worker du job est mort (aucun PID ici, plus de battement depuis 10 min) : la réconciliation le verra. */
async function workerDied(jobId: number): Promise<void> {
  await q.run(
    `UPDATE jobs SET status = 'running', pid = ?, worker_id = ?, heartbeat_at = ?, updated_at = ? WHERE id = ?`,
    ABSENT_PID, String(ABSENT_PID), nowStr(-10 * 60_000), nowStr(-10 * 60_000), jobId,
  );
}

for (const type of TYPES) {
  test(`${type} : un débit de ${GRID[type] / 100} crédit(s) au prix de la grille, un seul malgré le double clic, sous la ref du job`, async () => {
    const jobs = await import("../lib/jobs");
    const user = `usr_grid_${type}`;
    await topUp(user, 5000);
    await inCourse(user, async () => {
      const first = await jobs.createJobExclusive(type);
      assert.equal(first.existing, false);
      assert.equal(first.costCenti, GRID[type]);
      // Double clic / second onglet / retry HTTP pendant que le premier tourne : le même job, rien de plus.
      const second = await jobs.createJobExclusive(type);
      assert.deepEqual(second, { id: first.id, existing: true, costCenti: 0 });
      const ref = await creditRef(first.id);
      assert.deepEqual(await ledgerOf(ref), [{ ref, delta: -GRID[type] }]);
    });
    assert.equal(await balance(user), 5000 - GRID[type]);
  });

  test(`${type} : échec signalé deux fois → remboursé exactement une fois, débit et remboursement sous la même ref`, async () => {
    const jobs = await import("../lib/jobs");
    const user = `usr_fail_${type}`;
    await topUp(user, 5000);
    await inCourse(user, async () => {
      const { id } = await jobs.createJobExclusive(type);
      const ref = await creditRef(id);
      assert.equal(await jobs.recordJobFailure(id, "panne"), "failed");
      assert.equal(await jobs.recordJobFailure(id, "panne, signalée à nouveau"), "failed");
      assert.equal(await jobs.refundJobCredits({ id, type }, "failed"), 0, "un troisième passage ne rend rien");
      assert.deepEqual(await ledgerOf(ref), [{ ref, delta: -GRID[type] }, { ref: `refund:${ref}`, delta: GRID[type] }]);
    });
    assert.equal(await balance(user), 5000);
  });
}

// Le débit est idempotent par ref. Le quota du jour (gen_events), lui, compterait chaque rejeu : aucun
// chemin ne rejoue une ref aujourd'hui (chaque appel tire un UUID neuf, lib/jobs, drill-job, check-job,
// assistReserve) ; un double clic passe par createJobExclusive, qui rend la réservation perdue ET sa
// génération du jour (test plus haut). Si un appelant réutilise un jour une ref, voir gen_events.
test("réservation rejouée avec la même ref : un seul débit au ledger", async () => {
  const { reserveGeneration } = await import("../lib/billing/reserve");
  const user = "usr_replay";
  await topUp(user, 5000);
  const ref = `job:${user}:${COURSE}:replay`;
  const assistRef = `assist:${user}:replay`;
  await inCourse(user, async () => {
    for (let i = 0; i < 3; i++) {
      const r = await reserveGeneration({ bucket: "gen", kind: "exam", ref, costCenti: GRID.exam, jobSlot: true });
      assert.ok(r.ok, `rejeu ${i + 1} refusé`);
      const a = await reserveGeneration({ bucket: "assist", kind: "drill", ref: assistRef, costCenti: ASSIST });
      assert.ok(a.ok, `rejeu d'aide ${i + 1} refusé`);
    }
  });
  assert.deepEqual(await ledgerOf(ref), [{ ref, delta: -GRID.exam }]);
  assert.deepEqual(await ledgerOf(assistRef), [{ ref: assistRef, delta: -ASSIST }]);
  assert.equal(await balance(user), 5000 - GRID.exam - ASSIST);
});

test("annulation avant travail : rendue une fois ; le worker qui échoue ensuite et une seconde annulation ne rendent rien de plus", async () => {
  const jobs = await import("../lib/jobs");
  const user = "usr_cancel";
  await topUp(user, 5000);
  await inCourse(user, async () => {
    const { id } = await jobs.createJobExclusive("qcm");
    const ref = await creditRef(id);
    await jobs.cancelJob(id);
    assert.equal(await jobStatus(id), "canceled");
    assert.equal(await jobs.recordJobFailure(id, "tué par l'annulation"), "skipped");
    await jobs.cancelJob(id);
    assert.deepEqual(await ledgerOf(ref), [{ ref, delta: -GRID.qcm }, { ref: `refund:${ref}`, delta: GRID.qcm }]);
  });
  assert.equal(await balance(user), 5000);
});

test("worker mort puis repris (même réservation), mort à nouveau jusqu'à épuisement : un débit, un remboursement", async () => {
  const jobs = await import("../lib/jobs");
  const user = "usr_resume";
  await topUp(user, 5000);
  await inCourse(user, async () => {
    const { id } = await jobs.createJobExclusive("exam");
    const ref = await creditRef(id);
    await q.run(`UPDATE jobs SET attempts = 0, max_attempts = 2 WHERE id = ?`, id);
    // Deux reprises : la même réservation, aucun nouveau débit, rien de rendu.
    for (const attempt of [1, 2]) {
      await workerDied(id);
      await jobs.reconcileStaleJobs();
      assert.equal(await jobStatus(id), "queued", `reprise ${attempt}`);
      assert.equal(await creditRef(id), ref, "la reprise garde la réservation d'origine");
      assert.deepEqual(await ledgerOf(ref), [{ ref, delta: -GRID.exam }]);
    }
    // Troisième mort : tentatives épuisées, échec définitif, rendu par la réconciliation.
    await workerDied(id);
    await jobs.reconcileStaleJobs();
    assert.equal(await jobStatus(id), "error");
    // Le worker « mort » se réveille et signale son échec ; la réconciliation repasse : rien de plus.
    assert.equal(await jobs.recordJobFailure(id, "échec tardif du worker"), "failed");
    await jobs.reconcileStaleJobs();
    assert.deepEqual(await ledgerOf(ref), [{ ref, delta: -GRID.exam }, { ref: `refund:${ref}`, delta: GRID.exam }]);
  });
  assert.equal(await balance(user), 5000);
});

test("worker mort puis repris, puis échec signalé par le nouveau worker : un débit, un remboursement", async () => {
  const jobs = await import("../lib/jobs");
  const user = "usr_resume_fail";
  await topUp(user, 5000);
  await inCourse(user, async () => {
    const { id } = await jobs.createJobExclusive("qcm");
    const ref = await creditRef(id);
    await q.run(`UPDATE jobs SET attempts = 0, max_attempts = 2 WHERE id = ?`, id);
    await workerDied(id);
    await jobs.reconcileStaleJobs();
    assert.equal(await jobStatus(id), "queued");
    assert.equal(await jobs.claimJobStart(id), true, "le job repris redémarre sur la même réservation");
    assert.equal(await jobs.recordJobFailure(id, "échec après reprise"), "failed");
    assert.equal(await jobs.recordJobFailure(id, "échec après reprise, signalé à nouveau"), "failed");
    await jobs.reconcileStaleJobs();
    assert.deepEqual(await ledgerOf(ref), [{ ref, delta: -GRID.qcm }, { ref: `refund:${ref}`, delta: GRID.qcm }]);
  });
  assert.equal(await balance(user), 5000);
});

test("arrêt gracieux (SIGTERM) : job remis en file différé, repris par le conteneur suivant puis en échec → un débit, un remboursement", async () => {
  const jobs = await import("../lib/jobs");
  const user = "usr_drain";
  await topUp(user, 5000);
  await inCourse(user, async () => {
    const { id } = await jobs.createJobExclusive("exam");
    const ref = await creditRef(id);
    // Ce que la remise en file du drain écrit (arret-gracieux.test.ts) : en file, sans PID, différé.
    await q.run(`UPDATE jobs SET status = 'queued', pid = NULL, heartbeat_at = NULL, worker_id = 'deferred', attempts = 1, updated_at = ? WHERE id = ?`, nowStr(-10 * 60_000), id);
    await jobs.reconcileStaleJobs();
    assert.equal(await jobStatus(id), "queued", "un job différé n'est ni un zombie ni un échec");
    assert.deepEqual(await ledgerOf(ref), [{ ref, delta: -GRID.exam }], "la reprise ne débite rien de plus");
    assert.equal(await jobs.claimJobStart(id), true);
    assert.equal(await jobs.recordJobFailure(id, "échec dans le conteneur suivant"), "failed");
    assert.deepEqual(await ledgerOf(ref), [{ ref, delta: -GRID.exam }, { ref: `refund:${ref}`, delta: GRID.exam }]);
  });
  assert.equal(await balance(user), 5000);
});

test("job jamais démarré (spawn raté, sans PID) : erreur et remboursement par la réconciliation, une seule fois", async () => {
  const jobs = await import("../lib/jobs");
  const user = "usr_unstarted";
  await topUp(user, 5000);
  await inCourse(user, async () => {
    const { id } = await jobs.createJobExclusive("prepare");
    const ref = await creditRef(id);
    await q.run(`UPDATE jobs SET updated_at = ?, created_at = ? WHERE id = ?`, nowStr(-3 * 60_000), nowStr(-3 * 60_000), id);
    await jobs.reconcileStaleJobs();
    assert.equal(await jobStatus(id), "error");
    await jobs.reconcileStaleJobs();
    assert.equal(await jobs.recordJobFailure(id, "rejoué"), "failed");
    assert.deepEqual(await ledgerOf(ref), [{ ref, delta: -GRID.prepare }, { ref: `refund:${ref}`, delta: GRID.prepare }]);
  });
  assert.equal(await balance(user), 5000);
});

test("aide (drill, correction, indice, figure, analyses) : réponse inutilisable → rendue exactement, une seule fois même signalée deux fois", async () => {
  const { reserveGeneration, runAssistReserved, refundAssistFailure } = await import("../lib/billing/reserve");
  const user = "usr_assist_bad";
  await topUp(user, 5000);
  const ref = `assist:${user}:bad-output`;
  const bad = Object.assign(new Error("réponse illisible"), { code: "BAD_OUTPUT" });
  await inCourse(user, async () => {
    assert.ok((await reserveGeneration({ bucket: "assist", kind: "drill", ref, costCenti: ASSIST })).ok);
    await assert.rejects(() => runAssistReserved("drill", ref, async () => { throw bad; }), /illisible/);
    // L'échec remonte encore (job d'aide : runDrill puis le worker) : rien de plus.
    assert.equal(await refundAssistFailure("drill", ref, bad), 0);
  });
  assert.deepEqual(await ledgerOf(ref), [{ ref, delta: -ASSIST }, { ref: `refund:${ref}`, delta: ASSIST }]);
  assert.equal(await balance(user), 5000);
});

test("aide : panne du fournisseur (appel parti) → reste débitée, aucune ligne de remboursement", async () => {
  const { reserveGeneration, runAssistReserved } = await import("../lib/billing/reserve");
  const user = "usr_assist_down";
  await topUp(user, 5000);
  const ref = `assist:${user}:overloaded`;
  await inCourse(user, async () => {
    assert.ok((await reserveGeneration({ bucket: "assist", kind: "check-solution", ref, costCenti: ASSIST })).ok);
    await assert.rejects(() => runAssistReserved("check-solution", ref, async () => { throw Object.assign(new Error("529"), { code: "OVERLOADED" }); }));
  });
  assert.deepEqual(await ledgerOf(ref), [{ ref, delta: -ASSIST }]);
  assert.equal(await balance(user), 5000 - ASSIST);
});

test("aide en job abandonnée par son worker (mort) : rendue une seule fois, même si la règle des aides a déjà rendu", async () => {
  const jobs = await import("../lib/jobs");
  const { reserveGeneration, refundAssistFailure } = await import("../lib/billing/reserve");
  const user = "usr_assist_job";
  await topUp(user, 5000);
  await inCourse(user, async () => {
    const ref = `job:${user}:${COURSE}:drill-1`;
    assert.ok((await reserveGeneration({ bucket: "assist", kind: "drill", ref, costCenti: ASSIST })).ok);
    const { id } = await jobs.insertReservedJob("drill", JSON.stringify({ concept: "suites" }), ref);
    await refundAssistFailure("drill", ref, Object.assign(new Error("tronqué"), { code: "TRUNCATED" }));
    await q.run(`UPDATE jobs SET attempts = 2, max_attempts = 2 WHERE id = ?`, id);
    await workerDied(id);
    await jobs.reconcileStaleJobs();
    assert.equal(await jobStatus(id), "error");
    assert.deepEqual(await ledgerOf(ref), [{ ref, delta: -ASSIST }, { ref: `refund:${ref}`, delta: ASSIST }]);
  });
  assert.equal(await balance(user), 5000);
});
