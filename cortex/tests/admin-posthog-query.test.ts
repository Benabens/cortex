import assert from "node:assert/strict";
import { test } from "node:test";
import { posthogQueryConfig, runHogql } from "@/lib/admin/posthog-query";

const KEY = "phx_testkey_not_real_0123456789";
const read = posthogQueryConfig({ POSTHOG_PERSONAL_API_KEY: KEY, POSTHOG_PROJECT_ID: "384886" });
if (!read.ok) throw new Error("configuration de test invalide");
const cfg = read;

test("configuration : la clé et le projet viennent de l'env, la page sait ce qui manque", () => {
  assert.deepEqual(posthogQueryConfig({}), { ok: false, missing: ["POSTHOG_PERSONAL_API_KEY", "POSTHOG_PROJECT_ID"] });
  assert.deepEqual(posthogQueryConfig({ POSTHOG_PERSONAL_API_KEY: KEY, POSTHOG_PROJECT_ID: "abc" }), { ok: false, missing: ["POSTHOG_PROJECT_ID"] });
  assert.equal(cfg.host, "https://eu.posthog.com");
  const other = posthogQueryConfig({ POSTHOG_PERSONAL_API_KEY: KEY, POSTHOG_PROJECT_ID: "1", POSTHOG_API_HOST: "http://insecure.example" });
  assert.equal(other.ok && other.host, "https://eu.posthog.com", "un hôte non https est ignoré");
});

test("requête HogQL : POST sur le projet, jeton porteur, lignes en objets", async () => {
  let seen: { url: string; init: RequestInit } | null = null;
  const fetch = (async (url: string, init: RequestInit) => {
    seen = { url, init };
    return new Response(JSON.stringify({ columns: ["b", "n"], results: [[1764543600, 3], [1764630000, 5]] }), { status: 200 });
  }) as unknown as typeof globalThis.fetch;
  const r = await runHogql(cfg, "SELECT 1", { fetch });
  assert.deepEqual(r, { ok: true, rows: [{ b: 1764543600, n: 3 }, { b: 1764630000, n: 5 }] });
  assert.equal(seen!.url, "https://eu.posthog.com/api/projects/384886/query/");
  assert.equal(seen!.init.method, "POST");
  assert.equal((seen!.init.headers as Record<string, string>).authorization, `Bearer ${KEY}`);
  assert.deepEqual(JSON.parse(String(seen!.init.body)), { query: { kind: "HogQLQuery", query: "SELECT 1" } });
});

test("échecs : statut HTTP, réponse illisible, réseau, délai ; jamais la clé dans le message", async () => {
  const cases: Array<[string, typeof globalThis.fetch, RegExp]> = [
    ["401", (async () => new Response(`{"detail":"bad key ${KEY}"}`, { status: 401 })) as unknown as typeof globalThis.fetch, /HTTP 401/],
    ["illisible", (async () => new Response("<html>", { status: 200 })) as unknown as typeof globalThis.fetch, /illisible/],
    ["réseau", (async () => { throw new Error(`connect ECONNREFUSED ${KEY}`); }) as unknown as typeof globalThis.fetch, /injoignable/],
    ["délai", ((_u: string, init: RequestInit) => new Promise((_, rej) => init.signal!.addEventListener("abort", () => rej(new DOMException("aborted", "AbortError"))))) as unknown as typeof globalThis.fetch, /délai/],
  ];
  for (const [name, fetch, re] of cases) {
    const r = await runHogql(cfg, "SELECT 1", { fetch, timeoutMs: 20 });
    assert.equal(r.ok, false, name);
    assert.match(!r.ok ? r.error : "", re, name);
    assert.ok(!(!r.ok && r.error.includes(KEY)), `${name} : la clé ne sort pas`);
  }
});
