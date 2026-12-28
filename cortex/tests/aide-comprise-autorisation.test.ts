/**
 * AIDE COMPRISE DANS L'ABONNEMENT (D9) SOUS LA VRAIE AUTORISATION DU MODÈLE (relecture SERVEUR-IA H-12).
 *
 * Une aide comprise (get_hint) est réservée à 0 crédit. La preuve qui autorise l'appel au modèle
 * (lib/llm/authorization, `reservationExists`) est la ligne de débit de SA réservation : sans ligne,
 * un Pro non propriétaire, facturation active, recevait un 402 pour une aide à laquelle il a droit.
 * Les autres tests du tuteur tournent sous la dérogation CORTEX_LLM_TEST_AUTH et ne le voyaient pas :
 * ce fichier la RETIRE.
 *
 * Verrouillé : (a) l'aide comprise passe pour un Pro sans crédit ; (b) un compte sans la méthode reste
 * refusé, par l'outil comme par la réservation elle-même ; (c) une ref inventée, ou celle d'un autre compte, reste un 402 ; (d) l'aide payante est
 * débitée comme avant ; le plafond de dépense de l'aide comprise est celui d'une aide payante ; la
 * preuve à 0 ne change ni le solde, ni l'historique affiché, ni les remboursements, ni le rejeu.
 *
 * Seams : l'outil MCP get_hint vu d'un vrai client (jeton OAuth, PGlite), et lib/billing/reserve
 * assistCall / lib/llm complete() ; fournisseur payant factice (serveur HTTP local). Aucun appel réel.
 */
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, test } from "node:test";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-aide-comprise-"));
const ENV: Record<string, string> = {
  CORTEX_DATA_DIR: DATA_DIR, DB_DRIVER: "postgres", DATABASE_URL: "pglite://memory", MCP_ENABLED: "1", AUTH_URL: "https://cortex.test",
  BILLING_ENABLED: "1",
  SIGNUP_FREE_CREDITS: "5",
  AI_BUDGET_MARGIN: "unlimited",
  DAILY_GEN_QUOTA: "unlimited",
  DAILY_ASSIST_QUOTA: "unlimited",
  RATE_LIMIT_PER_USER_MIN: "unlimited",
  MAX_ACTIVE_JOBS: "unlimited",
  SPEND_CAP_USD: "unlimited",
  SPEND_CAP_PER_USER_USD: "unlimited",
  CREDITS_COST_JSON: JSON.stringify({ assist: 0.3 }),
  LLM_PROVIDER: "openai-compatible", LLM_API_KEY: "test", LLM_MODEL_OPUS: "claude-sonnet-5-5", LLM_MODEL_SONNET: "claude-sonnet-5-5",
  LLM_ALLOW_OPUS: "1", LLM_MAX_RETRIES: "0",
  MAX_GLOBAL_ASSIST_JOBS: "0", MAX_GLOBAL_JOBS: "0",
};
Object.assign(process.env, ENV);
// La vraie autorisation : sans la dérogation du runner, ni propriétaire.
delete process.env.CORTEX_LLM_TEST_AUTH;
delete process.env.CORTEX_OWNER_USER_ID;
delete process.env.CORTEX_OWNER_EMAIL;
delete process.env.JOB_SPEND_CAP_USD_PER_CREDIT;

const ISSUER = "https://cortex.test";
const MCP_URL = `${ISSUER}/mcp`;
const REDIRECT = "https://claude.ai/api/mcp/auth_callback";
const PRO = "usr_pro_aide";
const FREE = "usr_free_aide";
const OTHER = "usr_other_aide";
let pro: Client;
let free: Client;
let server: http.Server;
let hits = 0;

/** Le faux modèle : un indice pour le tuteur ; un prompt « GROS » coûte ≈ 1,5 $ (150 000 jetons de sortie). */
const HINT = { hint: "Isole l'inconnue d'un côté.", answer: "x = 3" };

