import assert from "node:assert/strict";
import { test } from "node:test";
import { parsePeriod } from "@/lib/admin/period";
import { readPosthogFacts } from "@/lib/admin/posthog-facts";

const now = Date.parse("2026-12-06T10:00:00Z");
const period = parsePeriod({ p: "7d" }, now);
const cfg = { ok: true as const, key: "k", projectId: "1", host: "https://eu.posthog.com" };

test("sans configuration : l'état le dit, aucune requête", async () => {
  let calls = 0;
  const r = await readPosthogFacts(period, { config: { ok: false, missing: ["POSTHOG_PERSONAL_API_KEY"] }, run: async () => { calls++; return { ok: true, rows: [] }; } });
  assert.deepEqual(r, { status: "unconfigured", missing: ["POSTHOG_PERSONAL_API_KEY"] });
  assert.equal(calls, 0);
});

test("visiteurs rangés dans les tranches de la période (et de la précédente), sources triées", async () => {
  const queries: string[] = [];
  const day = (i: number) => period.buckets[i] / 1000;
  const prevDay = (i: number) => period.prevBuckets[i] / 1000;
  const r = await readPosthogFacts(period, {
    config: cfg,
    run: async (q) => {
      queries.push(q);
      if (q.includes("AS b")) return { ok: true, rows: [{ b: day(0), n: 4 }, { b: day(6), n: 2 }, { b: prevDay(3), n: 7 }, { b: 0, n: 99 }] };
      if (q.includes("'signup'")) return { ok: true, rows: [{ src: "google", n: 2 }] };
      if (q.includes("src")) return { ok: true, rows: [{ src: "$direct", n: 5 }, { src: "news.ycombinator.com", n: 3 }] };
      return { ok: true, rows: [{ n: 6 }] };
    },
  });
  assert.equal(r.status, "ok");
  if (r.status !== "ok") return;
  assert.deepEqual(r.visitors, [4, 0, 0, 0, 0, 0, 2], "hors période ignoré");
  assert.deepEqual(r.prevVisitors, [0, 0, 0, 7, 0, 0, 0]);
  assert.equal(r.visitorsTotal, 6, "uniques sur la période, pas la somme des jours");
  assert.deepEqual(r.referrers, [{ key: "$direct", n: 5 }, { key: "news.ycombinator.com", n: 3 }]);
  assert.deepEqual(r.signupSources, [{ key: "google", n: 2 }]);
  assert.ok(queries.every((q) => !/\$\{|undefined|NaN/.test(q)), "requêtes entièrement écrites");
  assert.ok(queries.some((q) => q.includes("toDateTime('2026-11-") && q.includes("'UTC')")), "bornes en UTC, période précédente comprise");
});

test("une requête en échec : la section PostHog le dit, sans casser la page", async () => {
  const r = await readPosthogFacts(period, { config: cfg, run: async (q) => (q.includes("'signup'") ? { ok: false, error: "PostHog a répondu HTTP 401" } : { ok: true, rows: [] }) });
  assert.deepEqual(r, { status: "error", error: "PostHog a répondu HTTP 401" });
});
