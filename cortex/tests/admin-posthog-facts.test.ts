import assert from "node:assert/strict";
import { test } from "node:test";
import { parsePeriod } from "@/lib/admin/period";
import { clearAdminCache } from "@/lib/admin/cache";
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

test("visites de la landing (landing_viewed) rangées dans les tranches, sources par UTM puis référent", async () => {
  const queries: string[] = [];
  const day = (i: number) => period.buckets[i] / 1000;
  const prevDay = (i: number) => period.prevBuckets[i] / 1000;
  const r = await readPosthogFacts(period, {
    config: cfg,
    run: async (q) => {
      queries.push(q);
      if (q.includes("AS b")) return { ok: true, rows: [{ b: day(0), n: 4 }, { b: day(6), n: 2 }, { b: prevDay(3), n: 7 }, { b: 0, n: 99 }] };
      if (q.includes("src")) return { ok: true, rows: [{ src: "$direct", n: 5 }, { src: "news.ycombinator.com", n: 3 }, { src: "x", n: 0 }] };
      return { ok: true, rows: [{ n: 6 }] };
    },
  });
  assert.equal(r.status, "ok");
  if (r.status !== "ok") return;
  assert.deepEqual(r.visits, [4, 0, 0, 0, 0, 0, 2], "hors période ignoré");
  assert.deepEqual(r.prevVisits, [0, 0, 0, 7, 0, 0, 0]);
  assert.equal(r.visitsTotal, 6);
  assert.deepEqual(r.sources, [{ key: "$direct", n: 5 }, { key: "news.ycombinator.com", n: 3 }], "sources vides retirées");
  assert.equal(queries.length, 3);
  // La landing n'envoie que « landing_viewed », sans profil de personne (identifiant tiré à chaque
  // page) : compter des personnes ou des « $pageview » de l'app mesurerait autre chose.
  assert.ok(queries.every((q) => q.includes("event = 'landing_viewed'") && !q.includes("person")), "visites de la landing, jamais des personnes");
  assert.ok(queries.some((q) => q.indexOf("properties.utm_source") >= 0 && q.indexOf("properties.utm_source") < q.indexOf("properties.$referring_domain")), "UTM avant le référent");
  assert.ok(queries.every((q) => !/\$\{|undefined|NaN/.test(q)), "requêtes entièrement écrites");
  assert.ok(queries.some((q) => q.includes("toDateTime('2026-11-") && q.includes("'UTC')")), "bornes en UTC, période précédente comprise");
});

test("une requête en échec : la section PostHog le dit, sans casser la page", async () => {
  const r = await readPosthogFacts(period, { config: cfg, run: async (q) => (q.includes("src") ? { ok: false, error: "PostHog a répondu HTTP 401" } : { ok: true, rows: [] }) });
  assert.deepEqual(r, { status: "error", error: "PostHog a répondu HTTP 401" });
});

test("une panne PostHog n'est pas gardée en cache (la page suivante réessaie) ; une lecture réussie l'est", async () => {
  clearAdminCache();
  const saved = { key: process.env.POSTHOG_PERSONAL_API_KEY, id: process.env.POSTHOG_PROJECT_ID };
  const realFetch = globalThis.fetch;
  let calls = 0;
  let up = false;
  process.env.POSTHOG_PERSONAL_API_KEY = "phx_test";
  process.env.POSTHOG_PROJECT_ID = "1";
  globalThis.fetch = async () => {
    calls++;
    return up ? new Response(JSON.stringify({ columns: ["n"], results: [[3]] }), { status: 200 }) : new Response("", { status: 503 });
  };
  try {
    assert.deepEqual(await readPosthogFacts(period), { status: "error", error: "PostHog a répondu HTTP 503" });
    up = true;
    assert.equal((await readPosthogFacts(period)).status, "ok", "panne oubliée : nouvel essai");
    up = false;
    const before = calls;
    assert.equal((await readPosthogFacts(period)).status, "ok", "réussite gardée");
    assert.equal(calls, before, "aucune requête de plus");
  } finally {
    globalThis.fetch = realFetch;
    if (saved.key === undefined) delete process.env.POSTHOG_PERSONAL_API_KEY; else process.env.POSTHOG_PERSONAL_API_KEY = saved.key;
    if (saved.id === undefined) delete process.env.POSTHOG_PROJECT_ID; else process.env.POSTHOG_PROJECT_ID = saved.id;
    clearAdminCache();
  }
});
