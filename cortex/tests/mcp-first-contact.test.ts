/**
 * PREMIER CONTACT PAR LE MCP — par la seule couture qui compte : l'outil vu d'un vrai client (jeton
 * OAuth réel avec la redirection de Claude ou de ChatGPT, transport HTTP, PGlite).
 *
 * Verrouillé : tant que l'onboarding n'est pas fait, le PREMIER appel d'outil d'une conversation (n'importe
 * lequel) porte en tête le bloc `first_contact` (présenter Cortex, proposer l'installation), et pas les
 * suivants ; jamais une fois l'onboarding fait ; deux appels lancés ensemble n'en portent qu'un ; un compte
 * gratuit reçoit la même présentation avec ce qui est réservé à Pro, et un outil Pro refusé donne ce message
 * utile au lieu d'un refus sec ; aucun lien de paiement ; le parcours complet passe côté Claude ET ChatGPT.
 */
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-first-contact-"));
process.env.CORTEX_DATA_DIR = DATA_DIR;
process.env.DB_DRIVER = "postgres";
process.env.DATABASE_URL = "pglite://memory";
process.env.MCP_ENABLED = "1";
process.env.AUTH_URL = "https://cortex.test";
process.env.LLM_BASE_URL = "http://127.0.0.1:9/v1";

const ISSUER = "https://cortex.test";
const MCP_URL = `${ISSUER}/mcp`;
const CLAUDE = { name: "Claude", redirect: "https://claude.ai/api/mcp/auth_callback" };
const CHATGPT = { name: "ChatGPT", redirect: "https://chatgpt.com/connector_platform_oauth_redirect" };
const ENV_KEYS = ["CORTEX_DATA_DIR", "DB_DRIVER", "DATABASE_URL", "MCP_ENABLED", "AUTH_URL", "LLM_BASE_URL", "BILLING_ENABLED", "MCP_CONVERSATION_IDLE_MIN"];
const clients: Client[] = [];

before(async () => {
  delete process.env.CORTEX_USER;
  const { ensureCoursesLoaded } = await import("../lib/courses");
  await ensureCoursesLoaded();
});

after(async () => {
  for (const c of clients) await c.close().catch(() => {});
  const { closePostgres } = await import("../db/driver-postgres");
  await closePostgres();
  for (const k of ENV_KEYS) delete process.env[k];
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

const formPost = (p: string, fields: Record<string, string>, headers: Record<string, string> = {}) =>
  new Request(`${ISSUER}${p}`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", ...headers }, body: new URLSearchParams(fields).toString() });

async function tokenFor(user: string, client: { name: string; redirect: string }): Promise<string> {
  const { registerEndpoint, prepareConsent, consentDecisionEndpoint, tokenEndpoint } = await import("../lib/oauth/routes");
  const reg = await (await registerEndpoint(new Request(`${ISSUER}/oauth/register`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_name: client.name, redirect_uris: [client.redirect] }),
  }))).json();
  const verifier = crypto.randomBytes(32).toString("base64url");
  const params = new URLSearchParams({
    response_type: "code", client_id: reg.client_id, redirect_uri: client.redirect, scope: "cortex.read cortex.generate cortex.write",
    code_challenge: crypto.createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256", state: "s", resource: MCP_URL,
  });
  const view = await prepareConsent(new Request(`${ISSUER}/oauth/authorize`), params, user);
  if (view.kind !== "consent") throw new Error("consentement attendu");
  const decided = await consentDecisionEndpoint(formPost("/oauth/authorize/decision", { ticket: view.ticket, decision: "approve", generate: "on", write: "on" }, { origin: ISSUER }), user);
  const code = new URL(decided.headers.get("location")!).searchParams.get("code")!;
  const t = await (await tokenEndpoint(formPost("/oauth/token", {
    grant_type: "authorization_code", code, code_verifier: verifier, client_id: reg.client_id, redirect_uri: client.redirect, resource: MCP_URL,
  }))).json();
  return t.access_token as string;
}

