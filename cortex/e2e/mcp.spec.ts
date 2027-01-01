import { test, expect, type Page } from "@playwright/test";
import crypto from "node:crypto";
import { Client, StreamableHTTPClientTransport, type CallToolResult } from "@modelcontextprotocol/client";
import { baseURL } from "./base-url";
import { loginPersona } from "./helpers";

const origin = new URL(baseURL).origin;
const callback = `${origin}/e2e-oauth-callback`;

async function oauthClient(page: Page, persona: string) {
  await page.context().clearCookies(); await loginPersona(page, persona);
  const created = await page.evaluate(async (name) => {
    const response = await fetch("/api/courses", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name }) });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error ?? `Création du cours: HTTP ${response.status}`);
    if (body.course?.id) return body.course as { id: string };
    const listed = await fetch("/api/courses").then((r) => r.json());
    return listed.courses.find((course: { name: string }) => course.name === name) as { id: string };
  }, `MCP ${persona} ${Date.now()}`);
  const registration = await page.evaluate(async ({ persona, callback }) => {
    const response = await fetch("/oauth/register", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_name: `E2E ${persona}`, redirect_uris: [callback], token_endpoint_auth_method: "none" }) });
    return { status: response.status, body: await response.json() };
  }, { persona, callback });
  expect(registration.status).toBe(201); const clientId = String(registration.body.client_id);
  const verifier = crypto.randomBytes(32).toString("base64url");
  const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
  const params = new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri: callback, code_challenge: challenge, code_challenge_method: "S256", resource: `${origin}/mcp`, scope: "cortex.read cortex.write cortex.generate", state: "e2e" });
  await page.goto(`/oauth/authorize?${params}`);
  await expect(page.getByRole("button", { name: "Autoriser" })).toBeVisible();
  const ticket = await page.locator('input[name="ticket"]').inputValue();
  const decision = await page.request.post("/oauth/authorize/decision", {
    form: { ticket, decision: "approve", generate: "on", write: "on" },
    headers: { origin }, maxRedirects: 0,
  });
  expect(decision.status()).toBe(303);
  const callbackUrl = decision.headers().location;
  expect(callbackUrl).toContain("code=");
  const code = new URL(callbackUrl).searchParams.get("code")!;
  expect(code, callbackUrl).toMatch(/^cx_code_/);
  const tokenResponse = await page.evaluate(async (fields) => {
    const response = await fetch("/oauth/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(fields) });
    return { status: response.status, body: await response.json() };
  }, { grant_type: "authorization_code", code, code_verifier: verifier, client_id: clientId, redirect_uri: callback, resource: `${origin}/mcp` });
  expect(tokenResponse.status, JSON.stringify(tokenResponse.body)).toBe(200); const accessToken = String(tokenResponse.body.access_token);
  const client = new Client({ name: `e2e-${persona}`, version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(`${origin}/mcp`), { authProvider: { token: async () => accessToken } });
  await client.connect(transport);
  return { client, transport, course: created.id };
}

const structured = (result: CallToolResult) => result.structuredContent as Record<string, unknown> | undefined;

test("MCP OAuth appelle chaque outil et lie les confirmations au bon compte", async ({ page }) => {
  const alice = await oauthClient(page, `mcp-alice-${Date.now()}`);
  const tools = await alice.client.listTools();
  expect(tools.tools.map((tool) => tool.name).sort()).toEqual([
    "add_course_source", "build_revision_page", "check_answer", "compare_with_previous", "create_course", "export_course", "generate_drill", "generate_figure", "generate_mock_exam", "get_account_status", "get_course_file", "get_exercise", "get_hint", "get_job_status", "get_results", "get_semester_overview", "get_student_profile", "get_study_plan", "get_weak_points", "import_exam_calendar", "list_courses", "mark_sheets_done", "prepare_course", "prepare_series", "record_attempt", "render_cheat_sheet", "report_question", "request_upload", "reveal_solution", "search_course_materials", "send_upload_chunk", "set_exam_format", "set_past_exam_order", "skip_exercise", "start_session", "sync_course", "update_course", "update_student_profile", "write_course_file",
  ]);
  const args: Record<string, Record<string, unknown>> = {
    add_course_source: { course: alice.course, text: "Les intégrales utilisent des primitives.", title: "Notes E2E", category: "notes" },
    check_answer: { course: alice.course, statement: "Calcule 1+1", answer: "2" },
    create_course: { name: `Cours outil ${Date.now()}` },
    generate_drill: { course: alice.course, concept: "intégrales" },
    generate_mock_exam: { course: alice.course, format: "written", exercise_count: 1 },
    get_account_status: {}, get_job_status: { course: alice.course }, get_results: { course: alice.course },
    get_study_plan: { course: alice.course }, get_weak_points: { course: alice.course }, list_courses: {},
    prepare_course: { course: alice.course },
    report_question: { course: alice.course, exam_id: 999999, question_number: 1, reason: "wrong_answer" },
    search_course_materials: { course: alice.course, query: "intégrales" },
    set_exam_format: { course: alice.course, kind: "exercises", question_count: 2, duration_min: 60, language: "fr" },
    request_upload: { course: alice.course, filename: "serie-1.pdf", category: "exercises" },
    start_session: { role: "lecture", course: alice.course }, get_student_profile: {},
    update_student_profile: { changes: [{ key: "student.first_name", value: "Alice", provenance: "declared" }] },
    update_course: { course: alice.course, exam_date: "2027-01-20" },
    sync_course: { course: alice.course, files: [{ path: "notes/avancement.md", content: "---\nmatiere: E2E\ntype: avancement\nsemaine: -\nmaj: 2026-12-01\n---\n\n## 2026-12-01 — lecture\n**Done**: e2e\n" }] },
    write_course_file: { course: alice.course, path: "notes/a-revoir.md", content: "---\nmatiere: E2E\ntype: a-revoir\nsemaine: -\nmaj: 2026-12-01\n---\n\n- piège\n" },
    get_course_file: { course: alice.course }, export_course: { course: alice.course },
    compare_with_previous: { course: alice.course, item: "1" },
    import_exam_calendar: { ics: "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nSUMMARY:Exam E2E\r\nDTSTART:20270120T080000Z\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n" },
    get_exercise: { course: alice.course, sheet: "1", exercise: 1 }, reveal_solution: { course: alice.course, sheet: "1", exercise: 1 },
    get_hint: { course: alice.course, sheet: "1", exercise: 1, level: 1 }, prepare_series: { course: alice.course, sheet: "1" },
    record_attempt: { course: alice.course, sheet: "1", exercise: 1, verdict: "wrong", mistake: "Signe oublié dans la dérivée.", rule: "Dériver le signe avec le reste du terme." },
    mark_sheets_done: { course: alice.course, sheets: ["1"] },
    set_past_exam_order: { course: alice.course, order: [] },
    skip_exercise: { course: alice.course, sheet: "1", exercise: 1 },
    generate_figure: { course: alice.course, notion: "E2E notion" }, get_semester_overview: {},
    build_revision_page: { course: alice.course, format: "error_log" }, render_cheat_sheet: { course: alice.course, markdown: "# Fiche E2E\n- $E[X] = np$" },
  };
  // Un vrai ticket pour send_upload_chunk : un morceau sur deux, rien n'est encore rangé.
  const ticket = await alice.client.callTool({ name: "request_upload", arguments: { course: alice.course, filename: "notes-e2e.md", category: "notes" } }) as CallToolResult;
  args.send_upload_chunk = { upload_url: structured(ticket)?.upload_url, part: 0, parts: 2, data_base64: Buffer.from("# Notes").toString("base64") };
  const results = new Map<string, CallToolResult>();
  const expectedBusinessErrors = new Set(["check_answer", "generate_drill", "generate_mock_exam", "prepare_course", "report_question"]);
  // La méthode est réservée à Pro (D9) : Alice est au plan gratuit ; lire sa fiche et ses notes reste permis.
  const methodPro = new Set(["build_revision_page", "compare_with_previous", "generate_figure", "get_exercise", "get_hint", "get_semester_overview", "import_exam_calendar", "mark_sheets_done", "prepare_series", "record_attempt", "render_cheat_sheet", "reveal_solution", "set_past_exam_order", "skip_exercise", "start_session", "sync_course", "update_student_profile", "write_course_file"]);
  for (const tool of tools.tools) {
    const result = await alice.client.callTool({ name: tool.name, arguments: args[tool.name] }) as CallToolResult;
    results.set(tool.name, result); expect(result.content.length).toBeGreaterThan(0);
    if (methodPro.has(tool.name)) {
      expect(result.isError, tool.name).toBe(true);
      // Refus utile (lib/method/first-contact) : ce qui est Pro, ce que fait le gratuit, et pour seul lien la page du compte.
      const refusal = JSON.stringify(result.content);
      expect(refusal).toMatch(/part of Cortex's Pro plan/);
      expect(refusal.match(/https?:\/\/[^\s"\\]+/g)?.every((u) => /\/compte$/.test(u))).toBe(true);
      expect(refusal).not.toMatch(/\bbuy\b|purchase|upgrade|checkout|compte#/i);
    } else if (result.isError && expectedBusinessErrors.has(tool.name)) {
      const body = JSON.stringify(result.content);
      // Le connecteur répond en anglais (le modèle traduit pour l'étudiant).
      expect(body).toMatch(tool.name === "report_question" ? /has no question/i : /Insufficient balance/);
      // Jamais de lien d'achat vers l'assistant (règles ChatGPT) : l'app web garde le sien.
      expect(body).not.toMatch(/Acheter|\bBuy\b|compte#credits/);
    } else expect(result.isError, `${tool.name}: ${JSON.stringify(result.content)}`).not.toBeTruthy();
  }
  expect(structured(results.get("generate_drill")!)).toBeUndefined();
  await alice.transport.close();
});
