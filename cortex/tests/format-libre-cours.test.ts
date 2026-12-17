/**
 * FORMAT LIBRE → FORMAT DU COURS (réponse de Ben du 16/12 au point 2 de la PR #71) : le format d'examen écrit en
 * texte libre dans la fiche d'un cours relié devient le format structuré du cours, par UN appel au modèle
 * (alias sonnet, effort bas, une seule passe, aucune vérification par un autre modèle). Seulement pour un cours
 * sans format déclaré : le format déclaré reste prioritaire. Le générateur lit ensuite ce format structuré.
 *
 * Seam : un vrai client MCP (jeton OAuth, PGlite) et un faux /v1/messages Anthropic en SSE qui compte et lit
 * les appels. Le générateur est lu par resolveExamFormat, dans le contexte du cours. Aucun appel réel.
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

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-format-libre-"));
const ENV: Record<string, string> = {
  CORTEX_DATA_DIR: DATA_DIR, DB_DRIVER: "postgres", DATABASE_URL: "pglite://memory", MCP_ENABLED: "1", AUTH_URL: "https://cortex.test",
  LLM_PROVIDER: "anthropic", LLM_API_KEY: "sk-ant-test", LLM_MAX_RETRIES: "0",
};
Object.assign(process.env, ENV);
for (const k of ["LLM_MODEL_OPUS", "LLM_MODEL_SONNET", "LLM_MODEL_HAIKU", "CORTEX_GEN_MODE"]) delete process.env[k];

const ISSUER = "https://cortex.test";
const MCP_URL = `${ISSUER}/mcp`;
const REDIRECT = "https://claude.ai/api/mcp/auth_callback";
const ALICE = "usr_alice_format_libre";
let alice: Client;

// ── Faux fournisseur : chaque appel est gardé, la réponse est celle que le test a posée ──
type Body = { model: string; max_tokens: number; output_config?: { effort?: string }; messages?: Array<{ content: unknown }>; system?: unknown };
const bodies: Body[] = [];
let reply: (body: Body) => string | null = () => "{}";
let server: http.Server;

function sse(res: http.ServerResponse, text: string) {
  res.writeHead(200, { "content-type": "text/event-stream" });
  const send = (event: string, data: object) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  send("message_start", { type: "message_start", message: { id: "msg_t", type: "message", role: "assistant", model: "claude-sonnet-5-5", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } } });
  send("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
  send("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } });
  send("content_block_stop", { type: "content_block_stop", index: 0 });
  send("message_delta", { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 20 } });
  send("message_stop", { type: "message_stop" });
  res.end();
}

before(async () => {
  delete process.env.CORTEX_USER;
  server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (d) => (raw += d));
    req.on("end", () => {
      const body = JSON.parse(raw || "{}") as Body;
      bodies.push(body);
      const text = reply(body);
      // null : le fournisseur tombe (500), ce n'est pas la réponse du modèle qui est en cause.
      if (text === null) { res.writeHead(500, { "content-type": "application/json" }); res.end(JSON.stringify({ type: "error", error: { type: "api_error", message: "panne" } })); return; }
      sse(res, text);
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  process.env.LLM_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const { ensureCoursesLoaded } = await import("../lib/courses");
  await ensureCoursesLoaded();
  const { authRun } = await import("../db/auth-store");
  await authRun(`INSERT INTO users (id, email, name) VALUES (?,?,?)`, ALICE, "alice@example.com", "Alice");
  alice = await mcp(ALICE);
});

beforeEach(() => {
  bodies.length = 0;
  reply = () => "{}";
});

after(async () => {
  await alice?.close();
  await new Promise<void>((r) => server.close(() => r()));
  const { closePostgres } = await import("../db/driver-postgres");
  await closePostgres();
  for (const k of [...Object.keys(ENV), "LLM_BASE_URL"]) delete process.env[k];
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

// ── Client MCP réel (même chemin que tests/mcp-profil-cours) ──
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

type ToolResult = { isError?: boolean; content?: Array<{ type: string; text?: string }>; structuredContent?: Record<string, unknown> };
const call = async (client: Client, name: string, args: Record<string, unknown> = {}) => (await client.callTool({ name, arguments: args })) as ToolResult;
const out = <T>(r: ToolResult) => { assert.equal(r.isError, undefined, r.content?.[0]?.text); return r.structuredContent as T; };
const d = (key: string, value: string | number | boolean | null, provenance = "declared") => ({ key, value, provenance });
type Updated = { changed: string[]; kept: string[]; rejected: Array<{ key: string; reason: string }> };
type Field = { key: string; value: unknown; provenance: string };
const field = async (key: string) => out<{ fields: Field[] }>(await call(alice, "get_student_profile")).fields.find((f) => f.key === key);
const newCourse = async (name: string, code: string, extra: Record<string, unknown> = {}) =>
  out<{ course: { id: string } }>(await call(alice, "create_course", { name, code, ...extra })).course.id;

/** Le format tel que le générateur le lit pour ce cours. */
async function generatorFormat(courseId: string) {
  const { runWithUser } = await import("../db/context");
  const { runWithCourse } = await import("../db/client");
  const { resolveExamFormat } = await import("../lib/exam-format");
  return runWithUser(ALICE, () => runWithCourse(courseId, () => resolveExamFormat()));
}

