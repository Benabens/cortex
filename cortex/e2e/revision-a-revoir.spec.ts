import { expect, test, type Page } from "@playwright/test";
import crypto from "node:crypto";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { baseURL } from "./base-url";
import { expectNoHorizontalScroll, loginPersona } from "./helpers";

/**
 * LA PAGE DE RÉVISION MONTRE LA LISTE « À REVOIR » (synchro légère, 21/12/2026) — la liste arrive par un vrai client MCP
 * (sync_course, comme l'assistant de l'étudiant), la page /revision l'affiche à 1280 et à 390 px, sans défilement
 * horizontal, même quand la banque de questions du cours est vide ; sans fichier, la page n'en montre rien.
 * E2E_SHOTS_DIR=<dossier> : écrit aussi les captures (revue visuelle). Données fictives.
 */

const origin = new URL(baseURL).origin;
const callback = `${origin}/e2e-oauth-callback`;
const shot = async (page: Page, name: string) => {
  if (process.env.E2E_SHOTS_DIR) await page.screenshot({ path: `${process.env.E2E_SHOTS_DIR}/a-revoir-${name}.png`, fullPage: true });
};

async function createCourse(page: Page, name: string): Promise<string> {
  const id = await page.evaluate(async (n) => {
    const r = await fetch("/api/courses", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: n }) });
    return ((await r.json()) as { course: { id: string } }).course.id;
  }, name);
  expect(id).toBeTruthy();
  return id;
}

async function mcpClient(page: Page): Promise<Client> {
  const registration = await page.evaluate(async (cb) => {
    const r = await fetch("/oauth/register", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_name: "E2E a-revoir", redirect_uris: [cb], token_endpoint_auth_method: "none" }) });
    return { status: r.status, body: await r.json() };
  }, callback);
  expect(registration.status).toBe(201);
  const clientId = String(registration.body.client_id);
  const verifier = crypto.randomBytes(32).toString("base64url");
  const params = new URLSearchParams({
    response_type: "code", client_id: clientId, redirect_uri: callback, code_challenge: crypto.createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256", resource: `${origin}/mcp`, scope: "cortex.read cortex.write cortex.generate", state: "e2e",
  });
  await page.goto(`/oauth/authorize?${params}`);
  const ticket = await page.locator('input[name="ticket"]').inputValue();
  const decision = await page.request.post("/oauth/authorize/decision", { form: { ticket, decision: "approve", generate: "on", write: "on" }, headers: { origin }, maxRedirects: 0 });
  expect(decision.status()).toBe(303);
  const code = new URL(decision.headers().location).searchParams.get("code")!;
  const token = await page.evaluate(async (fields) => {
    const r = await fetch("/oauth/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(fields) });
    return { status: r.status, body: await r.json() };
  }, { grant_type: "authorization_code", code, code_verifier: verifier, client_id: clientId, redirect_uri: callback, resource: `${origin}/mcp` });
  expect(token.status).toBe(200);
  const client = new Client({ name: "e2e-a-revoir", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${origin}/mcp`), { authProvider: { token: async () => String(token.body.access_token) } }));
  return client;
}

/** ≈ 13 000 caractères, la taille de la vraie liste : titres, puces, accents, une ligne sans espace très longue. */
const LIST = (() => {
  let s = "---\nmatiere: E2E\ntype: a-revoir\nsemaine: -\nmaj: 2026-12-01\n---\n\n# À revoir avant l'exam\n";
  for (let i = 1; s.length < 13_000; i++) s += `\n## Chapitre ${i}\n- Les exceptions RISC-V : mcause, mepc, mtvec (révision ${i}) — à refaire à la main\n- Le TLB et la mémoire virtuelle, cas ${i} : défaut de page\n`;
  return `${s}\n- dernière-ligne-témoin-${"x".repeat(160)}\n`;
})();

test("page de révision : la liste « à revoir » copiée par la synchro s'affiche à 1280 et 390 px, repliable, sans banque de questions", async ({ page }) => {
  await loginPersona(page, "owner");
  const stamp = Date.now().toString(36);
  const course = await createCourse(page, `Architecture fictive E2E ${stamp}`);
  const bare = await createCourse(page, `Réseaux fictifs E2E ${stamp}`);
  const client = await mcpClient(page);
  const sent = await client.callTool({ name: "sync_course", arguments: { course, files: [{ path: "notes/A-REVOIR-AVANT-EXAM.md", content: LIST }] } });
  expect(sent.isError, JSON.stringify(sent.content)).toBeFalsy();
  expect((sent.structuredContent as { stored: string[] }).stored).toEqual(["notes/A-REVOIR-AVANT-EXAM.md"]);
  await client.close();

  for (const [label, size] of [["1280", { width: 1280, height: 900 }], ["390", { width: 390, height: 844 }]] as const) {
    await page.setViewportSize(size);
    await page.goto(`/revision?course=${encodeURIComponent(course)}`);
    const panel = page.getByTestId("to-review");
    await expect(panel).toBeVisible();
    await expect(panel.getByText("notes/A-REVOIR-AVANT-EXAM.md", { exact: false })).toBeVisible();
    // Longue (≈ 13 000 caractères) : repliée d'office, un clic la déroule.
    await expect(panel).not.toHaveAttribute("open", "");
    await shot(page, `${label}-replie`);
    await panel.locator("summary").click();
    await expect(panel.getByText("Chapitre 1", { exact: true })).toBeVisible();
    await expect(panel.getByText(/dernière-ligne-témoin/)).toBeAttached();
    await expectNoHorizontalScroll(page);
    await shot(page, `${label}-deplie`);
  }

  // Sans fichier « à revoir » : rien du tout (pas d'état vide bruyant).
  await page.goto(`/revision?course=${encodeURIComponent(bare)}`);
  await expect(page.getByRole("heading", { name: "Révision", level: 1 })).toBeVisible();
  await expect(page.getByTestId("to-review")).toHaveCount(0);
});
