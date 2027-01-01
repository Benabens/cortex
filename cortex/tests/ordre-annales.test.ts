/**
 * ORDRE DES ANNALES (décision de Ben du 01/01/2027) — par les outils MCP vus d'un vrai client (jeton OAuth, PGlite), sans modèle.
 * - l'assistant reçoit les annales et leurs faits, jamais l'ordre mécanique ni la proposition du modèle : il réfléchit de zéro ;
 * - set_past_exam_order change l'ordre en un appel (liste partielle, morceau de titre, identifiant), et `[]` l'efface ;
 * - une référence inconnue, ambiguë ou en double refuse tout, sans rien écrire ;
 * - l'app suit le choix, sinon la proposition (avec son pourquoi), sinon l'ordre mécanique.
 */
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-ordre-annales-"));
const ENV: Record<string, string> = {
  CORTEX_DATA_DIR: DATA_DIR, DB_DRIVER: "postgres", DATABASE_URL: "pglite://memory", MCP_ENABLED: "1", AUTH_URL: "https://cortex.test",
  LLM_BASE_URL: "http://127.0.0.1:9/v1", MAX_GLOBAL_ASSIST_JOBS: "0", MAX_GLOBAL_JOBS: "0",
};
Object.assign(process.env, ENV);

const ISSUER = "https://cortex.test";
const MCP_URL = `${ISSUER}/mcp`;
const REDIRECT = "https://claude.ai/api/mcp/auth_callback";
const ALICE = "usr_alice_ordre";
const REF = "ANA-203";
let alice: Client;
const ID: Record<string, number> = {};
/** Un énoncé assez long pour être comparé, propre à chaque épreuve. */
const text = (title: string) => "Exercice 1 : question d'examen.\nExercice 2 : " + Array.from({ length: 60 }, (_, i) => `${title.replaceAll("_", "")}mot${i}`).join(" ");

before(async () => {
  delete process.env.CORTEX_USER;
  const { ensureCoursesLoaded } = await import("../lib/courses");
  await ensureCoursesLoaded();
  const { authRun } = await import("../db/auth-store");
  await authRun(`INSERT INTO users (id, email, name) VALUES (?,?,?)`, ALICE, "alice-ordre@example.com", "Alice");
  alice = await mcp(ALICE);
  out(await call("create_course", { name: "Analyse III", code: REF }));
  out(await call("update_course", { course: REF, exam_date: "2027-01-28" }));
  const { inCourseOf } = await import("../lib/mcp/courses");
  const { q } = await import("../db/q");
  await inCourseOf(ALICE, REF, async () => {
    await q.ensureTable("sources");
    await q.ensureTable("items");
    const add = async (type: string, title: string, file: string, text: string, year: number | null = null) => {
      const id = Number(await q.insert(`INSERT INTO sources (type, title, path, year, recency_weight) VALUES (?,?,?,?,1)`, type, title, file, year));
      await q.insert(`INSERT INTO items (source_id, type, title, text) VALUES (?,?,?,?)`, id, "page", title, text);
      return id;
    };
    for (const [title, year] of [["Final_2024_a", 2024], ["Final_2024_b", 2024], ["Final_2025_Avino", 2025], ["Final_2026_Antolin", 2026]] as const) {
      ID[title] = await add("final", title, `annales/${title}.pdf`, text(title), year);
    }
    // Une seconde version du même texte : la même épreuve, comptée une fois.
    await add("final", "Final_2025_Avino_v2", "annales/Final_2025_Avino_v2.pdf", text("Final_2025_Avino"), 2025);
    await add("final", "Final_2026_Antolin_corrige", "annales/Final_2026_Antolin_corrige.pdf", "Solution 1 : voilà.", 2026);
  });
});

