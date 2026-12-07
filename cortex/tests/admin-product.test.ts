import assert from "node:assert/strict";
import { test } from "node:test";
import { parsePeriod } from "../lib/admin/period";
import { computeProduct, PRODUCT_KINDS } from "../lib/admin/product";
import type { FactUser } from "../lib/admin/types";

const t = (s: string) => Date.parse(s);
const now = t("2026-12-06T10:00:00Z");
const period = parsePeriod({ p: "7d" }, now);
const user = (id: string, extra: Partial<FactUser> = {}): FactUser => ({
  id, email: null, createdAt: t("2026-10-01T00:00:00Z"), createdEstimated: false, method: "google",
  internal: false, owner: false, mcp: false, country: null, plan: null, lastActiveAt: null, firstGenerationAt: null, ...extra,
});
const gen = (userId: string, kind: string, via: "web" | "mcp" | null, at: string) => ({ userId, kind, via, at: t(at) });
const job = (owner: string, type: string, status: string, created: string, minutes: number, code: string | null = null) => {
  const c = t(created);
  return { owner, type, status, created: c, updated: c + minutes * 60_000, alive: c, code, shortfall: null, ref: null, via: null };
};

const facts = {
  users: [user("a"), user("b"), user("z", { internal: true })],
  generations: [
    gen("a", "exam", "web", "2026-12-02T09:00:00Z"), gen("a", "qcm", "mcp", "2026-12-03T09:00:00Z"), gen("b", "series", "mcp", "2026-12-04T09:00:00Z"),
    gen("b", "aide:figure", null, "2026-12-04T10:00:00Z"), gen("z", "exam", "web", "2026-12-04T09:00:00Z"), gen("a", "exam", "web", "2026-11-25T09:00:00Z"),
    // Ce que facts.ts écrit vraiment : aides préfixées « aide: » (bucket assist), préparation à part.
    gen("a", "aide:hint", "web", "2026-12-03T10:00:00Z"), gen("a", "aide:hint", "web", "2026-12-03T11:00:00Z"), gen("b", "aide:drill", "mcp", "2026-12-04T12:00:00Z"),
    gen("b", "prepare", "web", "2026-12-01T09:00:00Z"), gen("b", "brand-new", "web", "2026-12-05T09:00:00Z"),
  ],
  jobs: [
    job("a", "exam", "done", "2026-12-02T09:00:00Z", 10), job("a", "exam", "done", "2026-12-03T09:00:00Z", 30), job("b", "exam", "error", "2026-12-04T09:00:00Z", 5, "llm_timeout"),
    job("b", "qcm", "error", "2026-12-04T11:00:00Z", 2, "llm_timeout"), job("b", "prepare", "error", "2026-12-05T09:00:00Z", 1, null), job("a", "qcm", "running", "2026-12-06T09:00:00Z", 1),
    job("z", "exam", "error", "2026-12-04T09:00:00Z", 1, "boom"),
  ],
  reports: [
    { userId: "a", at: t("2026-12-03T10:00:00Z"), kind: "qcm" }, { userId: "z", at: t("2026-12-03T10:00:00Z"), kind: "qcm" },
    { userId: "a", at: t("2026-12-03T10:00:00Z"), kind: "open" }, { userId: "b", at: t("2026-12-04T10:00:00Z"), kind: "part" },
  ],
  courses: [{ userId: "a", at: t("2026-12-01T10:00:00Z") }, { userId: "b", at: t("2026-11-20T10:00:00Z") }],
  activity: [{ userId: "a", at: t("2026-12-02T09:00:00Z") }, { userId: "b", at: t("2026-12-04T09:00:00Z") }],
  costs: [],
};

test("générations de la période par famille, canal et adoption ; ni aides ni préparation ; comptes internes exclus", () => {
  const r = computeProduct(facts, period);
  assert.equal(r.total, 4, "examen, QCM, série, et un type inconnu ; pas les aides ni la préparation");
  assert.equal(r.prevTotal, 1);
  const tot = (k: string) => r.byKind[PRODUCT_KINDS.indexOf(k as never)].reduce((x, y) => x + y, 0);
  assert.deepEqual(["exam", "qcm", "exercise", "other"].map(tot), [1, 1, 1, 1], "série = exercices, type inconnu = autres");
  assert.deepEqual([r.channel.web.reduce((x, y) => x + y), r.channel.mcp.reduce((x, y) => x + y), r.channel.unknown], [2, 2, 0]);
  assert.equal(r.mcpShare, 0.5, "part de l'assistant parmi les générations au canal connu");
  assert.deepEqual(r.adoption.find((x) => x.key === "exam"), { key: "exam", users: 1, share: 0.5 });
  assert.deepEqual(r.adoption.find((x) => x.key === "aide:hint"), { key: "aide:hint", users: 1, share: 0.5 }, "deux indices, un seul compte");
  assert.deepEqual(r.adoption.filter((x) => x.key.startsWith("aide:")).map((x) => x.key), ["aide:drill", "aide:figure", "aide:hint"], "aides vues sur la période seulement");
  assert.ok(!r.adoption.some((x) => (x.key as string) === "prepare"), "la préparation d'un cours n'est pas une adoption");
  assert.equal(r.courses, 1);
});

test("jobs terminés dans la période : réussite, durées, causes d'échec ; signalements pour 100 générations", () => {
  const r = computeProduct(facts, period);
  const exam = r.jobs.find((j) => j.type === "exam")!;
  assert.deepEqual([exam.finished, exam.failed, exam.successRate, exam.medianMinutes], [3, 1, 2 / 3, 20], "durée médiane des réussis");
  assert.equal(r.jobs.find((j) => j.type === "qcm")!.finished, 1, "un job en cours n'est pas terminé");
  assert.deepEqual(r.failures.map((x) => [x.code, x.n, x.types]), [["llm_timeout", 2, ["exam", "qcm"]], [null, 1, ["prepare"]]]);
  assert.deepEqual(r.reports, [{ kind: "written", n: 2, per100: 100 }, { kind: "qcm", n: 1, per100: 100 }],
    "question ouverte et partie de question composée = écrit (examens et exercices), rapportées aux générations écrites");
});
