/**
 * UPLOAD PAR L'ASSISTANT (B10, lib/method/upload) — par les vraies coutures : l'outil MCP
 * request_upload (client MCP v2 en mémoire, jeton OAuth réel), puis la route publique
 * /api/upload/<ticket> appelée comme le ferait curl ou un navigateur, et send_upload_chunk.
 *
 * Verrouillé : le ticket est la seule autorisation (usage unique, expiration, lié au compte et
 * au cours) ; un fichier refusé (format, PDF invalide) ne brûle pas le ticket ; le fichier
 * atterrit comme un dépôt de l'app (dossier de la catégorie, dédoublonnage) ; le CORS est
 * ouvert sans identifiants ; les morceaux d'un autre compte sont refusés.
 */
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { textPdf } from "./helpers/pdf";

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-upload-"));
process.env.CORTEX_DATA_DIR = DATA_DIR;
process.env.DB_DRIVER = "postgres";
process.env.DATABASE_URL = "pglite://memory";
process.env.MCP_ENABLED = "1";
process.env.AUTH_URL = "https://cortex.test";
process.env.LLM_BASE_URL = "http://127.0.0.1:9/v1";

const ISSUER = "https://cortex.test";
const MCP_URL = `${ISSUER}/mcp`;
const REDIRECT = "https://claude.ai/api/mcp/auth_callback";
const ALICE = "usr_alice_upload";
const BOB = "usr_bob_upload";
const ENV_KEYS = ["CORTEX_DATA_DIR", "DB_DRIVER", "DATABASE_URL", "MCP_ENABLED", "AUTH_URL", "LLM_BASE_URL"];
const ingests: string[] = [];

before(async () => {
  delete process.env.CORTEX_USER;
  const { setStatfsForTests } = await import("../lib/storage-quota");
  setStatfsForTests(() => ({ free: 100 * 1024 ** 3, total: 200 * 1024 ** 3 }));
  const { setIngestStarterForTests } = await import("../lib/method/upload");
  setIngestStarterForTests(async (course) => { ingests.push(course); return "started"; });
  const { ensureCoursesLoaded } = await import("../lib/courses");
  await ensureCoursesLoaded();
  const { authRun } = await import("../db/auth-store");
  await authRun(`INSERT INTO users (id, email, name) VALUES (?,?,?)`, ALICE, "alice@example.com", "Alice");
  await authRun(`INSERT INTO users (id, email, name) VALUES (?,?,?)`, BOB, "bob@example.com", "Bob");
});

