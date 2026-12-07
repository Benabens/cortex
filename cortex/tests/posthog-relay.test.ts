/**
 * ANALYTIQUE PRODUIT (lib/analytics/posthog, posthog-relay, app/api/ph) : rien sans clé,
 * rien si le navigateur refuse le suivi, relais limité au projet configuré et sans IP.
 */
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { NextRequest } from "next/server";
import { captureServerEvent, posthogConfig } from "../lib/analytics/posthog";
import { relayPayload } from "../lib/analytics/posthog-relay";

const KEY = "phc_TestProjectKey123456";
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64");

afterEach(() => {
  delete process.env.NEXT_PUBLIC_POSTHOG_KEY;
  delete process.env.NEXT_PUBLIC_POSTHOG_HOST;
});

test("configuration : clé phc_ obligatoire, hôte https réduit à son origine, UE par défaut", () => {
  assert.equal(posthogConfig({}), null);
  assert.equal(posthogConfig({ NEXT_PUBLIC_POSTHOG_KEY: "phx_secret" }), null, "une clé personnelle (phx_) n'est jamais acceptée");
  assert.deepEqual(posthogConfig({ NEXT_PUBLIC_POSTHOG_KEY: KEY }), { key: KEY, host: "https://eu.i.posthog.com" });
  assert.deepEqual(posthogConfig({ NEXT_PUBLIC_POSTHOG_KEY: KEY, NEXT_PUBLIC_POSTHOG_HOST: "https://eu.i.posthog.com/x/" }), { key: KEY, host: "https://eu.i.posthog.com" });
  assert.equal(posthogConfig({ NEXT_PUBLIC_POSTHOG_KEY: KEY, NEXT_PUBLIC_POSTHOG_HOST: "http://eu.i.posthog.com" }), null);
});

test("sans clé : GET /api/ph répond 204, le relais 404, aucun envoi serveur", async () => {
  const { GET } = await import("../app/api/ph/route");
  assert.equal((await GET(new NextRequest("http://cortex.test/api/ph"))).status, 204);
  const { POST } = await import("../app/api/ph/[...path]/route");
  const res = await POST(new NextRequest("http://cortex.test/api/ph/e/", { method: "POST", body: "{}" }), { params: Promise.resolve({ path: ["e"] }) });
  assert.equal(res.status, 404);
  let called = false;
  await captureServerEvent("signup", "usr_1", {}, (async () => { called = true; return new Response(null); }) as typeof fetch);
  assert.equal(called, false);
});

test("Do Not Track ou GPC : pas de configuration, donc rien ne se charge", async () => {
  process.env.NEXT_PUBLIC_POSTHOG_KEY = KEY;
  const { GET } = await import("../app/api/ph/route");
  assert.equal((await GET(new NextRequest("http://cortex.test/api/ph", { headers: { dnt: "1" } }))).status, 204);
  assert.equal((await GET(new NextRequest("http://cortex.test/api/ph", { headers: { "sec-gpc": "1" } }))).status, 204);
  const ok = await GET(new NextRequest("http://cortex.test/api/ph"));
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { key: KEY, apiHost: "/api/ph", uiHost: "https://eu.posthog.com", distinctId: null });
});

test("relais : événements du projet configuré, géolocalisation coupée, formats JSON et beacon", () => {
  const event = { event: "$pageview", properties: { token: KEY, $current_url: "https://app.cortexexam.com/" } };
  const json = relayPayload(JSON.stringify({ api_key: KEY, batch: [event], sent_at: "2026-12-05T00:00:00Z" }), "application/json", KEY);
  assert.ok(json.ok);
  const sent = JSON.parse(json.body);
  assert.equal(sent.api_key, KEY);
  assert.equal(sent.batch[0].properties.$geoip_disable, true);
  assert.equal(sent.batch[0].properties.$ip, null);
  assert.ok(relayPayload(b64([event]), "text/plain", KEY).ok, "beacon : base64 nu");
  assert.ok(relayPayload(`data=${encodeURIComponent(b64(event))}`, "application/x-www-form-urlencoded", KEY).ok, "formulaire data=");
});