async function connect(user: string, client = CLAUDE): Promise<Client> {
  const token = await tokenFor(user, client);
  const { POST, GET, DELETE } = await import("../app/mcp/route");
  const c = new Client({ name: `${client.name.toLowerCase()}-test`, version: "1.0.0" }, { capabilities: {} });
  await c.connect(new StreamableHTTPClientTransport(new URL(MCP_URL), {
    fetch: (url, init) => { const req = new Request(url, init); return (req.method === "POST" ? POST : req.method === "GET" ? GET : DELETE)(req); },
    authProvider: { token: async () => token },
  }));
  clients.push(c);
  return c;
}

let n = 0;
async function newUser(locale: "fr" | "en" | null = null): Promise<string> {
  const id = `usr_fc_${++n}_${crypto.randomBytes(3).toString("hex")}`;
  const { authRun } = await import("../db/auth-store");
  await authRun(`INSERT INTO users (id, email, name, locale) VALUES (?,?,?,?)`, id, `${id}@example.com`, "Étudiant", locale);
  return id;
}

type R = { isError?: boolean; content?: Array<{ type: string; text?: string }>; structuredContent?: Record<string, unknown>; _meta?: Record<string, unknown> };
const call = async (c: Client, name: string, args: Record<string, unknown> = {}) => (await c.callTool({ name, arguments: args })) as R;
const text = (r: R) => r.content?.map((x) => x.text ?? "").join("\n") ?? "";
const errorCode = (r: R) => (r._meta?.["com.cortexexam/error"] as { code?: string } | undefined)?.code ?? null;
const hasFirstContact = (r: R) => text(r).startsWith("[first_contact]");
// Fin d'installation réelle : Cortex ne pose l'onboarding fini qu'avec l'essentiel de la fiche (ce que l'étudiant ignore : « unknown »).
const ESSENTIALS = ["student.semester_start", "student.semester_end", "student.exam_session_start", "student.timezone", "work.weekly_availability", "work.hint_level", "tech.night_task"];
const markDone = (c: Client) => call(c, "update_student_profile", { changes: [
  ...ESSENTIALS.map((key) => ({ key, value: "unknown", provenance: "declared" })),
  { key: "tech.onboarding_steps_done", value: true, provenance: "declared" },
] });

test("fiche vide : le premier appel de la conversation porte first_contact, le deuxième non", async () => {
  const c = await connect(await newUser("fr"));
  const first = await call(c, "list_courses");
  assert.equal(first.isError, undefined);
  assert.ok(hasFirstContact(first), text(first).slice(0, 200));
  const t = text(first);
  // La présentation concrète, puis la proposition et l'outil à appeler si oui.
  for (const piece of ["Markdown", "Obsidian", "journal d’erreurs", "examen blanc", "On s’installe ?", "start_session", "onboarding"]) {
    assert.ok(t.includes(piece), `manque « ${piece} »`);
  }
  // Le bloc vient de Cortex et précède les données ; le résultat de l'outil suit, intact.
  assert.ok(t.indexOf("[first_contact]") < t.indexOf("<cortex_data>"));
  assert.equal(typeof first.structuredContent?.first_contact, "string");
  assert.ok(Array.isArray(first.structuredContent?.courses));

  const second = await call(c, "get_account_status");
  assert.equal(second.isError, undefined);
  assert.equal(hasFirstContact(second), false);
  assert.equal(second.structuredContent?.first_contact, undefined);
});

test("n'importe quel outil ouvre la conversation, y compris start_session", async () => {
  const c = await connect(await newUser("en"));
  const r = await call(c, "start_session", { role: "orchestrator" });
  assert.equal(r.isError, undefined);
  assert.ok(hasFirstContact(r));
  assert.ok(text(r).includes("Shall we set it up?"), "texte anglais pour un compte en anglais");
  assert.equal(hasFirstContact(await call(c, "start_session", { role: "onboarding" })), false);
});

test("onboarding fait : jamais de first_contact, même dans une nouvelle conversation", async () => {
  const c = await connect(await newUser("fr"));
  await call(c, "list_courses");
  assert.equal((await markDone(c)).isError, undefined);
  process.env.MCP_CONVERSATION_IDLE_MIN = "0";
  try {
    for (const tool of ["list_courses", "get_account_status", "get_student_profile"]) {
      assert.equal(hasFirstContact(await call(c, tool)), false, tool);
    }
  } finally {
    delete process.env.MCP_CONVERSATION_IDLE_MIN;
  }
});