before(async () => {
  delete process.env.CORTEX_USER;
  server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      hits++;
      const prompt = (JSON.parse(body).messages as Array<{ content: string }>).map((m) => m.content).join("\n");
      const content = prompt.includes("Tu es le tuteur") ? JSON.stringify(HINT) : "{\"ok\":true}";
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({
        choices: [{ message: { content }, finish_reason: "stop" }],
        usage: { prompt_tokens: 10, completion_tokens: prompt.includes("GROS") ? 150_000 : 10 },
      }));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  process.env.LLM_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  const { ensureCoursesLoaded } = await import("../lib/courses");
  await ensureCoursesLoaded();
  const { authRun } = await import("../db/auth-store");
  for (const [id, email] of [[PRO, "pro@example.com"], [FREE, "free@example.com"], [OTHER, "other@example.com"]]) {
    await authRun(`INSERT INTO users (id, email, name) VALUES (?,?,?)`, id, email, id);
  }
  // Pro actif, AUCUN crédit d'abonnement restant : l'aide comprise ne doit rien demander au solde.
  await authRun(
    `INSERT INTO subscriptions (user_id, customer_id, subscription_id, status, plan, monthly_credits, remaining, period_end, updated_at) VALUES (?,?,?,?,?,?,?,?,?)`,
    PRO, "cus_pro", "sub_pro", "active", "cortex_pro_monthly", 2000, 0, "2099-01-01 00:00:00", "2026-11-01 00:00:00",
  );
  pro = await mcp(PRO);
  free = await mcp(FREE);
  for (const [client, user] of [[pro, PRO], [free, FREE]] as const) {
    out(await call(client, "create_course", { name: "Algèbre", code: "ALG-1" }));
    await seedSheet(user, "ALG-1", "Serie 5 2026", "Exercice 1 : Résoudre 2x + 1 = 7.");
  }
});
beforeEach(() => { hits = 0; });

after(async () => {
  await pro?.close();
  await free?.close();
  server.closeAllConnections?.();
  await new Promise((r) => server.close(r));
  const { closePostgres } = await import("../db/driver-postgres");
  await closePostgres();
  for (const k of [...Object.keys(ENV), "LLM_BASE_URL"]) delete process.env[k];
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

const formPost = (p: string, fields: Record<string, string>, headers: Record<string, string> = {}) =>
  new Request(`${ISSUER}${p}`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", ...headers }, body: new URLSearchParams(fields).toString() });

async function tokenFor(user: string): Promise<string> {
  const { registerEndpoint, prepareConsent, consentDecisionEndpoint, tokenEndpoint } = await import("../lib/oauth/routes");
  const reg = await (await registerEndpoint(new Request(`${ISSUER}/oauth/register`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_name: "Claude (test)", redirect_uris: [REDIRECT] }),
  }))).json();
  const verifier = crypto.randomBytes(32).toString("base64url");
  const params = new URLSearchParams({
    response_type: "code", client_id: reg.client_id, redirect_uri: REDIRECT, scope: "cortex.read cortex.generate cortex.write",
    code_challenge: crypto.createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256", state: "s", resource: MCP_URL,
  });
  const view = await prepareConsent(new Request(`${ISSUER}/oauth/authorize`), params, user);
  if (view.kind !== "consent") throw new Error("consentement attendu");
  const decided = await consentDecisionEndpoint(formPost("/oauth/authorize/decision", { ticket: view.ticket, decision: "approve", generate: "on", write: "on" }, { origin: ISSUER }), user);
  const code = new URL(decided.headers.get("location")!).searchParams.get("code")!;
  const t = await (await tokenEndpoint(formPost("/oauth/token", {
    grant_type: "authorization_code", code, code_verifier: verifier, client_id: reg.client_id, redirect_uri: REDIRECT, resource: MCP_URL,
  }))).json();
  return t.access_token as string;
}

async function mcp(user: string): Promise<Client> {
  const token = await tokenFor(user);
  const { POST, GET, DELETE } = await import("../app/mcp/route");
  const client = new Client({ name: "cortex-test", version: "1.0.0" }, { capabilities: {} });
  await client.connect(new StreamableHTTPClientTransport(new URL(MCP_URL), {
    fetch: (url, init) => { const req = new Request(url, init); return (req.method === "POST" ? POST : req.method === "GET" ? GET : DELETE)(req); },
    authProvider: { token: async () => token },
  }));
  return client;
}

type ToolResult = { isError?: boolean; content?: Array<{ type: string; text?: string }>; structuredContent?: Record<string, unknown>; _meta?: Record<string, unknown> };
const call = async (client: Client, name: string, args: Record<string, unknown> = {}) => (await client.callTool({ name, arguments: args })) as ToolResult;
const errorCode = (r: ToolResult) => (r._meta?.["com.cortexexam/error"] as { code?: string } | undefined)?.code;
const out = <T>(r: ToolResult) => { assert.equal(r.isError, undefined, r.content?.[0]?.text); return r.structuredContent as T; };

