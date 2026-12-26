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
// Des centaines d'appels send_upload_chunk en quelques secondes : le débit par compte (120/min) n'est pas le sujet ici.
process.env.MCP_RATE_LIMIT_PER_MIN = "unlimited";

const ISSUER = "https://cortex.test";
const MCP_URL = `${ISSUER}/mcp`;
const REDIRECT = "https://claude.ai/api/mcp/auth_callback";
const ALICE = "usr_alice_upload";
const BOB = "usr_bob_upload";
const ENV_KEYS = ["CORTEX_DATA_DIR", "DB_DRIVER", "DATABASE_URL", "MCP_ENABLED", "AUTH_URL", "LLM_BASE_URL", "MCP_RATE_LIMIT_PER_MIN"];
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
  assert.equal("cortex_push" in out.how_to, false, "commande non proposée tant que PUSH_ENABLED est coupé");
});

test("PUSH_ENABLED : how_to donne aussi la ligne cortex push exacte, avec le cours, sans jeton", async () => {
  process.env.PUSH_ENABLED = "1";
  try {
    const r = await call(alice, "request_upload", { course: "PROB-1", filename: "série 3 d'Ana.pdf" });
    const how = (r.structuredContent as { how_to: { cortex_push: string } }).how_to.cortex_push;
    assert.ok(how.startsWith(`cortex push 'série 3 d'\\''Ana.pdf' --course ${courseId} `), how);
    assert.match(how, /https:\/\/cortex\.test\/compte/);
    assert.match(how, /token never goes through the conversation/);
  } finally { delete process.env.PUSH_ENABLED; }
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
  // Ticket consommé : un morceau de plus est refusé, en disant où le fichier a été rangé (reprise après une réponse perdue).
  const after = await call(alice, "send_upload_chunk", { upload_url: url, part: 0, parts, data_base64: "AAAA" });
  assert.equal(errorCode(after), "conflict");
  assert.match(after.content?.[0]?.text ?? "", /upload is complete: the file was stored as notes\//);
});

test("send_upload_chunk : morceau au-delà de 32 000 caractères refusé ; un fichier qui dépasse 30 Mo est refusé dès qu'il les dépasse", async () => {
  const { putChunk } = await import("../lib/method/upload");
  const r = await call(alice, "request_upload", { course: "PROB-1", filename: "trop-gros.pdf", category: "exercises" });
  const url = (r.structuredContent as { upload_url: string }).upload_url;
  assert.equal(errorCode(await call(alice, "send_upload_chunk", { upload_url: url, part: 0, parts: 2, data_base64: "A".repeat(32_004) })), "invalid_input");
  // 32 000 car. = 24 000 octets : 30 Mo (31 457 280 o) sont dépassés au 1 311e morceau (couture du module : 1 311 appels MCP n'apportent rien de plus).
  const chunk = "A".repeat(32_000);
  const parts = 1400;
  let refused: unknown = null;
  for (let i = 0; i < parts && !refused; i++) await putChunk(ALICE, url, i, parts, chunk).catch((e) => { refused = e; });
  assert.ok(refused, "refus attendu");
  assert.equal((refused as { status: number }).status, 413);
  assert.match((refused as Error).message, /30 MB/);
  const { authGet } = await import("../db/auth-store");
  const left = await authGet<{ n: number }>(`SELECT count(*) n FROM upload_chunks`);
  assert.equal(Number(left?.n), 0, "les morceaux d'un fichier trop gros ne restent pas en base");
});

/** "0-3,7,9-10" → [0,1,2,3,7,9,10]. */
function expand(ranges: string): number[] {
  if (!ranges) return [];
  return ranges.split(",").flatMap((r) => {
    const [a, b] = r.split("-").map(Number);
    return Array.from({ length: (b ?? a) - a + 1 }, (_, k) => a + k);
  });
}

type ChunkOut = { status: string; received: number; parts: number; missing: string; missing_count: number; expires_at: string; stored: { folder: string; file: string; bytes: number } | null };

test("gros PDF (14 Mo) par morceaux : désordre, morceau renvoyé deux fois, reprise après coupure, sha256 vérifié, rangé comme un dépôt normal", async () => {
  const pdf = Buffer.concat([textPdf("Exercise Book CS-200"), crypto.randomBytes(14 * 1024 * 1024)]);
  const sha256 = crypto.createHash("sha256").update(pdf).digest("hex");
  const r = await call(alice, "request_upload", { course: "PROB-1", filename: "exercise-book.pdf", category: "exercises", sha256 });
  assert.equal(r.isError, undefined, JSON.stringify(r.content));
  const url = (r.structuredContent as { upload_url: string }).upload_url;
  const b64 = pdf.toString("base64");
  const size = 32_000;
  const parts = Math.ceil(b64.length / size);
  assert.ok(parts > 500, `${parts} morceaux`);
  const piece = (i: number) => b64.slice(i * size, (i + 1) * size);
  const send1 = async (i: number) => {
    const res = await call(alice, "send_upload_chunk", { upload_url: url, part: i, parts, data_base64: piece(i) });
    assert.equal(res.isError, undefined, `${i} : ${JSON.stringify(res.content)}`);
    return res.structuredContent as ChunkOut;
  };
  // Désordre déterministe ; la « coupure » survient après les deux tiers.
  const order = Array.from({ length: parts }, (_, i) => i).sort((a, b) => ((a * 7919) % parts) - ((b * 7919) % parts) || a - b);
  const cut = Math.floor((parts * 2) / 3);
  for (const i of order.slice(0, cut)) assert.equal((await send1(i)).status, "part_received");
  const again = await send1(order[3]);
  assert.equal(again.received, cut, "un morceau renvoyé ne compte qu'une fois");

  // Reprise : l'assistant a perdu le fil ; il demande l'état sans renvoyer de données.
  const state = await call(alice, "send_upload_chunk", { upload_url: url });
  assert.equal(state.isError, undefined, JSON.stringify(state.content));
  const st = state.structuredContent as ChunkOut;
  assert.equal(st.status, "pending");
  assert.equal(st.received, cut);
  assert.equal(st.parts, parts);
  assert.equal(st.missing_count, parts - cut);
  assert.deepEqual(expand(st.missing), order.slice(cut).sort((a, b) => a - b));

  let last: ChunkOut | null = null;
  for (const i of expand(st.missing)) last = await send1(i);
  assert.equal(last?.status, "stored");
  assert.equal(last?.stored?.folder, "series");
  assert.equal(last?.stored?.bytes, pdf.length);
  assert.equal(await sameAsStored(courseId, last!.stored!.file, pdf, "exercises"), true, "le fichier réassemblé est l'original, octet pour octet");
});

test("sha256 faux (donné au premier morceau) : refusé à l'assemblage, morceaux gardés ; le bon morceau renvoyé, le fichier est rangé", async () => {
  const content = Buffer.from("# Notes\n\n" + "Variance et covariance. ".repeat(3000), "utf8");
  const good = crypto.createHash("sha256").update(content).digest("hex");
  const r = await call(alice, "request_upload", { course: "PROB-1", filename: "notes-sha.md", category: "notes" });
  const url = (r.structuredContent as { upload_url: string }).upload_url;
  const b64 = content.toString("base64");
  const size = 30_000;
  const parts = Math.ceil(b64.length / size);
  assert.ok(parts >= 3);
  // Le morceau 1 est abîmé en route (un caractère recopié de travers).
  const piece = (i: number) => b64.slice(i * size, (i + 1) * size);
  const bad = (i: number) => i === 1 ? (piece(1)[0] === "A" ? "B" : "A") + piece(1).slice(1) : piece(i);
  await call(alice, "send_upload_chunk", { upload_url: url, part: 0, parts, data_base64: bad(0), sha256: good });
  let last: ToolResult | null = null;
  for (let i = 1; i < parts; i++) last = await call(alice, "send_upload_chunk", { upload_url: url, part: i, parts, data_base64: bad(i) });
  assert.equal(errorCode(last!), "conflict", JSON.stringify(last?.content));
  assert.match(last?.content?.[0]?.text ?? "", /sha256/);
  const state = (await call(alice, "send_upload_chunk", { upload_url: url })).structuredContent as ChunkOut;
  assert.equal(state.received, parts, "morceaux gardés pour reprendre");
  const fixed = await call(alice, "send_upload_chunk", { upload_url: url, part: 1, parts, data_base64: piece(1) });
  assert.equal(fixed.isError, undefined, JSON.stringify(fixed.content));
  assert.equal((fixed.structuredContent as ChunkOut).status, "stored");
});

test("sha256 donné à request_upload : vérifié aussi pour un envoi direct (PUT), refus sans brûler le ticket", async () => {
  const body = "# Fiche\n\nTCL.";
  const r = await call(alice, "request_upload", { course: "PROB-1", filename: "fiche-sha.md", category: "notes", sha256: "0".repeat(64) });
  assert.equal(r.isError, undefined, JSON.stringify(r.content));
  const url = (r.structuredContent as { upload_url: string }).upload_url;
  const refused = await send(url, { method: "PUT", body });
  assert.equal(refused.status, 409);
  assert.equal(refused.body.error, "sha256_mismatch");
  assert.equal(errorCode(await call(alice, "request_upload", { course: "PROB-1", filename: "x.md", sha256: "pas-un-sha" })), "invalid_input");
});

test("base64 découpé n'importe où (pas un multiple de 4) ou encodé morceau par morceau : les deux se réassemblent", async () => {
  const content = Buffer.from("# Découpe\n\n" + "Espérance conditionnelle. ".repeat(900), "utf8");
  // a) une seule chaîne base64 coupée tous les 10 001 caractères ;
  const a = await call(alice, "request_upload", { course: "PROB-1", filename: "decoupe-a.md", category: "notes" });
  const urlA = (a.structuredContent as { upload_url: string }).upload_url;
  const b64 = content.toString("base64");
  const partsA = Math.ceil(b64.length / 10_001);
  let outA: ChunkOut | null = null;
  for (let i = partsA - 1; i >= 0; i--) outA = (await call(alice, "send_upload_chunk", { upload_url: urlA, part: i, parts: partsA, data_base64: b64.slice(i * 10_001, (i + 1) * 10_001) })).structuredContent as ChunkOut;
  assert.equal(outA?.status, "stored");
  assert.equal(await sameAsStored(courseId, outA!.stored!.file, content, "notes"), true);
  // b) octets coupés tous les 7 000, chaque morceau encodé à part (bourrage « = » au milieu).
  const b = await call(alice, "request_upload", { course: "PROB-1", filename: "decoupe-b.md", category: "notes" });
  const urlB = (b.structuredContent as { upload_url: string }).upload_url;
  const partsB = Math.ceil(content.length / 7_000);
  let outB: ChunkOut | null = null;
  for (let i = 0; i < partsB; i++) outB = (await call(alice, "send_upload_chunk", { upload_url: urlB, part: i, parts: partsB, data_base64: content.subarray(i * 7_000, (i + 1) * 7_000).toString("base64") })).structuredContent as ChunkOut;
  assert.equal(outB?.status, "stored");
  assert.equal(outB?.stored?.bytes, content.length);
});

test("ticket prolongé tant que des morceaux arrivent, jamais au-delà de 48 h après sa création", async () => {
  const { authRun, authGet } = await import("../db/auth-store");
  const { digest } = await import("../lib/oauth/secrets");
  const { nowStr } = await import("../db/q");
  const r = await call(alice, "request_upload", { course: "PROB-1", filename: "long.md", category: "notes" });
  const url = (r.structuredContent as { upload_url: string }).upload_url;
  const hash = digest(url.split("/").pop()!);
  // Créé il y a 10 h, il expirerait dans 1 min : un morceau le repousse à 2 h.
  await authRun(`UPDATE upload_tickets SET created_at = ?, expires_at = ? WHERE token_hash = ?`, nowStr(-10 * 3600_000), nowStr(60_000), hash);
  const out = (await call(alice, "send_upload_chunk", { upload_url: url, part: 0, parts: 3, data_base64: "IyBB" })).structuredContent as ChunkOut;
  const t = Date.parse(out.expires_at.replace(" ", "T") + "Z");
  assert.ok(Math.abs(t - (Date.now() + 2 * 3600_000)) < 120_000, `expires_at ${out.expires_at}`);
  // Créé il y a 47 h 30 : la borne dure (48 h) l'emporte sur les 2 h.
  await authRun(`UPDATE upload_tickets SET created_at = ? WHERE token_hash = ?`, nowStr(-47.5 * 3600_000), hash);
  await call(alice, "send_upload_chunk", { upload_url: url, part: 1, parts: 3, data_base64: "IyBB" });
  const row = await authGet<{ expires_at: string }>(`SELECT expires_at FROM upload_tickets WHERE token_hash = ?`, hash);
  const t2 = Date.parse(row!.expires_at.replace(" ", "T") + "Z");
  assert.ok(Math.abs(t2 - (Date.now() + 30 * 60_000)) < 120_000, `borne dure : ${row!.expires_at}`);
  await authRun(`DELETE FROM upload_chunks WHERE token_hash = ?`, hash); // les tests suivants comptent les morceaux en base
});

test("quota par compte : au plus 60 Mo de morceaux en attente, tous tickets confondus ; un ticket abandonné (expiré) libère la place", async () => {
  const { putChunk } = await import("../lib/method/upload");
  const DAVE = "usr_dave_upload";
  const { authRun, authGet } = await import("../db/auth-store");
  await authRun(`INSERT INTO users (id, email, name) VALUES (?,?,?)`, DAVE, "dave@example.com", "Dave");
  const dave = await mcp(DAVE);
  await call(dave, "create_course", { name: "Algèbre", code: "ALG-1" });
  const urls: string[] = [];
  for (let i = 0; i < 3; i++) urls.push((await call(dave, "request_upload", { course: "ALG-1", filename: `gros-${i}.pdf` })).structuredContent!.upload_url as string);
  // 32 000 car. = 24 000 octets ; 60 Mo = 62 914 560 o ≈ 2 621 morceaux, répartis sur trois tickets de < 30 Mo chacun.
  const chunk = "A".repeat(32_000);
  let refused = null as { status?: number; message?: string } | null;
  let sent = 0;
  for (let i = 0; i < 1000 && !refused; i++) {
    for (const u of urls) {
      if (refused) break;
      await putChunk(DAVE, u, i, 1200, chunk).then(() => { sent++; }, (e) => { refused = e; });
    }
  }
  assert.ok(refused, "refus attendu");
  assert.equal(refused!.status, 429);
  assert.match(refused!.message ?? "", /60 MB/);
  assert.equal(sent, Math.floor((60 * 1024 * 1024) / 24_000));
  const pending = await authGet<{ n: number }>(`SELECT count(*) n FROM upload_chunks c JOIN upload_tickets t ON t.token_hash = c.token_hash WHERE t.user_id = ?`, DAVE);
  assert.equal(Number(pending?.n), sent, "le morceau refusé n'est pas gardé");
  const { digest } = await import("../lib/oauth/secrets");
  await authRun(`UPDATE upload_tickets SET expires_at = ? WHERE token_hash = ?`, "2000-01-01 00:00:00", digest(urls[0].split("/").pop()!));
  await putChunk(DAVE, urls[1], 1100, 1200, chunk);
  const course = (await authGet<{ course: string }>(`SELECT course FROM upload_tickets WHERE user_id = ? LIMIT 1`, DAVE))!.course;
  const { deleteCourseWithData } = await import("../lib/course-deletion");
  await deleteCourseWithData(DAVE, course);
  await dave.close();
});

test("assemblage en cours (ticket réservé) : la purge des autres appels ne touche pas ses morceaux ; un appel concurrent apprend qu'il est en cours de rangement", async () => {
  const { authRun, authGet } = await import("../db/auth-store");
  const { digest } = await import("../lib/oauth/secrets");
  const { nowStr } = await import("../db/q");
  const r = await call(alice, "request_upload", { course: "PROB-1", filename: "en-cours.md", category: "notes" });
  const url = (r.structuredContent as { upload_url: string }).upload_url;
  const hash = digest(url.split("/").pop()!);
  await call(alice, "send_upload_chunk", { upload_url: url, part: 0, parts: 2, data_base64: "IyBB" });
  // L'appel qui a reçu le dernier morceau vient de réserver le ticket et lit les morceaux par lots.
  await authRun(`UPDATE upload_tickets SET used_at = ? WHERE token_hash = ?`, nowStr(), hash);
  const late = await call(alice, "send_upload_chunk", { upload_url: url, part: 1, parts: 2, data_base64: "IyBB" });
  assert.equal(errorCode(late), "conflict", JSON.stringify(late.content));
  assert.match(late.content?.[0]?.text ?? "", /being stored/);
  await call(alice, "request_upload", { course: "PROB-1", filename: "autre.md" }); // purge au fil des envois
  const kept = await authGet<{ n: number }>(`SELECT count(*) n FROM upload_chunks WHERE token_hash = ?`, hash);
  assert.equal(Number(kept?.n), 1, "morceaux d'un assemblage en cours gardés");
  // Réservé depuis 20 min sans rien ranger (process tombé) : abandonné, purgé.
  await authRun(`UPDATE upload_tickets SET used_at = ? WHERE token_hash = ?`, nowStr(-20 * 60_000), hash);
  await call(alice, "request_upload", { course: "PROB-1", filename: "autre-2.md" });
  const gone = await authGet<{ n: number }>(`SELECT count(*) n FROM upload_chunks WHERE token_hash = ?`, hash);
  assert.equal(Number(gone?.n), 0);
});

test("un morceau annoncé avec un autre nombre de parts est refusé sans effacer ceux déjà reçus", async () => {
  const r = await call(alice, "request_upload", { course: "PROB-1", filename: "parts.md", category: "notes" });
  const url = (r.structuredContent as { upload_url: string }).upload_url;
  await call(alice, "send_upload_chunk", { upload_url: url, part: 0, parts: 3, data_base64: "IyBB" });
  await call(alice, "send_upload_chunk", { upload_url: url, part: 1, parts: 3, data_base64: "IyBB" });
  const wrong = await call(alice, "send_upload_chunk", { upload_url: url, part: 2, parts: 4, data_base64: "IyBB" });
  assert.equal(errorCode(wrong), "conflict");
  assert.match(wrong.content?.[0]?.text ?? "", /started in 3 parts/);
  const st = (await call(alice, "send_upload_chunk", { upload_url: url })).structuredContent as ChunkOut;
  assert.equal(st.received, 2);
  assert.equal(st.missing, "2");
  const { authRun } = await import("../db/auth-store");
  const { digest } = await import("../lib/oauth/secrets");
  await authRun(`DELETE FROM upload_chunks WHERE token_hash = ?`, digest(url.split("/").pop()!)); // les tests suivants comptent les morceaux en base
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
