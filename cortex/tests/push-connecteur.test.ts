/**
 * Ce que le connecteur MCP dit de `cortex push` : la commande d'abord, le lien ensuite, les morceaux en secours, et
 * jamais le jeton. PUSH_ENABLED coupé, il n'en parle nulle part. Le texte coupé de chaque outil est figé par
 * tests/mcp-descriptions.test.ts.
 */
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import * as z from "zod/v4";
import { nightTaskText, playbookFor, presetFor, ROLES } from "../lib/method/playbook";

const env = process.env as Record<string, string | undefined>;
const old = env.PUSH_ENABLED;
beforeEach(() => { delete env.PUSH_ENABLED; });
afterEach(() => { if (old === undefined) delete env.PUSH_ENABLED; else env.PUSH_ENABLED = old; });

const TOLD = ["request_upload", "send_upload_chunk", "add_course_source"];
async function everything(): Promise<Record<string, string>> {
  const { TOOLS } = await import("../lib/mcp/registry");
  const { serverInstructions } = await import("../lib/mcp/server");
  return {
    serveur: serverInstructions(),
    ...Object.fromEntries(TOOLS.map((t) => [t.name, t.description])),
    ...Object.fromEntries(TOOLS.map((t) => [`schémas ${t.name}`, JSON.stringify([z.toJSONSchema(t.input, { io: "input" }), z.toJSONSchema(t.output, { io: "output" })])])),
    ...Object.fromEntries(ROLES.map((r) => [`playbook ${r}`, playbookFor(r)])),
    nuit: nightTaskText(), epfl: presetFor("EPFL")!.text,
  };
}
const inOrder = (text: string, ...marks: string[]) => {
  const at = marks.map((m) => text.indexOf(m));
  assert.ok(at.every((i, k) => i >= 0 && (k === 0 || i > at[k - 1])), `${marks.join(" → ")} : ${at.join(", ")}`);
};

test("coupé : aucun texte ne parle de cortex push, ni ne laisse voir les repères des blocs", async () => {
  for (const [k, text] of Object.entries(await everything())) assert.doesNotMatch(text, /cortex push|cortex login|cortex_push|<!--/, k);
});

test("activé : la commande, puis le lien, puis les morceaux, dans les outils, la consigne du serveur et la méthode", async () => {
  env.PUSH_ENABLED = "1";
  const all = await everything();
  for (const k of ["serveur", ...TOLD, ...ROLES.map((r) => `playbook ${r}`), "nuit", "epfl"]) assert.match(all[k], /cortex push/, k);
  for (const [k, text] of Object.entries(all)) assert.doesNotMatch(text, /<!--/, k);
  inOrder(all.serveur, "cortex push", "request_upload", "send_upload_chunk");
  inOrder(all.request_upload.slice(all.request_upload.indexOf("In order:")), "cortex push", "upload_url", "send_upload_chunk");
  const common = all["playbook exercises"].slice(all["playbook exercises"].indexOf("## Sending a PDF"));
  inOrder(common, "cortex push", "request_upload", "send_upload_chunk");
});

test("activé : le jeton n'est ni demandé, ni lu, ni collé dans la conversation", async () => {
  env.PUSH_ENABLED = "1";
  const all = await everything();
  for (const k of ["serveur", "playbook exercises"]) assert.match(all[k], /[Nn]ever ask for (?:the|that) token[^.]*(?:read|open)/, k);
  for (const [k, text] of Object.entries(all)) assert.doesNotMatch(text, /cx_push_|CORTEX_PUSH_TOKEN|token\.json/, k);
});

test("activé : les descriptions restent sous 2 000 caractères, sans adresse ni nom de client dans la consigne", async () => {
  env.PUSH_ENABLED = "1";
  const { TOOLS } = await import("../lib/mcp/registry");
  for (const t of TOOLS) assert.ok(t.description.length <= 2000, `${t.name} : ${t.description.length}`);
  const { serverInstructions } = await import("../lib/mcp/server");
  assert.doesNotMatch(serverInstructions(), /https?:\/\/|\b(Claude|ChatGPT|OpenAI|Gemini)\b/);
  assert.ok(playbookFor("onboarding").length < 40_000);
});