/** Une feuille telle que l'ingestion réelle la laisse : type « serie », une page = un item indexé. */
async function seedSheet(user: string, course: string, title: string, text: string): Promise<void> {
  const { inCourseOf } = await import("../lib/mcp/courses");
  const { q } = await import("../db/q");
  const { indexItemForSearch } = await import("../lib/search");
  await inCourseOf(user, course, async () => {
    await q.ensureTable("sources");
    await q.ensureTable("items");
    const sid = Number(await q.insert(`INSERT INTO sources (type, title, path, year, recency_weight) VALUES (?,?,?,?,1)`, "serie", title, `series/${title}.pdf`, null));
    const iid = await q.insert(`INSERT INTO items (source_id, type, title, text) VALUES (?,?,?,?)`, sid, "page", title, text);
    await indexItemForSearch(iid, sid, title, text);
  });
}

const asUser = async <T,>(user: string, fn: () => Promise<T>) => {
  const { runWithUser } = await import("../db/context");
  return runWithUser(user, fn);
};
/** Solde du registre, crédits d'inscription déjà accordés (sinon la première réservation les ajoute). */
const balance = async (user: string) => {
  const { ensureSignupCredits, ledgerBalanceCenti } = await import("../lib/billing/credits");
  await asUser(user, () => ensureSignupCredits(user));
  return ledgerBalanceCenti(user);
};
const lines = async (user: string) => (await import("../db/auth-store")).authAll<{ ref: string; delta: number | string; reason: string }>(
  `SELECT ref, delta, reason FROM credit_transactions WHERE user_id = ? ORDER BY id`, user,
);
const isPaymentRequired = (e: Error & { code?: string; status?: number }) => e.code === "PAYMENT_REQUIRED" && e.status === 402;
const isSpendCap = (e: Error & { code?: string }) => e.code === "SPEND_CAP";

test("(a) H-12 : un Pro non propriétaire, facturation active, reçoit l'indice compris — sans crédit, sans rien débiter", async () => {
  const before = await balance(PRO);
  const r = await call(pro, "get_hint", { course: "ALG-1", sheet: "Serie 5", exercise: 1, level: 1 });
  assert.equal(r.isError, undefined, `refusé : ${errorCode(r)} — ${r.content?.[0]?.text}`);
  assert.equal(out<{ hint: string }>(r).hint, "Isole l'inconnue d'un côté.");
  assert.equal(hits, 1, "l'appel est parti chez le fournisseur");
  assert.equal(await balance(PRO), before, "aucun crédit débité");
});

test("(b) un compte sans la méthode n'obtient toujours pas l'indice compris, et rien ne part chez le fournisseur", async () => {
  const before = await balance(FREE);
  const r = await call(free, "get_hint", { course: "ALG-1", sheet: "Serie 5", exercise: 1, level: 1 });
  assert.equal(errorCode(r), "plan_required");
  assert.equal(hits, 0);
  assert.equal(await balance(FREE), before);
});

test("(b) un appelant qui oublierait la garde de la méthode : l'aide comprise reste refusée au compte sans droit, sans preuve écrite", async () => {
  const { assistCall } = await import("../lib/billing/reserve");
  const { complete } = await import("../lib/llm");
  const before = await lines(FREE);
  await assert.rejects(asUser(FREE, () => assistCall("tutor-hint", () => complete({ prompt: "gratuit ?", model: "sonnet" }), true)),
    (e: Error & { code?: string }) => e.name === "AssistRefused" && e.code === "method_pro_required");
  assert.equal(hits, 0, "rien ne part chez le fournisseur");
  assert.deepEqual(await lines(FREE), before, "aucune preuve ni débit écrit");
});

test("(c) une ref inventée, ou la preuve d'une aide comprise d'un autre compte, reste un 402", async () => {
  const { assistReserve } = await import("../lib/billing/reserve");
  const { runWithLlmAuthorization } = await import("../lib/llm/authorization");
  const { complete } = await import("../lib/llm");
  await assert.rejects(asUser(PRO, () => runWithLlmAuthorization(
    { kind: "assist", ref: `assist:${PRO}:inventee` }, () => complete({ prompt: "jamais", model: "sonnet" }),
  )), isPaymentRequired);
  const ref = `assist:${PRO}:${crypto.randomUUID()}`;
  assert.ok(!("issue" in await asUser(PRO, () => assistReserve("tutor-hint", ref, true))));
  await assert.rejects(asUser(OTHER, () => runWithLlmAuthorization(
    { kind: "assist", ref }, () => complete({ prompt: "jamais", model: "sonnet" }),
  )), isPaymentRequired, "la preuve d'un autre compte n'autorise rien");
  assert.equal(hits, 0);
});

