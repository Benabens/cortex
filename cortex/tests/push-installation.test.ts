/** La commande `cortex` servie par l'app : adresse publique exacte, coupée avec PUSH_ENABLED, installée par la ligne montrée. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { NextRequest } from "next/server";
import { cliEnv } from "./helpers/push-cli";

const env = process.env as Record<string, string | undefined>;
const OLD = { AUTH_ENABLED: env.AUTH_ENABLED, AUTH_URL: env.AUTH_URL, PUSH_ENABLED: env.PUSH_ENABLED };
before(() => { env.AUTH_ENABLED = "1"; env.AUTH_URL = "https://cortex.example.test"; env.PUSH_ENABLED = "1"; });
after(() => { for (const [k, v] of Object.entries(OLD)) { if (v === undefined) delete env[k]; else env[k] = v; } });

const get = async (url = "http://peu-importe.test/cli/cortex") => (await import("../app/cli/cortex/route")).GET(new Request(url));

test("servie sans session, à cette adresse et aucune autre ; 404 quand l'envoi est coupé", async () => {
  const { publicPath } = await import("../proxy");
  assert.equal(publicPath("/cli/cortex"), true);
  for (const p of ["/cli", "/cli/", "/cli/cortex/", "/cli/cortex.js", "/cli/cortex-autre"]) assert.equal(publicPath(p), false, p);
  const { default: proxy } = await import("../proxy");
  assert.equal((await proxy(new NextRequest("http://cortex.test/cli/cortex"))).headers.get("location"), null);

  const ok = await get();
  assert.equal(ok.status, 200);
  assert.match(ok.headers.get("content-type")!, /^text\/javascript/);
  delete env.PUSH_ENABLED;
  try { assert.equal((await get()).status, 404); } finally { env.PUSH_ENABLED = "1"; }
});

test("la commande servie vise l'adresse publique de cette instance, jamais l'hôte de la requête", async () => {
  const text = await (await get("http://pirate.test/cli/cortex")).text();
  assert.match(text, /^#!\/usr\/bin\/env node\n/);
  assert.match(text, /const DEFAULT_ORIGIN = "https:\/\/cortex\.example\.test";/);
  assert.doesNotMatch(text, /pirate|app\.cortexexam\.com/);
  assert.doesNotMatch(text, /cx_push_[A-Za-z0-9_-]{20,}/, "aucun secret dedans");
});

test("la ligne d'installation, collée dans un shell, pose une commande qui marche sans sudo ni dossier préparé", async () => {
  const { installCommand } = await import("../lib/push/command");
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-install-"));
  const text = await (await get()).text();
  const server = http.createServer((req, res) => { if (req.url === "/cli/cortex") res.end(text); else res.writeHead(404).end(); });
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  try {
    const line = installCommand(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
    assert.doesNotMatch(line, /sudo/);
    const { spawn } = await import("node:child_process");
    const run = (cmd: string) => new Promise<{ code: number | null; out: string }>((done) => {
      const c = spawn("/bin/sh", ["-c", cmd], { env: cliEnv(home, { PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`, SHELL: "/bin/zsh" }) as NodeJS.ProcessEnv });
      let out = "";
      c.stdout.on("data", (d) => { out += d; });
      c.on("close", (code) => done({ code, out }));
    });
    const first = await run(line);
    assert.equal(first.code, 0);
    assert.match(first.out, /cortex push <dossier>/);
    assert.match(first.out, /export PATH=/);
    assert.equal((await run(line)).code, 0, "la relancer met à jour");
    assert.equal(execFileSync(process.execPath, [path.join(home, ".local", "bin", "cortex"), "--version"], { env: cliEnv(home) as NodeJS.ProcessEnv, encoding: "utf8" }).trim(), "1");
    const missing = await run(line.replaceAll("/cli/cortex", "/cli/absent").replaceAll(".local/bin/cortex", ".local/bin/autre"));
    assert.notEqual(missing.code, 0, "une page d'erreur n'est jamais installée");
  } finally {
    server.closeAllConnections();
    await new Promise((d) => server.close(d));
    fs.rmSync(home, { recursive: true, force: true });
  }
});