test("nouvelle conversation (après le délai d'inactivité) : first_contact revient tant que l'onboarding n'est pas fait", async () => {
  const c = await connect(await newUser("fr"));
  assert.ok(hasFirstContact(await call(c, "list_courses")));
  assert.equal(hasFirstContact(await call(c, "list_courses")), false);
  process.env.MCP_CONVERSATION_IDLE_MIN = "0";
  try {
    assert.ok(hasFirstContact(await call(c, "list_courses")));
  } finally {
    delete process.env.MCP_CONVERSATION_IDLE_MIN;
  }
});

test("fiche commencée mais onboarding pas fini : proposer de reprendre, pas de tout refaire", async () => {
  const c = await connect(await newUser("fr"));
  await call(c, "list_courses");
  await call(c, "update_student_profile", { changes: [{ key: "student.first_name", value: "Léa", provenance: "declared" }] });
  process.env.MCP_CONVERSATION_IDLE_MIN = "0";
  try {
    const r = await call(c, "list_courses");
    assert.ok(hasFirstContact(r));
    assert.ok(text(r).includes("On reprend"), text(r).slice(0, 400));
    assert.ok(text(r).includes("tech.onboarding_steps_done"), "dire comment marquer l'onboarding fini");
  } finally {
    delete process.env.MCP_CONVERSATION_IDLE_MIN;
  }
});

test("deux appels lancés ensemble en début de conversation : un seul porte first_contact", async () => {
  const c = await connect(await newUser("fr"));
  const rs = await Promise.all([call(c, "list_courses"), call(c, "get_account_status"), call(c, "get_student_profile")]);
  assert.equal(rs.filter(hasFirstContact).length, 1);
});

test("chaque assistant connecté a sa propre conversation (Claude et ChatGPT)", async () => {
  const user = await newUser("fr");
  const claude = await connect(user, CLAUDE);
  const chatgpt = await connect(user, CHATGPT);
  assert.ok(hasFirstContact(await call(claude, "list_courses")));
  assert.ok(hasFirstContact(await call(chatgpt, "list_courses")));
  assert.equal(hasFirstContact(await call(claude, "list_courses")), false);
});