after(async () => {
  const { setStatfsForTests } = await import("../lib/storage-quota");
  setStatfsForTests(null);
  const { setIngestStarterForTests } = await import("../lib/method/upload");
  setIngestStarterForTests(null);
  const { closePostgres } = await import("../db/driver-postgres");
  await closePostgres();
  for (const k of ENV_KEYS) delete process.env[k];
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

/** Le même contenu redéposé sous ce nom est rendu tel quel (dédoublonnage par empreinte) : preuve que les octets rangés sont ceux-là. */
async function sameAsStored(course: string, name: string, data: Buffer, category: "exercises" | "notes"): Promise<boolean> {
  const { runWithUser } = await import("../db/context");
  const { runWithCourse } = await import("../db/client");
  const { addFileSource } = await import("../lib/course-source");
  const again = await runWithUser(ALICE, () => runWithCourse(course, () => addFileSource(course, { name, data, category, contentType: "application/octet-stream" })));
  return again.name === name;
}

/** Appel de la route publique, comme curl (PUT brut) ou un formulaire (POST multipart). */
async function send(url: string, init: RequestInit): Promise<{ status: number; body: Record<string, unknown>; headers: Headers }> {
  const { PUT, POST, OPTIONS } = await import("../app/api/upload/[token]/route");
  const req = new Request(url, init);
  const token = new URL(url).pathname.split("/").pop()!;
  const ctx = { params: Promise.resolve({ token }) };
  const res = req.method === "PUT" ? await PUT(req, ctx) : req.method === "POST" ? await POST(req, ctx) : await OPTIONS();
  const raw = await res.text();
  return { status: res.status, body: raw ? JSON.parse(raw) : {}, headers: res.headers };
}

let alice: Client;
let courseId = "";

test("request_upload rend une URL à usage unique sous /api/upload/, avec les commandes pour l'envoyer", async () => {
  alice = await mcp(ALICE);
  const created = await call(alice, "create_course", { name: "Probabilités", code: "PROB-1" });
  courseId = (created.structuredContent as { course: { id: string } }).course.id;
  const r = await call(alice, "request_upload", { course: "PROB-1", filename: "serie-3.pdf", category: "exercises" });
  assert.equal(r.isError, undefined, JSON.stringify(r.content));
  const out = r.structuredContent as { upload_url: string; category: string; how_to: { shell: string; browser: string } };
  assert.match(out.upload_url, /^https:\/\/cortex\.test\/api\/upload\/cx_up_[A-Za-z0-9_-]+$/);
  assert.equal(out.category, "exercises");
  assert.match(out.how_to.shell, /^curl -sS -T 'serie-3\.pdf' 'https:\/\/cortex\.test\/api\/upload\/cx_up_/);
  // Un nom piégé reste du texte pour le shell : entre guillemets simples, aucune substitution.
  const trap = await call(alice, "request_upload", { course: "PROB-1", filename: "x$(touch pwned)`id`'s.pdf" });
  assert.equal((trap.structuredContent as { how_to: { shell: string } }).how_to.shell.split(" '")[0], "curl -sS -T");
  assert.match((trap.structuredContent as { how_to: { shell: string } }).how_to.shell, /-T 'x\$\(touch pwned\)`id`'\\''s\.pdf' /);
  assert.match(out.how_to.browser, /method: "PUT"/);
});

test("PUT du PDF : rangé dans series/ du cours, ingestion lancée ; la même URL ne sert qu'une fois", async () => {
  const r = await call(alice, "request_upload", { course: "PROB-1", filename: "serie-4.pdf", category: "exercises" });
  const url = (r.structuredContent as { upload_url: string }).upload_url;
  const pdf = textPdf("Serie 4 exercice 1");
  const sent = await send(url, { method: "PUT", body: new Uint8Array(pdf), headers: { "content-type": "application/pdf" } });
  assert.equal(sent.status, 201, JSON.stringify(sent.body));
  assert.equal(sent.body.folder, "series");
  assert.equal(sent.body.file, "serie-4.pdf");
  assert.equal(sent.headers.get("access-control-allow-origin"), "*");
  assert.deepEqual(ingests.slice(-1), [courseId]);
  assert.equal(await sameAsStored(courseId, "serie-4.pdf", pdf, "exercises"), true, "les octets envoyés sont ceux rangés");
  const again = await send(url, { method: "PUT", body: new Uint8Array(pdf) });
  assert.equal(again.status, 404);
  assert.equal(again.body.error, "ticket_invalid");
});

test("POST multipart (curl -F file=@…) ; sans catégorie, le nom décide comme dans l'app", async () => {
  const r = await call(alice, "request_upload", { course: "PROB-1", filename: "final-2024.pdf" });
  assert.equal((r.structuredContent as { category: string | null }).category, null);
  const form = new FormData();
  form.set("file", new Blob([new Uint8Array(textPdf("Final exam 2024"))], { type: "application/pdf" }), "whatever.pdf");
  // Comme curl -F : corps multipart sérialisé, avec sa longueur.
  const encoded = new Response(form);
  const body = new Uint8Array(await encoded.arrayBuffer());
  const sent = await send((r.structuredContent as { upload_url: string }).upload_url, {
    method: "POST", body, headers: { "content-type": encoded.headers.get("content-type")!, "content-length": String(body.byteLength) },
  });
  assert.equal(sent.status, 201, JSON.stringify(sent.body));
  assert.equal(sent.body.file, "final-2024.pdf", "le nom vient du ticket, pas du formulaire");
});

test("fichier refusé (PDF invalide, corps vide) : erreur lisible, et le ticket reste valable", async () => {
  const r = await call(alice, "request_upload", { course: "PROB-1", filename: "cours-1.pdf", category: "lecture" });
  const url = (r.structuredContent as { upload_url: string }).upload_url;
  const bad = await send(url, { method: "PUT", body: "<html>login page</html>" });
  assert.equal(bad.status, 415, JSON.stringify(bad.body));
  assert.match(String(bad.body.message), /PDF/);
  const empty = await send(url, { method: "PUT", body: new Uint8Array(0) });
  assert.equal(empty.status, 400);
  const good = await send(url, { method: "PUT", body: new Uint8Array(textPdf("Cours 1")) });
  assert.equal(good.status, 201, JSON.stringify(good.body));
  assert.equal(good.body.folder, "lectures");
});

test("ticket inventé ou expiré : 404 sans rien ranger", async () => {
  const forged = await send(`${ISSUER}/api/upload/cx_up_${"A".repeat(43)}`, { method: "PUT", body: new Uint8Array(textPdf("x")) });
  assert.equal(forged.status, 404);
  const junk = await send(`${ISSUER}/api/upload/..%2F..%2Fetc`, { method: "PUT", body: new Uint8Array(textPdf("x")) });
  assert.equal(junk.status, 404);
  const r = await call(alice, "request_upload", { course: "PROB-1", filename: "old.pdf" });
  const url = (r.structuredContent as { upload_url: string }).upload_url;
  const { authRun } = await import("../db/auth-store");
  const { digest } = await import("../lib/oauth/secrets");
  await authRun(`UPDATE upload_tickets SET expires_at = ? WHERE token_hash = ?`, "2000-01-01 00:00:00", digest(url.split("/").pop()!));
  assert.equal((await send(url, { method: "PUT", body: new Uint8Array(textPdf("x")) })).status, 404);
});

test("taille bornée : au-delà de 30 Mo, 413 pendant la lecture, et le ticket reste valable", async () => {
  const r = await call(alice, "request_upload", { course: "PROB-1", filename: "gros.pdf" });
  const url = (r.structuredContent as { upload_url: string }).upload_url;
  const big = new Uint8Array(30 * 1024 * 1024 + 1);
  big.set(Buffer.from("%PDF-1.4\n"));
  const tooBig = await send(url, { method: "PUT", body: big });
  assert.equal(tooBig.status, 413, JSON.stringify(tooBig.body));
  assert.equal((await send(url, { method: "PUT", body: new Uint8Array(textPdf("petit")) })).status, 201, "ticket non brûlé par le refus");
});

test("refus de l'outil : extension non acceptée, cours d'un autre compte introuvable", async () => {
  assert.equal(errorCode(await call(alice, "request_upload", { course: "PROB-1", filename: "photo.exe" })), "invalid_input");
  const bob = await mcp(BOB);
  assert.equal(errorCode(await call(bob, "request_upload", { course: courseId, filename: "x.pdf" })), "not_found");
});

test("CORS : OPTIONS répond sans identifiants (origine *, PUT et POST)", async () => {
  const pre = await send(`${ISSUER}/api/upload/cx_up_${"B".repeat(43)}`, { method: "OPTIONS" });
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get("access-control-allow-origin"), "*");
  assert.match(pre.headers.get("access-control-allow-methods") ?? "", /PUT/);
  assert.equal(pre.headers.get("access-control-allow-credentials"), null);
});

test("send_upload_chunk : morceaux dans le désordre, assemblés au dernier ; ceux d'un autre compte sont refusés", async () => {
  const r = await call(alice, "request_upload", { course: "PROB-1", filename: "notes-semaine-1.md", category: "notes" });
  const url = (r.structuredContent as { upload_url: string }).upload_url;
  const content = "# Semaine 1\n\n" + "Loi des grands nombres. ".repeat(1500);
  const b64 = Buffer.from(content, "utf8").toString("base64");
  const size = 16_000;
  const parts = Math.ceil(b64.length / size);
  assert.ok(parts >= 3);
  const bob = await mcp(BOB);
  assert.equal(errorCode(await call(bob, "send_upload_chunk", { upload_url: url, part: 0, parts, data_base64: b64.slice(0, size) })), "not_found");
  for (const i of [2, 0, ...Array.from({ length: parts }, (_, k) => k).filter((k) => k !== 2 && k !== 0)]) {
    const res = await call(alice, "send_upload_chunk", { upload_url: url, part: i, parts, data_base64: b64.slice(i * size, (i + 1) * size) });
    assert.equal(res.isError, undefined, JSON.stringify(res.content));
    const out = res.structuredContent as { status: string; stored: { folder: string; file: string } | null };
    if (out.status === "stored") {
      assert.equal(out.stored?.folder, "notes");
      assert.equal(await sameAsStored(courseId, out.stored!.file, Buffer.from(content, "utf8"), "notes"), true, "le fichier réassemblé est l'original");
    }
  }
  assert.equal(errorCode(await call(alice, "send_upload_chunk", { upload_url: url, part: 0, parts, data_base64: "AAAA" })), "not_found", "ticket consommé");
});

test("send_upload_chunk : morceau trop long ou fichier assemblé au-delà de 256 Ko refusés", async () => {
  const r = await call(alice, "request_upload", { course: "PROB-1", filename: "gros-notes.md", category: "notes" });
  const url = (r.structuredContent as { upload_url: string }).upload_url;
  assert.equal(errorCode(await call(alice, "send_upload_chunk", { upload_url: url, part: 0, parts: 2, data_base64: "A".repeat(16_004) })), "invalid_input");
  const b64 = Buffer.alloc(260 * 1024, 65).toString("base64");
  const parts = Math.ceil(b64.length / 16_000);
  let last: ToolResult | null = null;
  for (let i = 0; i < parts; i++) last = await call(alice, "send_upload_chunk", { upload_url: url, part: i, parts, data_base64: b64.slice(i * 16_000, (i + 1) * 16_000) });
  assert.equal(errorCode(last!), "invalid_input", JSON.stringify(last?.content));
  assert.match(JSON.stringify(last?.content), /256 KB/);
});

test("cours supprimé : son ticket ne sert plus à rien (404), tickets et morceaux effacés avec lui", async () => {
  const created = await call(alice, "create_course", { name: "Cours éphémère", code: "TMP-1" });
  const tmp = (created.structuredContent as { course: { id: string } }).course.id;
  const r = await call(alice, "request_upload", { course: "TMP-1", filename: "a.md", category: "notes" });
  const url = (r.structuredContent as { upload_url: string }).upload_url;
  assert.equal((await call(alice, "send_upload_chunk", { upload_url: url, part: 0, parts: 2, data_base64: "IyBB" })).isError, undefined);
  const { deleteCourseWithData } = await import("../lib/course-deletion");
  await deleteCourseWithData(ALICE, tmp);
  assert.equal((await send(url, { method: "PUT", body: "# A" })).status, 404);
  const { authGet } = await import("../db/auth-store");
  const left = await authGet<{ n: number }>(`SELECT (SELECT count(*) FROM upload_tickets WHERE course = ?) + (SELECT count(*) FROM upload_chunks) n`, tmp);
  assert.equal(Number(left?.n), 0);
});

test("au plus 20 envois en attente par compte ; un envoi fait libère sa place ; les morceaux d'un ticket qui n'est plus ouvert sont effacés", async () => {
  const CAROL = "usr_carol_upload";
  const { authRun, authGet } = await import("../db/auth-store");
  const { digest } = await import("../lib/oauth/secrets");
  await authRun(`INSERT INTO users (id, email, name) VALUES (?,?,?)`, CAROL, "carol@example.com", "Carol");
  const carol = await mcp(CAROL);
  const out = <T = unknown>(r: ToolResult) => { assert.equal(r.isError, undefined, r.content?.[0]?.text); return r.structuredContent as T; };
  out(await call(carol, "create_course", { name: "Analyse", code: "ANA-1" }));
  const urls: string[] = [];
  for (let i = 0; i < 20; i++) urls.push(out<{ upload_url: string }>(await call(carol, "request_upload", { course: "ANA-1", filename: `s${i}.md` })).upload_url);
  const full = await call(carol, "request_upload", { course: "ANA-1", filename: "s20.md" });
  assert.equal(errorCode(full), "quota_exceeded");
  assert.match(full.content?.[0]?.text ?? "", /20 uploads/);
  assert.equal((await send(urls[0], { method: "PUT", body: "# S0" })).status, 201);
  out(await call(carol, "request_upload", { course: "ANA-1", filename: "s20.md" }));

  out(await call(carol, "send_upload_chunk", { upload_url: urls[1], part: 0, parts: 2, data_base64: "IyBB" }));
  await authRun(`UPDATE upload_tickets SET expires_at = ? WHERE token_hash = ?`, "2000-01-01 00:00:00", digest(urls[1].split("/").pop()!));
  out(await call(carol, "request_upload", { course: "ANA-1", filename: "s21.md" }));
  const left = await authGet<{ n: number }>(`SELECT count(*) n FROM upload_chunks`);
  assert.equal(Number(left?.n), 0, "ticket expiré : ses morceaux ne servent plus, ils partent tout de suite");
  await carol.close();
});

test("compte gratuit, indexation pas démarrée (quota du jour) : le reçu dit le délai avant que l'original parte", async () => {
  const { setIngestStarterForTests } = await import("../lib/method/upload");
  setIngestStarterForTests(async () => "not_started");
  process.env.BILLING_ENABLED = "1"; // sans facturation, aucun compte n'est gratuit (lib/originals/policy)
  try {
    const r = await call(alice, "request_upload", { course: "PROB-1", filename: "tard.md", category: "notes" });
    const sent = await send((r.structuredContent as { upload_url: string }).upload_url, { method: "PUT", body: "# Tard" });
    assert.equal(sent.status, 201);
    assert.equal(sent.body.indexing, "not_started");
    assert.match(String(sent.body.message), /prepare_course within 24 hours/);
  } finally {
    delete process.env.BILLING_ENABLED;
    setIngestStarterForTests(async (course) => { ingests.push(course); return "started"; });
  }
});

test("add_course_source publie l'indication de fichier de ChatGPT, sans changer l'outil pour les autres clients", async () => {
  const listed = await alice.listTools();
  const tool = listed.tools.find((t) => t.name === "add_course_source")!;
  assert.deepEqual((tool._meta as Record<string, unknown>)["openai/fileParams"], ["file"]);
  const file = (tool.inputSchema.properties as Record<string, { properties?: Record<string, unknown>; required?: string[] }>).file;
  assert.deepEqual(Object.keys(file.properties ?? {}).sort(), ["download_url", "file_id", "file_name", "mime_type"]);
  assert.deepEqual([...(file.required ?? [])].sort(), ["download_url", "file_id"]);
});

test("add_course_source (texte), compte qui garde ses originaux : l'indexation gratuite démarre comme pour un envoi, la séance de séries n'attend pas prepare_course", async () => {
  const before = ingests.length;
  const r = await call(alice, "add_course_source", { course: "PROB-1", title: "Serie 5", category: "exercises", text: "Exercice 1 : Calculer P(A ∩ B)." });
  assert.equal(r.isError, undefined, JSON.stringify(r.content));
  assert.deepEqual(ingests.slice(before), [courseId], "une ingestion lancée pour ce cours");
  const next = (r.structuredContent as { next_steps: string }).next_steps;
  assert.match(next, /indexing has started \(free\)/);
  assert.doesNotMatch(next, /Free account/, "rien n'est dit d'un compte gratuit à un compte qui garde ses originaux");
});
