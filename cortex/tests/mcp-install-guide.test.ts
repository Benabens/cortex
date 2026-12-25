/**
 * PAGE « CONNECTER TON ASSISTANT » — les liens d'installation se décodent en la
 * bonne configuration, les commandes sont celles des documentations, la consigne
 * à coller contient tout ce qu'il faut (adresse, transport, OAuth, premier appel).
 */
import assert from "node:assert/strict";
import { test } from "node:test";

const URL_MCP = "https://app.cortexexam.com/mcp";

test("liens d'installation : Cursor (config base64) et VS Code (config JSON) pointent sur l'adresse MCP", async () => {
  const { cursorInstallLink, vscodeInstallLink } = await import("../lib/mcp/install-guide");
  const cursor = new URL(cursorInstallLink(URL_MCP));
  assert.equal(`${cursor.protocol}//${cursor.host}${cursor.pathname}`, "cursor://anysphere.cursor-deeplink/mcp/install");
  assert.equal(cursor.searchParams.get("name"), "cortex");
  assert.deepEqual(JSON.parse(Buffer.from(cursor.searchParams.get("config")!, "base64").toString("utf8")), { url: URL_MCP });
  const vscode = new URL(vscodeInstallLink(URL_MCP));
  assert.equal(`${vscode.origin}${vscode.pathname}`, "https://insiders.vscode.dev/redirect/mcp/install");
  assert.equal(vscode.searchParams.get("name"), "cortex");
  assert.deepEqual(JSON.parse(vscode.searchParams.get("config")!), { type: "http", url: URL_MCP });
});

test("marche à suivre : un bloc par client, commandes exactes, rien de propre au serveur d'un client", async () => {
  const { clientGuides } = await import("../lib/mcp/install-guide");
  const guides = clientGuides(URL_MCP);
  assert.deepEqual(guides.map((g) => g.id), ["claude", "chatgpt", "claude-code", "cursor", "vscode", "codex", "gemini-cli", "other"]);
  const codes = guides.flatMap((g) => g.steps.map((s) => s.code).filter(Boolean));
  for (const cmd of [
    `claude mcp add --transport http cortex ${URL_MCP}`,
    `codex mcp add cortex --url ${URL_MCP}`,
    "codex mcp login cortex",
    `gemini mcp add --transport http cortex ${URL_MCP}`,
    "/mcp auth cortex",
    `code --add-mcp '{"name":"cortex","type":"http","url":"${URL_MCP}"}'`,
  ]) assert.ok(codes.includes(cmd), cmd);
  for (const g of guides) {
    assert.ok(g.steps.length >= 2, g.id);
    for (const s of g.steps) if (s.link?.href.startsWith("http")) assert.match(s.link.href, /^https:\/\//, g.id);
  }
});

test("consigne pour l'assistant : adresse, transport, OAuth sans clé, premier appel list_courses, accord avant dépense", async () => {
  const { assistantPrompt } = await import("../lib/mcp/install-guide");
  const p = assistantPrompt(URL_MCP);
  assert.ok(p.includes(URL_MCP));
  assert.match(p, /Streamable HTTP/);
  assert.match(p, /OAuth/);
  assert.match(p, /aucune clé/);
  assert.match(p, /list_courses/);
  assert.match(p, /coût en crédits et attends mon accord/);
});

test("annuaires : les liens « ajout en un clic » pointent sur les fiches publiées le 27/11/2026, en premier choix dans les deux langues", async () => {
  const { MCP_CLAUDE_DIRECTORY_URL, MCP_CHATGPT_PLUGIN_URL } = await import("../lib/mcp/identity");
  assert.equal(MCP_CLAUDE_DIRECTORY_URL, "https://claude.ai/directory/connectors/cortex-exam");
  assert.equal(new URL(MCP_CLAUDE_DIRECTORY_URL).host, "claude.ai");
  assert.equal(MCP_CHATGPT_PLUGIN_URL, "https://chatgpt.com/plugins/plugin_asdk_app_6afc9440175c819188601425ad740f98");
  assert.equal(new URL(MCP_CHATGPT_PLUGIN_URL).host, "chatgpt.com");
  const en = (await import("../messages/en.json")).default.account.assistants;
  const fr = (await import("../messages/fr.json")).default.account.assistants;
  for (const m of [en, fr]) {
    for (const key of ["directoriesTitle", "directoriesHint", "addFromClaude", "openInChatGPT", "orManual"] as const) {
      assert.ok(m[key]?.length > 0, key);
    }
  }
  const pageSource = await import("node:fs").then((fs) => fs.readFileSync(require.resolve("../app/compte/assistants/page.tsx"), "utf8"));
  const directoriesIndex = pageSource.indexOf("directories-title");
  const addressIndex = pageSource.indexOf("address-title");
  assert.ok(directoriesIndex >= 0 && addressIndex >= 0 && directoriesIndex < addressIndex, "les liens d'annuaire doivent précéder l'adresse manuelle du connecteur");
});

test("ChatGPT : la page Plugins (vérifiée le 17/12/2026 dans l'aide OpenAI), « Create as a plugin » puis installation", async () => {
  const { CHATGPT_PLUGINS_URL, clientGuides } = await import("../lib/mcp/install-guide");
  assert.equal(CHATGPT_PLUGINS_URL, "https://chatgpt.com/plugins");
  for (const locale of ["fr", "en"] as const) {
    const gpt = clientGuides(URL_MCP, locale).find((g) => g.id === "chatgpt")!;
    assert.equal(gpt.steps[0].link?.href, CHATGPT_PLUGINS_URL);
    const all = gpt.steps.map((s) => s.text).join(" ");
    assert.match(all, /Add custom MCP server/);
    assert.match(all, /Create as a plugin/);
    assert.match(all, locale === "fr" ? /[Ii]nstalle/ : /[Ii]nstall/);
    assert.match(gpt.note ?? "", locale === "fr" ? /web/ : /web/);
  }
  const fr = (await import("../messages/fr.json")).default.intro;
  const en = (await import("../messages/en.json")).default.intro;
  assert.match(fr.chatgpt3, /Create as a plugin/);
  assert.match(fr.chatgpt3, /installe/);
  assert.match(en.chatgpt3, /Create as a plugin/);
  assert.match(en.chatgpt3, /install/);
});
