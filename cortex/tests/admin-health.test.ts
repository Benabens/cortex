import assert from "node:assert/strict";
import { test } from "node:test";
import { computeHealth, infraChecks, latencyStats, type InfraSnapshot } from "../lib/admin/health";
import type { FactJob } from "../lib/admin/jobs";
import { parsePeriod } from "../lib/admin/period";

const M = 60_000;
const t = (s: string) => Date.parse(s);
const now = t("2026-12-06T10:00:00Z");
const period = parsePeriod({ p: "7d" }, now);
const job = (type: string, status: string, created: string, minutes: number, extra: Partial<FactJob> = {}): FactJob => {
  const c = t(created);
  return { owner: "u", type, status, created: c, updated: c + minutes * M, alive: c + minutes * M, started: null, attempts: 0, code: null, shortfall: null, ref: null, via: null, ...extra };
};

const jobs: FactJob[] = [
  job("exam", "queued", "2026-12-06T09:40:00Z", 0),
  job("qcm", "queued", "2026-12-06T09:55:00Z", 0),
  job("exam", "running", "2026-12-06T09:50:00Z", 5), // battement il y a 5 min : vivant
  job("qcm", "verifying", "2026-12-06T07:00:00Z", 30), // dernier signe de vie à 7 h 30 : bloqué
  job("prepare", "compiling", "2026-12-06T08:30:00Z", 10), // 8 h 40 : bloqué
  job("exam", "done", "2026-12-06T08:00:00Z", 10),
  job("exam", "done", "2026-12-05T08:00:00Z", 30),
  job("exam", "error", "2026-12-06T06:00:00Z", 5),
  job("qcm", "done", "2026-12-04T08:00:00Z", 6),
  job("prepare", "error", "2026-12-06T05:00:00Z", 1),
  job("exam", "canceled", "2026-12-06T05:00:00Z", 1),
  job("exam", "done", "2026-11-20T08:00:00Z", 99), // hors période
  job("qcm", "running", "2026-12-06T09:00:00Z", 1, { created: 0, updated: 0, alive: 0 }), // horodatage illisible : en cours, jamais « bloqué »
];

test("santé des jobs : file, en cours, bloqués (sans signe de vie depuis le seuil), échecs des générations sur 24 h", () => {
  const h = computeHealth({ jobs }, period, now, { stuckMinutes: 60 });
  assert.equal(h.queued, 2);
  assert.equal(h.oldestQueuedMinutes, 20);
  assert.equal(h.running, 4, "running, verifying et compiling");
  assert.deepEqual(h.stuck, [{ type: "qcm", minutes: 150 }, { type: "prepare", minutes: 80 }], "le plus ancien d'abord");
  assert.deepEqual(h.fail24h, { failed: 1, finished: 2, rate: 0.5 }, "générations seulement (la préparation n'en est pas), annulés ignorés");
});

test("santé des jobs : terminés et échecs par tranche de la période, et par type", () => {
  const h = computeHealth({ jobs }, period, now, { stuckMinutes: 60 });
  assert.equal(h.outcomes.done.reduce((a, b) => a + b, 0), 3);
  assert.equal(h.outcomes.failed.reduce((a, b) => a + b, 0), 2);
  assert.equal(h.outcomes.done.length, period.buckets.length);
  const exam = h.types.find((x) => x.type === "exam")!;
  assert.deepEqual([exam.queued, exam.running, exam.stuck, exam.finished, exam.failed, exam.p50Minutes], [1, 1, 0, 3, 1, 20]);
  assert.deepEqual(h.types.map((x) => x.type), ["exam", "qcm", "prepare"], "les plus actifs d'abord");
  assert.equal(h.types.find((x) => x.type === "prepare")!.stuck, 1);
});