test("(d) l'aide payante est inchangée : débitée de son prix, et refusée sans crédit", async () => {
  const { assistCall } = await import("../lib/billing/reserve");
  const { complete } = await import("../lib/llm");
  const before = await balance(FREE);
  await asUser(FREE, () => assistCall("drill", () => complete({ prompt: "payant", model: "sonnet" })));
  assert.equal(await balance(FREE), before - 30, "0,3 crédit débité");
  const paid = (await lines(FREE)).filter((l) => l.ref.startsWith("assist:"));
  assert.equal(paid.length, 1);
  assert.equal(Number(paid[0].delta), -30);
  // Sans crédit (OTHER a dépensé ses crédits d'inscription) : refusé AVANT l'appel.
  const { addTransaction } = await import("../lib/billing/credits");
  await addTransaction(OTHER, -(await balance(OTHER)), "test : solde vidé", `test:vide:${OTHER}`);
  hits = 0;
  await assert.rejects(asUser(OTHER, () => assistCall("drill", () => complete({ prompt: "payant", model: "sonnet" }))),
    (e: Error & { status?: number }) => e.name === "AssistRefused" && e.status === 402);
  assert.equal(hits, 0);
});

test("le plafond de dépense d'une aide comprise est celui d'une aide payante (0,3 × 0,9 $)", async () => {
  const { assistCall } = await import("../lib/billing/reserve");
  const { complete } = await import("../lib/llm");
  await assert.rejects(asUser(PRO, () => assistCall("tutor-hint", async () => {
    await complete({ prompt: "GROS", model: "sonnet" });   // ≈ 1,5 $ ≥ 0,27 $
    return complete({ prompt: "de trop", model: "sonnet" });
  }, true)), (e: Error & { code?: string; userError?: { code: string } }) => {
    assert.ok(isSpendCap(e));
    assert.equal(e.userError?.code, "llm_reservation_spend_cap_included", "le message ne promet pas de crédits rendus");
    return true;
  });
  assert.equal(hits, 1, "le premier appel part (rien n'est encore dépensé), le second est arrêté au plafond");
});

test("la preuve à 0 ne change ni le solde, ni l'historique, ni les remboursements, ni le rejeu", async () => {
  const { assistCall, assistReserve } = await import("../lib/billing/reserve");
  const { refundGeneration, listTransactions } = await import("../lib/billing/credits");
  const { getUsageHistory } = await import("../lib/billing/usage-history");
  const { LlmError } = await import("../lib/llm/types");
  const before = await balance(PRO);
  const beforeLines = (await lines(PRO)).length;
  // Rejeu de la même réservation : une seule ligne.
  const ref = `assist:${PRO}:${crypto.randomUUID()}`;
  for (let i = 0; i < 2; i++) assert.ok(!("issue" in await asUser(PRO, () => assistReserve("tutor-hint", ref, true))));
  assert.equal((await lines(PRO)).filter((l) => l.ref === ref).length, 1, "même ref = une seule preuve");
  // Une aide comprise ratée par notre faute : rien à rendre, aucune ligne de remboursement.
  await assert.rejects(asUser(PRO, () => assistCall("tutor-hint", async () => { throw new LlmError("illisible", "BAD_OUTPUT"); }, true)));
  assert.equal(await asUser(PRO, () => refundGeneration("assist tutor-hint", ref)), 0);
  const all = await lines(PRO);
  assert.equal(all.filter((l) => l.ref.startsWith("refund:")).length, 0, "aucun remboursement d'une aide à 0");
  assert.equal(await balance(PRO), before, "solde inchangé");
  assert.ok(all.length > beforeLines, "des preuves ont bien été écrites");
  // Affichage côté compte : aucune ligne à 0.
  const shown = await listTransactions(PRO);
  assert.equal(shown.filter((l) => l.ref?.startsWith("assist:")).length, 0, `listTransactions : ${JSON.stringify(shown)}`);
  const history = await getUsageHistory(PRO);
  assert.equal(history.entries.filter((e) => e.credits === 0 && e.fromPro === 0 && e.fromPacks === 0 && e.fromPass === 0).length, 0,
    `historique : ${JSON.stringify(history.entries)}`);
});