after(async () => {
  await alice?.close();
  const { closePostgres } = await import("../db/driver-postgres");
  await closePostgres();
  for (const k of Object.keys(ENV)) delete process.env[k];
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
const call = async (name: string, args: Record<string, unknown> = {}) => (await alice.callTool({ name, arguments: args })) as ToolResult;
const out = <T>(r: ToolResult) => { assert.equal(r.isError, undefined, r.content?.[0]?.text); return r.structuredContent as T; };


type Exam = { id: number; title: string };
type Sheets = { next_past_exam: Exam | null; past_exams: Array<Exam & { exercises_tried: number }>; past_exam_order: { ids: number[]; set_at: string } | null };
const sheets = async () => {
  const r = await call("get_semester_overview", { day: "2026-12-23" });
  const o = out<{ courses: Array<{ course: { code: string | null }; sheets: Sheets }> }>(r);
  return { s: o.courses.find((c) => c.course.code === REF)!.sheets, raw: JSON.stringify(r) };
};
type SetOut = { chosen: boolean; order: Exam[]; not_ordered: Exam[]; next: Exam | null };
const order = (list: Array<string | number>, reason?: string) => call("set_past_exam_order", { course: REF, order: list, ...(reason ? { reason } : {}) });
const inCourse = async <T>(fn: () => Promise<T>): Promise<T> => (await import("../lib/mcp/courses")).inCourseOf(ALICE, REF, fn) as Promise<T>;
const appPlan = async () => {
  const { attemptsSummary, pastExamPlan } = await import("../lib/method/exercises");
  return inCourse(async () => pastExamPlan((await attemptsSummary()).attempted));
};

test("sans choix : l'assistant a les faits, ni ordre mécanique ni proposition du modèle ; l'app, elle, les montre", async () => {
  assert.equal((await appPlan()).next?.id, ID.Final_2026_Antolin, "ordre mécanique de l'app");
  const { savePastExamOrder } = await import("../lib/method/past-exam-order");
  await inCourse(() => savePastExamOrder("cortex", [ID.Final_2025_Avino, ID.Final_2026_Antolin, ID.Final_2024_a, ID.Final_2024_b], { fr: "POURQUOI-FR", en: "POURQUOI-EN" }));
  const p = await appPlan();
  assert.deepEqual([p.next?.id, p.source, p.why?.fr], [ID.Final_2025_Avino, "cortex", "POURQUOI-FR"]);
  const { s, raw } = await sheets();
  assert.equal(s.next_past_exam, null);
  assert.equal(s.past_exam_order, null);
  assert.deepEqual(s.past_exams.map((e) => e.title.replace(/[_ ]/g, " ")), ["Final 2024 a", "Final 2024 b", "Final 2025 Avino", "Final 2026 Antolin"]);
  assert.doesNotMatch(raw, /POURQUOI|"cortex"/, "aucune trace de la proposition");
});

test("un appel change l'ordre : morceau de titre, liste partielle ; l'app et le plan suivent", async () => {
  const r = out<SetOut>(await order(["2024 b"], "Garder les récentes pour la fin."));
  assert.deepEqual([r.chosen, r.order.map((e) => e.id), r.next?.id, r.not_ordered.length], [true, [ID.Final_2024_b], ID.Final_2024_b, 3]);
  const { s } = await sheets();
  assert.equal(s.next_past_exam?.id, ID.Final_2024_b);
  assert.deepEqual(s.past_exam_order?.ids, [ID.Final_2024_b]);
  const p = await appPlan();
  assert.deepEqual([p.source, p.why?.fr], ["chosen", "Garder les récentes pour la fin."]);
  const again = out<SetOut>(await order([ID.Final_2024_a, "#" + ID.Final_2024_b, "Antolin"]));
  assert.deepEqual(again.order.map((e) => e.id), [ID.Final_2024_a, ID.Final_2024_b, ID.Final_2026_Antolin], "remplace, n'ajoute pas");
});

test("référence inconnue, ambiguë ou en double : tout est refusé, l'ordre d'avant reste", async () => {
  const before = (await sheets()).s.past_exam_order?.ids;
  for (const bad of [["1998"], ["2024"], ["2024 b", "2024_b"], ["2024 b", "corrige"]]) {
    const r = await order(bad);
    assert.equal(r.isError, true, JSON.stringify(bad));
    assert.match(r.content?.[0]?.text ?? "", /Nothing was recorded/);
  }
  assert.deepEqual((await sheets()).s.past_exam_order?.ids, before);
});

test("une annale tentée passe son tour ; `[]` efface le choix", async () => {
  const { recordAttempt } = await import("../lib/method/exercises");
  await inCourse(() => recordAttempt(ID.Final_2024_a, 1, { kind: "self", verdict: "partial" }));
  const { s } = await sheets();
  assert.equal(s.next_past_exam?.id, ID.Final_2024_b);
  assert.equal(s.past_exams[0].exercises_tried, 1);
  assert.equal(out<SetOut>(await order([])).chosen, false);
  assert.equal((await sheets()).s.next_past_exam, null);
  assert.equal((await appPlan()).source, "cortex", "l'app revient à la proposition");
});

test("la proposition du modèle n'est retenue que complète, sans doublon, avec un pourquoi dans les deux langues", async () => {
  const { checkSuggestion } = await import("../lib/method/past-exam-order");
  const ok = { order: [2, 1], why_fr: "a", why_en: "b" };
  assert.equal(checkSuggestion(ok, [1, 2]), null);
  for (const bad of [null, {}, { ...ok, order: [1] }, { ...ok, order: [1, 1] }, { ...ok, order: [1, 3] }, { ...ok, why_en: " " }]) assert.ok(checkSuggestion(bad, [1, 2]));
});