test("compte gratuit : même présentation, ce qui est Pro, ce que fait le gratuit, le lien du compte (jamais un paiement)", async () => {
  process.env.BILLING_ENABLED = "1";
  try {
    const c = await connect(await newUser("fr"));
    const first = await call(c, "list_courses");
    assert.equal(first.isError, undefined);
    assert.ok(hasFirstContact(first));
    const t = text(first);
    for (const piece of ["Markdown", "journal d’erreurs", "Pro", "tuteur", "synchro", "En gratuit", `${ISSUER}/compte`]) {
      assert.ok(t.includes(piece), `manque « ${piece} »`);
    }
    // Rien à installer pour un compte gratuit : pas d'invitation à lancer la méthode.
    assert.equal(t.includes("On s’installe ?"), false);
    assert.doesNotMatch(t, /compte#(credits|abonnement|billing)|checkout|stripe/i);

    // Plus tard dans la conversation, un outil Pro : le message utile, pas un refus sec.
    const pro = await call(c, "start_session", { role: "onboarding" });
    assert.equal(pro.isError, true);
    assert.equal(errorCode(pro), "plan_required");
    const m = text(pro);
    for (const piece of ["Pro", "En gratuit", `${ISSUER}/compte`]) assert.ok(m.includes(piece), `manque « ${piece} » : ${m}`);
    assert.equal(m.includes("[first_contact]"), false, "la présentation ne revient pas dans la même conversation");
  } finally {
    delete process.env.BILLING_ENABLED;
  }
});

test("compte gratuit dont le premier appel est un outil Pro : la présentation une seule fois, dans le refus", async () => {
  process.env.BILLING_ENABLED = "1";
  try {
    const c = await connect(await newUser("en"));
    const r = await call(c, "get_semester_overview");
    assert.equal(errorCode(r), "plan_required");
    const t = text(r);
    assert.equal(t.split("[first_contact]").length - 1, 1);
    for (const piece of ["Markdown", "Pro", "On the free plan", `${ISSUER}/compte`]) assert.ok(t.includes(piece), `manque « ${piece} »`);
    assert.equal(hasFirstContact(await call(c, "list_courses")), false);
  } finally {
    delete process.env.BILLING_ENABLED;
  }
});

test("compte gratuit : la présentation ne revient pas à chaque conversation (il ne peut pas finir l'onboarding), le refus Pro reste utile", async () => {
  process.env.BILLING_ENABLED = "1";
  process.env.MCP_CONVERSATION_IDLE_MIN = "0";
  try {
    const c = await connect(await newUser("fr"));
    assert.ok(hasFirstContact(await call(c, "list_courses")));
    for (let i = 0; i < 3; i++) assert.equal(hasFirstContact(await call(c, "list_courses")), false, `conversation ${i + 2}`);
    const pro = await call(c, "get_semester_overview");
    assert.equal(errorCode(pro), "plan_required");
    assert.ok(text(pro).includes("En gratuit"));
  } finally {
    delete process.env.BILLING_ENABLED;
    delete process.env.MCP_CONVERSATION_IDLE_MIN;
  }
});

test("le bloc laisse le modèle juger : déjà présenté plus haut dans la conversation → l'ignorer", async () => {
  const c = await connect(await newUser("fr"));
  assert.match(text(await call(c, "list_courses")), /^\[first_contact\][^\n]*already introduced Cortex earlier in this conversation, ignore this block/);
});

test("une date d'examen importée seule n'est pas une installation commencée : présentation complète", async () => {
  const c = await connect(await newUser("fr"));
  await call(c, "list_courses");
  await call(c, "update_student_profile", { changes: [{ key: "courses.c1.exam.date", value: "2027-01-20", provenance: "deduced" }] });
  process.env.MCP_CONVERSATION_IDLE_MIN = "0";
  try {
    const t = text(await call(c, "list_courses"));
    assert.ok(t.includes("On s’installe ?"));
    assert.equal(t.includes("On reprend"), false);
  } finally {
    delete process.env.MCP_CONVERSATION_IDLE_MIN;
  }
});

for (const client of [CLAUDE, CHATGPT]) {
  test(`parcours complet côté ${client.name} : présentation → oui → onboarding → fiche → fini → plus jamais`, async () => {
    const c = await connect(await newUser("fr"), client);
    const hello = await call(c, "get_account_status");
    assert.ok(hasFirstContact(hello));
    // L'étudiant dit oui : l'assistant suit la consigne du bloc.
    const onboarding = await call(c, "start_session", { role: "onboarding" });
    assert.equal(onboarding.isError, undefined);
    assert.equal(hasFirstContact(onboarding), false);
    assert.equal(onboarding.structuredContent?.role, "onboarding");
    assert.match(String(onboarding.structuredContent?.instructions), /tech\.onboarding_steps_done/);
    const filled = await call(c, "update_student_profile", { changes: [
      { key: "student.first_name", value: "Sam", provenance: "declared" },
      { key: "student.university", value: "Université test", provenance: "declared" },
    ] });
    assert.equal(filled.isError, undefined);
    assert.equal((await markDone(c)).isError, undefined);
    process.env.MCP_CONVERSATION_IDLE_MIN = "0";
    try {
      const later = await call(c, "start_session", { role: "orchestrator" });
      assert.equal(hasFirstContact(later), false);
      assert.equal(later.structuredContent?.profile_empty, false);
    } finally {
      delete process.env.MCP_CONVERSATION_IDLE_MIN;
    }
  });
}

test("SERVER_INSTRUCTIONS : une seule ligne courte sur first_contact", async () => {
  const { serverInstructions } = await import("../lib/mcp/server");
  const SERVER_INSTRUCTIONS = serverInstructions(true);
  const lines = SERVER_INSTRUCTIONS.split("\n").filter((l) => l.includes("first_contact"));
  assert.equal(lines.length, 1);
  assert.ok(lines[0].length <= 240, `${lines[0].length} caractères`);
});
