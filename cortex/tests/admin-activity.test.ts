/**
 * CONSOLE ADMIN — le fil d'activité du cockpit : les événements récents de tous les comptes, du plus
 * récent au plus ancien, sans le propriétaire ni les personas de test (le bruit de ses propres
 * essais masquerait les vrais comptes), et relisible par morceaux (`after`) pour le direct.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buildActivity, type ActivityInput } from "../lib/admin/activity";

const t = (s: string) => Date.parse(`2026-12-05T${s}:00Z`);

function input(): ActivityInput {
  return {
    users: [
      { id: "owner", email: "ben@example.com", createdAt: t("08:00"), createdEstimated: false, method: "google", owner: true },
      { id: "u1", email: "a@example.com", createdAt: t("09:00"), createdEstimated: false, method: "email", owner: false },
      { id: "u2", email: "b@example.com", createdAt: null, createdEstimated: false, method: "google", owner: false },
      { id: "p1", email: "p@e2e.cortex.test", createdAt: t("09:30"), createdEstimated: false, method: "e2e", owner: false },
      { id: "u3", email: "c@example.com", createdAt: t("07:00"), createdEstimated: true, method: "google", owner: false },
    ],
    payments: [{ userId: "u1", kind: "pack", paidAt: t("09:10"), grossUsd: 36, netUsd: 34 }],
    jobs: [
      { owner: "u1", type: "exam", status: "done", created: t("09:20"), updated: t("09:40"), code: null, via: "mcp" },
      { owner: "u2", type: "qcm", status: "error", created: t("10:00"), updated: t("10:05"), code: "sources_failed", via: "web" },
      { owner: "u2", type: "ingest", status: "done", created: t("10:01"), updated: t("10:02"), code: null, via: null },
      { owner: "owner", type: "exam", status: "error", created: t("10:10"), updated: t("10:11"), code: "x", via: "web" },
    ],
    grants: [{ userId: "u2", at: t("09:50"), client: "Claude" }],
    courses: [{ userId: "u1", at: t("09:05") }],
    reports: [{ userId: "u1", at: t("10:20"), kind: "wrong_key" }],
  };
}

test("du plus récent au plus ancien, sans le propriétaire ni les personas de test", () => {
  const events = buildActivity(input(), { limit: 50 });
  assert.deepEqual(events.map((e) => `${e.kind}:${e.userId}`), [
    "report:u1",
    "failure:u2",
    "generation:u2",
    "mcp:u2",
    "generation:u1",
    "payment:u1",
    "course:u1",
    "signup:u1",
  ]);
  const failure = events.find((e) => e.kind === "failure")!;
  assert.equal(failure.code, "sources_failed");
  assert.equal(failure.jobType, "qcm");
  assert.equal(events.find((e) => e.kind === "payment")!.amountUsd, 36);
  assert.equal(events.find((e) => e.kind === "generation" && e.userId === "u1")!.via, "mcp");
  assert.equal(events[0].email, "a@example.com");
});

test("une inscription à date estimée n'est pas un événement ; l'import d'une source non plus", () => {
  const kinds = buildActivity(input(), { limit: 50 }).map((e) => `${e.kind}:${e.userId}`);
  assert.ok(!kinds.includes("signup:u3"));
  assert.ok(!kinds.some((k) => k.startsWith("generation:") && k.endsWith("ingest")));
  assert.equal(kinds.filter((k) => k === "generation:u2").length, 1, "le QCM, pas l'import");
});

test("limite et lecture par morceaux : seulement ce qui est plus récent que `after`", () => {
  assert.equal(buildActivity(input(), { limit: 3 }).length, 3);
  const fresh = buildActivity(input(), { limit: 50, after: t("10:00") });
  assert.deepEqual(fresh.map((e) => e.kind), ["report", "failure"]);
  // Identifiant stable d'un appel à l'autre : le direct s'en sert pour ne rien dédoubler.
  assert.equal(buildActivity(input(), { limit: 50 })[1].id, buildActivity(input(), { limit: 50, after: t("09:59") })[1].id);
});