test("relais : ni paramètres d'URL ni adresse e-mail ne partent (ex. /verify-request?email=…)", () => {
  const event = {
    event: "$pageview",
    properties: {
      token: KEY, $current_url: "https://app.cortexexam.com/verify-request?email=alice%40example.com#x",
      $referrer: "https://accounts.google.com/o/oauth2?code=secret", note: "écrit par alice@example.com",
      $set_once: { $initial_current_url: "https://app.cortexexam.com/login?callbackUrl=%2Fcours" },
    },
  };
  const out = relayPayload(JSON.stringify([event]), "application/json", KEY);
  assert.ok(out.ok);
  const p = JSON.parse(out.body).batch[0].properties;
  assert.equal(p.$current_url, "https://app.cortexexam.com/verify-request");
  assert.equal(p.$referrer, "https://accounts.google.com/o/oauth2");
  assert.equal(p.$set_once.$initial_current_url, "https://app.cortexexam.com/login");
  assert.ok(!out.body.includes("alice"), "aucune adresse e-mail");
});

test("relais : un autre projet ou un corps illisible est refusé", () => {
  const foreign = { event: "x", properties: { token: "phc_SomeoneElse0000000" } };
  assert.deepEqual(relayPayload(JSON.stringify([foreign]), "application/json", KEY), { ok: false, reason: "foreign_project" });
  const mixed = [{ event: "a", properties: { token: KEY } }, foreign];
  assert.deepEqual(relayPayload(JSON.stringify(mixed), "application/json", KEY), { ok: false, reason: "foreign_project" });
  assert.deepEqual(relayPayload("\x1f\x8b\x08 gzip", "text/plain", KEY), { ok: false, reason: "unreadable" });
  assert.deepEqual(relayPayload("[]", "application/json", KEY), { ok: false, reason: "empty" });
});

test("relais : seuls les chemins d'envoi passent, rien du visiteur n'est transmis", async () => {
  process.env.NEXT_PUBLIC_POSTHOG_KEY = KEY;
  const { POST } = await import("../app/api/ph/[...path]/route");
  const call = (path: string[], init: { body?: string; headers?: Record<string, string> } = {}) =>
    POST(new NextRequest(`http://cortex.test/api/ph/${path.join("/")}/`, { method: "POST", ...init }), { params: Promise.resolve({ path }) });
  assert.equal((await call(["flags"], { body: "{}" })).status, 404, "pas de drapeaux");
  assert.equal((await call(["static", "recorder.js"], { body: "{}" })).status, 404, "pas de scripts distants");
  const realFetch = globalThis.fetch;
  let seen: { url: string; headers: Headers; body: string } | null = null;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    seen = { url, headers: new Headers(init.headers), body: String(init.body) };
    return new Response(null, { status: 200 });
  }) as typeof fetch;
  try {
    const res = await call(["i", "v0", "e"], {
      body: JSON.stringify([{ event: "signup_viewed", properties: { token: KEY } }]),
      headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.7", cookie: "authjs.session-token=abc", "user-agent": "UA" },
    });
    assert.equal(res.status, 200);
    assert.ok(seen);
    const s = seen as { url: string; headers: Headers; body: string };
    assert.equal(s.url, "https://eu.i.posthog.com/batch/");
    assert.deepEqual([...s.headers.keys()], ["content-type"]);
    assert.ok(!s.body.includes("203.0.113.7"));
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("hors requête (worker, webhook) : le refus mémorisé sur le compte est respecté", async () => {
  process.env.DB_DRIVER = "postgres";
  process.env.DATABASE_URL = "pglite://memory";
  process.env.NEXT_PUBLIC_POSTHOG_KEY = KEY;
  const { authRun } = await import("../db/auth-store");
  const { rememberTrackingChoice } = await import("../lib/analytics/posthog");
  await authRun(`INSERT INTO users (id, email) VALUES (?,?)`, "usr_dnt", "dnt@example.com");
  const sent: string[] = [];
  const spy = (async (_url: string, init: RequestInit) => { sent.push(String(init.body)); return new Response(null); }) as typeof fetch;
  try {
    await rememberTrackingChoice("usr_dnt", true);
    await captureServerEvent("pack_purchased", "usr_dnt", { plan: "credits_10" }, spy);
    assert.equal(sent.length, 0, "refus mémorisé : rien ne part");
    await rememberTrackingChoice("usr_dnt", false);
    await captureServerEvent("pack_purchased", "usr_dnt", { plan: "credits_10" }, spy);
    assert.equal(sent.length, 1);
    const body = JSON.parse(sent[0]);
    assert.equal(body.distinct_id, "usr_dnt");
    assert.ok(!sent[0].includes("dnt@example.com"), "jamais l'adresse e-mail");
  } finally {
    const { closePostgres } = await import("../db/driver-postgres");
    await closePostgres();
    delete process.env.DB_DRIVER;
    delete process.env.DATABASE_URL;
  }
});
