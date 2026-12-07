import assert from "node:assert/strict";
import { test } from "node:test";
import { readSentryIssues, sentryConfig } from "@/lib/admin/sentry";

const TOKEN = "sntryu_testtoken_not_real_0123456789";
const read = sentryConfig({ SENTRY_API_TOKEN: TOKEN, SENTRY_ORG: "benabens", SENTRY_PROJECT: "cortex-app", SENTRY_API_HOST: "https://de.sentry.io" });
if (!read.ok) throw new Error("configuration de test invalide");
const cfg = read;
type Fetch = typeof globalThis.fetch;

test("configuration : jeton, organisation et projet viennent de l'env, la page sait ce qui manque", () => {
  assert.deepEqual(sentryConfig({}), { ok: false, missing: ["SENTRY_API_TOKEN", "SENTRY_ORG", "SENTRY_PROJECT"] });
  assert.deepEqual(sentryConfig({ SENTRY_API_TOKEN: TOKEN, SENTRY_ORG: "ben/../x", SENTRY_PROJECT: "cortex-app" }), { ok: false, missing: ["SENTRY_ORG"] }, "un slug hors [a-z0-9-] est refusé");
  const plain = sentryConfig({ SENTRY_API_TOKEN: TOKEN, SENTRY_ORG: "o", SENTRY_PROJECT: "p", SENTRY_API_HOST: "http://insecure.example" });
  assert.equal(plain.ok && plain.host, "https://sentry.io", "un hôte non https est ignoré");
});

test("problèmes non résolus : événements des dernières 24 h (somme des tranches), triés par fréquence", async () => {
  let seen: { url: string; init: RequestInit } | null = null;
  const fetch = (async (url: string, init: RequestInit) => {
    seen = { url, init };
    return new Response(JSON.stringify([
      { id: "1", shortId: "CORTEX-APP-1A", title: "TypeError: x is undefined", culprit: "lib/qcm.ts", level: "error", permalink: "https://benabens.sentry.io/issues/1/", lastSeen: "2026-12-06T09:00:00Z", userCount: 3, stats: { "24h": [[1, 2], [2, 5]] } },
      { id: "2", shortId: "CORTEX-APP-2B", title: "Volume presque plein", culprit: null, level: "warning", permalink: "javascript:alert(1)", lastSeen: "2026-12-05T11:00:00Z", userCount: 0, stats: { "24h": [] } },
      "pas un objet",
    ]), { status: 200, headers: { "x-hits": "12" } });
  }) as unknown as Fetch;
  const r = await readSentryIssues(cfg, { fetch });
  assert.ok(r.ok);
  assert.equal(r.unresolved, 12, "le total des non résolus vient de l'en-tête X-Hits");
  assert.deepEqual(r.issues.map((i) => [i.shortId, i.events24h, i.users, i.level]), [["CORTEX-APP-1A", 7, 3, "error"], ["CORTEX-APP-2B", 0, 0, "warning"]]);
  assert.equal(r.issues[0].url, "https://benabens.sentry.io/issues/1/");
  assert.equal(r.issues[1].url, null, "un lien non https n'est jamais rendu");
  const url = new URL(seen!.url);
  assert.equal(url.origin + url.pathname, "https://de.sentry.io/api/0/projects/benabens/cortex-app/issues/");
  assert.deepEqual([url.searchParams.get("query"), url.searchParams.get("statsPeriod"), url.searchParams.get("sort")], ["is:unresolved", "24h", "freq"]);
  assert.equal((seen!.init.headers as Record<string, string>).authorization, `Bearer ${TOKEN}`);
});

test("comptes absents de la réponse : null, jamais un faux zéro ni un total réduit à la page lue", async () => {
  const fetch = (async () => new Response(JSON.stringify([
    { id: "3", shortId: "CORTEX-APP-3C", title: "Sans statistiques", level: "error", permalink: "https://benabens.sentry.io/issues/3/" },
  ]), { status: 200 })) as unknown as Fetch;
  const r = await readSentryIssues(cfg, { fetch });
  assert.ok(r.ok);
  assert.equal(r.unresolved, null, "sans X-Hits, le total n'est pas connu");
  assert.equal(r.issues[0].events24h, null, "sans tranches 24 h, le nombre d'événements n'est pas connu");
});

test("échecs : statut HTTP, réponse illisible, réseau, délai ; jamais le jeton dans le message", async () => {
  const cases: Array<[string, Fetch, RegExp]> = [
    ["403", (async () => new Response(`{"detail":"bad token ${TOKEN}"}`, { status: 403 })) as unknown as Fetch, /HTTP 403/],
    ["illisible", (async () => new Response("{}", { status: 200 })) as unknown as Fetch, /illisible/],
    ["réseau", (async () => { throw new Error(`getaddrinfo ${TOKEN}`); }) as unknown as Fetch, /injoignable/],
    ["délai", ((_u: string, init: RequestInit) => new Promise((_, rej) => init.signal!.addEventListener("abort", () => rej(new DOMException("aborted", "AbortError"))))) as unknown as Fetch, /délai/],
  ];
  for (const [name, fetch, re] of cases) {
    const r = await readSentryIssues(cfg, { fetch, timeoutMs: 20 });
    assert.equal(r.ok, false, name);
    assert.match(!r.ok ? r.error : "", re, name);
    assert.ok(!(!r.ok && r.error.includes(TOKEN)), `${name} : le jeton ne sort pas`);
  }
});