test("comptes internes (propriétaire, démo, tests) : hors des échecs et des durées, comptés à part", () => {
  const users = [{ id: "client", internal: false }, { id: "ben", internal: true }, { id: "demo", internal: true }];
  const mine = [
    job("qcm", "done", "2026-12-06T08:00:00Z", 8, { owner: "client" }),
    job("qcm", "error", "2026-12-06T07:00:00Z", 3, { owner: "ben" }),
    job("qcm", "error", "2026-12-06T07:30:00Z", 3, { owner: "ben" }),
    job("qcm", "done", "2026-12-06T06:00:00Z", 41, { owner: "demo" }),
    job("exam", "running", "2026-12-06T09:55:00Z", 1, { owner: "ben" }),
  ];
  const h = computeHealth({ jobs: mine, users }, period, now, { stuckMinutes: 60 });
  assert.deepEqual(h.fail24h, { failed: 0, finished: 1, rate: 0 }, "seule la génération du client compte");
  assert.deepEqual(h.internal24h, { failed: 2, finished: 3 }, "les comptes internes, à part");
  const qcm = h.types.find((x) => x.type === "qcm")!;
  assert.deepEqual([qcm.finished, qcm.failed, qcm.p50Minutes], [1, 0, 8], "41 min du compte démo hors de la médiane");
  assert.deepEqual(qcm.internal, { finished: 3, failed: 2 });
  assert.equal(h.outcomes.failed.reduce((a, b) => a + b, 0), 0, "le graphique des terminés est celui des clients");
  assert.equal(h.running, 1, "en cours : tous les comptes (une panne touche tout le monde)");
});

test("durée d'un job : la dernière tentative, sans le temps perdu en reprise", () => {
  const resumed = job("qcm", "done", "2026-12-06T06:00:00Z", 70, { attempts: 1, started: t("2026-12-06T07:02:00Z") });
  const fresh = job("qcm", "done", "2026-12-06T08:00:00Z", 9, { started: t("2026-12-06T08:01:00Z") });
  const oldResumed = job("qcm", "done", "2026-12-05T08:00:00Z", 69, { attempts: 1 }); // avant la colonne started_at : durée inconnue
  const oldFresh = job("qcm", "done", "2026-12-05T09:00:00Z", 6); // jamais repris : création → fin, comme avant
  const h = computeHealth({ jobs: [resumed, fresh, oldResumed, oldFresh], users: [] }, period, now, { stuckMinutes: 60 });
  const qcm = h.types.find((x) => x.type === "qcm")!;
  assert.equal(qcm.finished, 4, "tous comptés comme terminés");
  // 8 min (dernière tentative de 7 h 02 à 7 h 10), 8 min (8 h 01 → 8 h 09), 6 min ; le repris sans départ connu est écarté.
  assert.equal(qcm.p50Minutes, 8);
  assert.equal(qcm.p90Minutes, 8);
});

test("filtre « depuis la génération seule » : seuls les jobs créés depuis comptent dans les terminés", () => {
  const since = t("2026-12-06T00:00:00Z");
  const h = computeHealth({ jobs }, period, now, { stuckMinutes: 60 }, { since });
  const exam = h.types.find((x) => x.type === "exam")!;
  assert.deepEqual([exam.finished, exam.failed, exam.p50Minutes], [2, 1, 10], "l'examen du 5/12 n'y est plus");
  assert.equal(h.types.find((x) => x.type === "qcm")?.finished ?? 0, 0);
  assert.equal(h.queued, 2, "la file et les jobs en cours restent ceux de maintenant");
});

test("sans job : rien d'inventé", () => {
  const h = computeHealth({ jobs: [] }, period, now, { stuckMinutes: 60 });
  assert.deepEqual([h.queued, h.oldestQueuedMinutes, h.running, h.stuck.length, h.fail24h.rate, h.types.length], [0, null, 0, 0, null, 0]);
});

