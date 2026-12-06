import assert from "node:assert/strict";
import { test } from "node:test";
import { parsePeriod, zurichMonth } from "../lib/admin/period";
import { computeRetention } from "../lib/admin/retention";
import type { FactUser } from "../lib/admin/types";

const D = 86_400_000;
const t = (s: string) => Date.parse(s);
const now = t("2026-12-06T10:00:00Z");
const user = (id: string, created: string, extra: Partial<FactUser> = {}): FactUser => ({
  id, email: null, createdAt: t(created), createdEstimated: false, method: "google",
  internal: false, owner: false, mcp: false, country: null, plan: null, lastActiveAt: null, firstGenerationAt: null, ...extra,
});

test("mois de Zurich : le 1er à minuit heure locale, mois suivants et précédents", () => {
  assert.equal(new Date(zurichMonth(t("2026-12-06T10:00:00Z"))).toISOString(), "2026-11-30T23:00:00.000Z");
  assert.equal(new Date(zurichMonth(t("2026-12-06T10:00:00Z"), -6)).toISOString(), "2026-05-31T22:00:00.000Z", "heure d'été");
});

test("cohortes hebdomadaires : S+k = actif entre 7k et 7k+7 jours après son inscription ; semaine pas finie = vide", () => {
  // Deux inscrits la semaine du lundi 2 novembre, un la semaine du 30 novembre (en cours).
  const users = [user("a", "2026-11-02T09:00:00Z"), user("b", "2026-11-04T09:00:00Z"), user("c", "2026-12-01T09:00:00Z"), user("x", "2026-11-03T09:00:00Z", { internal: true })];
  const at = (id: string, created: string, days: number) => ({ userId: id, at: t(created) + days * D });
  const activity = [at("a", "2026-11-02T09:00:00Z", 0), at("a", "2026-11-02T09:00:00Z", 8), at("a", "2026-11-02T09:00:00Z", 22), at("b", "2026-11-04T09:00:00Z", 1), at("b", "2026-11-04T09:00:00Z", 22), at("x", "2026-11-03T09:00:00Z", 9)];
  const r = computeRetention({ users, activity, costs: [] }, parsePeriod({ p: "30d" }, now), now);
  const nov2 = r.weekly.find((c) => new Date(c.start).toISOString() === "2026-11-01T23:00:00.000Z")!;
  assert.equal(nov2.size, 2, "interne exclu");
  assert.deepEqual(nov2.cells.slice(0, 4).map((c) => c && [c.active, c.rate]), [[2, 1], [1, 0.5], [0, 0], [2, 1]]);
  assert.equal(nov2.cells[4], null, "S+4 du 4 novembre (jours 28 à 35) pas encore close le 6 décembre");
  const last = r.weekly.at(-1)!;
  assert.equal(last.size, 1);
  assert.equal(last.cells[0], null, "la semaine en cours n'a pas fini sa S0");
  assert.equal(r.weekly.length, 12);
  assert.equal(r.monthly.length, 6);
});

test("DAU / WAU / MAU, stickiness et actifs par tranche", () => {
  const users = [user("a", "2026-10-01T09:00:00Z"), user("b", "2026-10-01T09:00:00Z")];
  const activity = [
    { userId: "a", at: now - 2 * 3600_000 }, { userId: "a", at: now - 3 * D }, { userId: "b", at: now - 20 * D },
  ];
  const r = computeRetention({ users, activity, costs: [{ userId: "b", at: now - 3 * D }] }, parsePeriod({ p: "7d" }, now), now);
  assert.deepEqual([r.dau, r.wau, r.mau], [1, 2, 2]);
  assert.equal(r.series.reduce((x, y) => x + y, 0), 3, "a aujourd'hui, a et b il y a 3 jours (coût = activité)");
  assert.equal(r.stickiness, (1 + 2 + 1) / 30 / 2, "moyenne des actifs par jour sur 30 jours ÷ MAU");
});

test("cohorte du mois en cours : vide tant que le mois n'est pas fini, même un 31 (mois plus long que la fenêtre de 30 jours)", () => {
  const dec31 = t("2026-12-31T12:00:00Z");
  const users = [user("a", "2026-12-01T00:30:00Z"), user("o", "2026-10-01T09:00:00Z")];
  const r = computeRetention({ users, activity: [{ userId: "a", at: t("2026-12-02T09:00:00Z") }], costs: [] }, parsePeriod({ p: "30d" }, dec31), dec31);
  const current = r.monthly.at(-1)!;
  assert.equal(current.size, 1);
  assert.deepEqual(current.cells, current.cells.map(() => null), "d'autres comptes peuvent encore s'inscrire aujourd'hui");
  assert.notEqual(r.monthly.find((c) => c.size === 1 && c.start < t("2026-11-01T00:00:00Z"))?.cells[0], null, "un mois fini se remplit");
});
