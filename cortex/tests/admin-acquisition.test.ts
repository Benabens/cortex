import assert from "node:assert/strict";
import { test } from "node:test";
import { computeAcquisition } from "../lib/admin/acquisition";
import { parsePeriod } from "../lib/admin/period";
import type { FactPayment, FactUser } from "../lib/admin/types";

const H = 3600_000;
const t = (s: string) => Date.parse(s);
const now = t("2026-12-06T10:00:00Z");
const period = parsePeriod({ p: "7d" }, now);
const user = (id: string, created: string, extra: Partial<FactUser> = {}): FactUser => ({
  id, email: `${id}@example.com`, createdAt: t(created), createdEstimated: false, method: "google",
  internal: false, owner: false, mcp: false, country: "CH", plan: null, lastActiveAt: null, firstGenerationAt: null, ...extra,
});
const gen = (userId: string, at: number) => ({ userId, kind: "qcm", via: "web" as const, at });
const pay = (userId: string, at: number, netUsd: number): FactPayment => ({ userId, kind: "pack", paidAt: at, grossUsd: netUsd, netUsd });

const a = t("2026-12-02T08:00:00Z");
const facts = {
  users: [
    user("a", "2026-12-02T08:00:00Z", { firstGenerationAt: a + 2 * H, method: "email", country: "FR" }),
    user("b", "2026-12-03T08:00:00Z"),
    user("c", "2026-12-04T08:00:00Z", { firstGenerationAt: t("2026-12-04T09:00:00Z"), country: null }),
    user("d", "2026-12-04T08:00:00Z", { internal: true, firstGenerationAt: t("2026-12-04T09:00:00Z") }),
    user("e", "2026-11-27T08:00:00Z"),
    user("f", "2026-12-05T08:00:00Z", { createdEstimated: true }),
  ],
  courses: [{ userId: "a", at: a + H }, { userId: "b", at: t("2026-12-03T13:00:00Z") }, { userId: "e", at: t("2026-11-27T09:00:00Z") }, { userId: "d", at: a }],
  generations: [
    gen("a", a + 2 * H), gen("a", a + 26 * H), gen("c", t("2026-12-04T09:00:00Z")), gen("d", a),
    // Préparer un cours puis demander un indice n'est pas « revenir générer ».
    { ...gen("c", t("2026-12-04T08:30:00Z")), kind: "prepare" }, { ...gen("c", t("2026-12-04T10:00:00Z")), kind: "aide:hint" },
  ],
  payments: [pay("a", a + 30 * H, 9), pay("b", a + 40 * H, 0)],
};

test("inscriptions de la période : comptes clients datés, par tranche, et la période précédente", () => {
  const r = computeAcquisition(facts, period);
  assert.equal(r.total, 3, "ni interne ni date estimée");
  assert.equal(r.prevTotal, 1);
  assert.equal(r.signups.reduce((x, y) => x + y, 0), 3);
  assert.equal(r.signups.length, period.buckets.length);
  assert.deepEqual(r.methods, [{ key: "google", n: 2 }, { key: "email", n: 1 }]);
  assert.deepEqual(r.countries, [{ key: "CH", n: 1 }, { key: "FR", n: 1 }, { key: "", n: 1 }], "pays inconnu en dernier");
});

test("entonnoir de la cohorte : étapes emboîtées, délai médian depuis l'inscription", () => {
  const { funnel, prevFunnel } = computeAcquisition(facts, period);
  assert.deepEqual(funnel.steps.map((s) => [s.key, s.n]), [["signup", 3], ["course", 3], ["generation", 2], ["second", 1]],
    "une génération sans cours à soi compte comme un cours (un cours partagé)");
  assert.deepEqual(funnel.steps.map((s) => s.medianHours), [null, 1, 1.5, 26]);
  assert.equal(funnel.paid, 1, "un paiement remboursé en entier ne compte pas");
  assert.deepEqual(prevFunnel?.steps.map((s) => s.n), [1, 1, 0, 0]);
});

test("sans comparaison : pas de période précédente", () => {
  const r = computeAcquisition(facts, parsePeriod({ p: "7d", cmp: "none" }, now));
  assert.equal(r.prevTotal, null);
  assert.equal(r.prevFunnel, null);
  assert.deepEqual(r.prevSignups, []);
});