/** Réponse du modèle : le format structuré de chaque texte, rangé par l'id du cours. */
const formats = (items: Array<Record<string, unknown>>) => () => JSON.stringify({ formats: items });
const prompt = (b: Body) => JSON.stringify([b.system ?? null, b.messages ?? []]);

test("un texte libre pour un cours relié sans format devient le format du cours, lu par le générateur : un appel Sonnet, effort bas", async () => {
  const id = await newCourse("Topologie", "MATH-310");
  reply = formats([{ course: id, kind: "exercises", question_count: 4, duration_min: 180, language: null, answer_mode: null, documents: "none" }]);

  const r = out<Updated>(await call(alice, "update_student_profile", { changes: [
    d("courses.topo.cortex_course", id), d("courses.topo.exam.format", "écrit, 3 h, 4 exercices, sans documents"),
  ] }));
  assert.deepEqual(r.rejected, []);

  assert.equal(bodies.length, 1, "un seul appel au modèle");
  assert.equal(bodies[0].model, "claude-sonnet-5-5");
  assert.equal(bodies[0].output_config?.effort, "low");
  assert.match(prompt(bodies[0]), /écrit, 3 h, 4 exercices, sans documents/);

  const f = await generatorFormat(id);
  assert.deepEqual([f.basis, f.kind, f.questionCount, f.durationMin], ["declared", "exercises", 4, 180], "le générateur suit le format structuré");
  const shown = await field("courses.topo.exam.format");
  assert.equal(shown?.value, "written exercises, 4 questions, 180 min", "la fiche montre le format du cours");
  assert.equal(shown?.provenance, "declared");
});

test("un texte déduit, une fois converti, reste « deduced » dans la fiche : l'assistant le fait encore confirmer", async () => {
  const id = await newCourse("Probabilités", "MATH-232");
  reply = formats([{ course: id, kind: "qcm", question_count: 20, duration_min: 120, language: null, answer_mode: "single", documents: null }]);
  out(await call(alice, "update_student_profile", { changes: [
    d("courses.proba.cortex_course", id), d("courses.proba.exam.format", "QCM de 20 questions en 2 h, je crois", "deduced"),
  ] }));
  assert.equal(bodies.length, 1);
  assert.equal((await generatorFormat(id)).kind, "qcm");
  const shown = await field("courses.proba.exam.format");
  assert.equal(shown?.value, "multiple choice, 20 questions, 120 min");
  assert.equal(shown?.provenance, "deduced");
});

test("format déclaré sur le cours : il reste prioritaire, le texte libre est refusé et le modèle n'est pas appelé", async () => {
  const id = await newCourse("Économie", "ECO-101", { exam_format: { kind: "essay", question_count: 2, duration_min: 240 } });
  const r = out<Updated>(await call(alice, "update_student_profile", { changes: [
    d("courses.eco.cortex_course", id), d("courses.eco.exam.format", "QCM de 30 questions"),
  ] }));
  assert.deepEqual(r.rejected.map((x) => x.key), ["courses.eco.exam.format"]);
  assert.equal(bodies.length, 0, "aucun appel au modèle");
  assert.equal((await generatorFormat(id)).kind, "essay");
});

test("un texte qui ne dit pas le genre d'examen reste du texte, et n'est envoyé qu'une fois", async () => {
  const id = await newCourse("Philosophie", "HUM-110");
  reply = formats([{ course: id, kind: null, question_count: null, duration_min: null, language: null, answer_mode: null, documents: null }]);
  out(await call(alice, "update_student_profile", { changes: [d("courses.philo.cortex_course", id), d("courses.philo.exam.format", "on verra en janvier")] }));
  assert.equal(bodies.length, 1);
  assert.equal((await field("courses.philo.exam.format"))?.value, "on verra en janvier", "le texte reste lisible dans la fiche");
  assert.equal((await generatorFormat(id)).basis, "unknown", "le générateur n'a pas de format inventé");
  // Une autre écriture de la fiche ne renvoie pas ce texte au modèle.
  out(await call(alice, "update_student_profile", { changes: [d("courses.philo.credits", 3)] }));
  assert.equal(bodies.length, 1, "une seule passe par texte");
});

test("une réponse illisible n'est pas redemandée (une seule passe) et le texte n'est plus renvoyé", async () => {
  const id = await newCourse("Chimie organique", "CH-210");
  reply = () => "ceci n'est pas du JSON";
  out(await call(alice, "update_student_profile", { changes: [d("courses.orga.cortex_course", id), d("courses.orga.exam.format", "écrit, 3 h")] }));
  assert.equal(bodies.length, 1, "aucun rejeu");
  assert.equal((await field("courses.orga.exam.format"))?.value, "écrit, 3 h");
  out(await call(alice, "update_student_profile", { changes: [d("courses.orga.credits", 5)] }));
  assert.equal(bodies.length, 1);
});