test("latence du modèle : médiane et 95e centile par site d'appel et par tranche", () => {
  const at = (s: string) => t(s);
  const calls = [
    ...[100, 200, 300, 400, 10_000].map((ms) => ({ site: "exam.write", ms, at: at("2026-12-05T09:00:00Z") })),
    { site: "qcm.audit", ms: 50, at: at("2026-12-06T09:00:00Z") },
    { site: null, ms: 70, at: at("2026-12-06T09:00:00Z") },
    { site: "exam.write", ms: 1, at: at("2026-11-01T09:00:00Z") }, // hors période
  ];
  const l = latencyStats(calls, period);
  assert.equal(l.calls, 7);
  assert.equal(l.p50, 200);
  const exam = l.bySite.find((x) => x.site === "exam.write")!;
  assert.deepEqual([exam.calls, exam.p50, exam.max], [5, 300, 10_000]);
  assert.ok(exam.p95! > 7_000 && exam.p95! < 10_000, "interpolé entre les deux derniers");
  assert.deepEqual(l.bySite.map((x) => x.site), ["exam.write", "qcm.audit", null], "les plus appelés d'abord, site inconnu compris");
  assert.equal(l.p95Series.length, period.buckets.length);
  assert.equal(l.p95Series.filter((v) => v !== null).length, 2, "une tranche sans appel reste vide, pas 0");
});

const snap = (extra: Partial<InfraSnapshot> = {}): InfraSnapshot => ({
  db: { ok: true, driver: "postgres", mb: 500, limitMb: 1000, ratio: 0.8 },
  volume: { free: 40, total: 100 },
  minFreeRatio: 0.1,
  backup: { day: "2026-12-06", ageMs: 3 * 3_600_000, maxMs: 30 * 3_600_000 },
  llm: true, sandbox: false, pythonWasm: true, latex: true,
  models: { state: "ok", findings: [], checkedAt: "2026-12-06T08:00:00.000Z" },
  ...extra,
});

test("infrastructure : chaque composant a un niveau, jamais deviné", () => {
  const level = (s: InfraSnapshot, key: string) => infraChecks(s).find((c) => c.key === key)?.level;
  assert.ok(infraChecks(snap()).every((c) => c.level === "ok"), "tout va bien");
  assert.equal(level(snap({ db: { ok: true, driver: "postgres", mb: 850, limitMb: 1000, ratio: 0.8 } }), "db"), "warning");
  assert.equal(level(snap({ db: { ok: true, driver: "postgres", mb: 1200, limitMb: 1000, ratio: 0.8 } }), "db"), "critical");
  assert.equal(level(snap({ db: { ok: false, driver: "postgres", mb: null, limitMb: 0, ratio: 0.8 } }), "db"), "critical");
  assert.equal(level(snap({ db: { ok: true, driver: "sqlite", mb: null, limitMb: 0, ratio: 0.8 } }), "db"), "ok", "taille non mesurée : pas une alerte");
  assert.equal(level(snap({ volume: { free: 15, total: 100 } }), "volume"), "warning", "sous le double de la marge des envois");
  assert.equal(level(snap({ volume: { free: 5, total: 100 } }), "volume"), "critical", "envois refusés");
  assert.equal(level(snap({ volume: null }), "volume"), "unknown");
  assert.equal(level(snap({ backup: { day: "2026-12-04", ageMs: 40 * 3_600_000, maxMs: 30 * 3_600_000 } }), "backup"), "warning");
  assert.equal(level(snap({ backup: null }), "backup"), "unknown", "aucune sauvegarde prouvée (local)");
  assert.equal(level(snap({ llm: false }), "llm"), "critical");
  assert.equal(level(snap({ sandbox: false, pythonWasm: false }), "sandbox"), "warning", "vérification par exécution coupée");
  assert.equal(level(snap({ latex: false }), "latex"), "critical", "plus de PDF");
  // Version des modèles : un successeur est une attention, une liste non lue n'est pas devinée.
  const newer = { aliases: ["haiku"], used: "claude-haiku-5-5", newer: { id: "claude-haiku-6", created_at: "2026-12-01T00:00:00Z" }, gone: false };
  const models = infraChecks(snap({ models: { state: "ok", findings: [newer], checkedAt: "2026-12-06T08:00:00.000Z" } })).find((c) => c.key === "models");
  assert.equal(models?.level, "warning");
  assert.equal(models?.detail, "claude-haiku-5-5 → claude-haiku-6");
  assert.equal(level(snap({ models: { state: "unknown", why: "liste des modèles de l'API non lue" } }), "models"), "unknown");
  assert.equal(level(snap({ models: undefined }), "models"), "unknown");
});