test("panne du fournisseur : la fiche est écrite, le texte attend, et il est converti à la prochaine écriture", async () => {
  const id = await newCourse("Électronique", "EE-201");
  reply = () => null;
  const r = out<Updated>(await call(alice, "update_student_profile", { changes: [d("courses.elec.cortex_course", id), d("courses.elec.exam.format", "QCM, 1 h 30")] }));
  assert.deepEqual(r.rejected, []);
  assert.equal(bodies.length, 1);
  assert.equal((await field("courses.elec.exam.format"))?.value, "QCM, 1 h 30");
  reply = formats([{ course: id, kind: "qcm", question_count: null, duration_min: 90, language: null, answer_mode: null, documents: null }]);
  out(await call(alice, "update_student_profile", { changes: [d("courses.elec.credits", 4)] }));
  assert.equal(bodies.length, 2, "nouvel essai");
  assert.deepEqual([(await generatorFormat(id)).kind, (await generatorFormat(id)).durationMin], ["qcm", 90]);
});

test("un format venu d'un texte : un nouveau texte le remplace et il est reconverti ; un format déclaré ensuite l'emporte", async () => {
  const id = await newCourse("Analyse numérique", "MATH-251");
  reply = formats([{ course: id, kind: "exercises", question_count: 5, duration_min: 180, language: null, answer_mode: null, documents: null }]);
  out(await call(alice, "update_student_profile", { changes: [d("courses.num.cortex_course", id), d("courses.num.exam.format", "écrit, 5 exercices, 3 h")] }));
  assert.equal((await generatorFormat(id)).questionCount, 5);

  reply = formats([{ course: id, kind: "exercises", question_count: 4, duration_min: 180, language: null, answer_mode: null, documents: "notes" }]);
  const r = out<Updated>(await call(alice, "update_student_profile", { changes: [d("courses.num.exam.format", "finalement 4 exercices, 3 h, une feuille A4 autorisée")] }));
  assert.deepEqual(r.rejected, [], "le format venait du texte de la fiche : un nouveau texte le remplace");
  assert.equal(bodies.length, 2);
  assert.equal((await generatorFormat(id)).questionCount, 4);
  assert.equal((await field("courses.num.exam.format"))?.value, "written exercises, 4 questions, 180 min");

  // Déclaré sur le cours (set_exam_format) : le texte n'est plus la source, un nouveau texte ne le contredit pas.
  out(await call(alice, "set_exam_format", { course: id, kind: "qcm", question_count: 25, duration_min: 120 }));
  const after = out<Updated>(await call(alice, "update_student_profile", { changes: [d("courses.num.exam.format", "écrit, 2 exercices")] }));
  assert.deepEqual(after.rejected.map((x) => x.key), ["courses.num.exam.format"]);
  assert.equal(bodies.length, 2);
  assert.equal((await generatorFormat(id)).kind, "qcm");
});

test("effacer le format dans la fiche efface aussi le format qui venait de son texte", async () => {
  const id = await newCourse("Statistique", "MATH-240");
  reply = formats([{ course: id, kind: "mixed", question_count: 10, duration_min: 120, language: null, answer_mode: null, documents: null }]);
  out(await call(alice, "update_student_profile", { changes: [d("courses.stat.cortex_course", id), d("courses.stat.exam.format", "QCM et questions ouvertes, 2 h")] }));
  assert.equal((await generatorFormat(id)).kind, "mixed");
  out(await call(alice, "update_student_profile", { changes: [d("courses.stat.exam.format", null)] }));
  assert.equal((await generatorFormat(id)).basis, "unknown");
  assert.equal(await field("courses.stat.exam.format"), undefined);
});

test("texte resté en attente (panne, migration) : generate_mock_exam le convertit avant de répondre format_required", async () => {
  const id = await newCourse("Géométrie", "MATH-213");
  reply = () => null;
  out(await call(alice, "update_student_profile", { changes: [d("courses.geo.cortex_course", id), d("courses.geo.exam.format", "QCM de 12 questions, 1 h")] }));
  assert.equal((await generatorFormat(id)).basis, "unknown", "panne : le texte attend");

  reply = formats([{ course: id, kind: "qcm", question_count: 12, duration_min: 60, language: null, answer_mode: null, documents: null }]);
  const r = await call(alice, "generate_mock_exam", { course: id });
  assert.notEqual((r.structuredContent as { error?: { code?: string } } | undefined)?.error?.code, "format_required", r.content?.[0]?.text);
  assert.doesNotMatch(r.content?.[0]?.text ?? "", /format_required|do not specify the exam format/);
  assert.equal(bodies.length, 2, "une conversion, au moment où le générateur en a besoin");
  assert.deepEqual([(await generatorFormat(id)).kind, (await generatorFormat(id)).questionCount], ["qcm", 12]);
});
