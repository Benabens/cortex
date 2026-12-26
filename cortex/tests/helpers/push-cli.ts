/**
 * La commande `cortex push` (cli/cortex.js) lancée comme un VRAI processus contre un vrai serveur HTTP qui sert les
 * vraies routes /api/push/. Rien de cet ordinateur n'est touché : $HOME est un dossier temporaire, et le trousseau est
 * soit coupé (fichier 600), soit un faux binaire qui note ses arguments. Le vrai `security` n'est jamais appelé.
 */
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";

export const CLI = path.join(process.cwd(), "cli", "cortex.js");

export type Seen = { method: string; path: string; auth: string | undefined; userAgent: string | undefined; bytes: number; body: Buffer };
/** Rend true s'il a répondu (ou coupé) lui-même : la vraie route n'est alors pas appelée. */
export type Fault = (req: Seen, res: http.ServerResponse, n: number) => boolean | void;

type Handler = (req: Request, ctx: { params: Promise<never> }) => Promise<Response>;
const ROUTES: Array<[string, RegExp, string[], () => Promise<Handler>]> = [
  ["GET", /^\/api\/push\/courses$/, [], async () => (await import("../../app/api/push/courses/route")).GET as Handler],
  ["POST", /^\/api\/push\/courses\/([^/]+)\/plan$/, ["course"], async () => (await import("../../app/api/push/courses/[course]/plan/route")).POST as Handler],
  ["POST", /^\/api\/push\/courses\/([^/]+)\/uploads$/, ["course"], async () => (await import("../../app/api/push/courses/[course]/uploads/route")).POST as Handler],
  ["POST", /^\/api\/push\/courses\/([^/]+)\/finish$/, ["course"], async () => (await import("../../app/api/push/courses/[course]/finish/route")).POST as Handler],
  ["GET", /^\/api\/push\/courses\/([^/]+)\/indexing$/, ["course"], async () => (await import("../../app/api/push/courses/[course]/indexing/route")).GET as Handler],
  ["GET", /^\/api\/push\/uploads\/([^/]+)$/, ["id"], async () => (await import("../../app/api/push/uploads/[id]/route")).GET as Handler],
  ["PUT", /^\/api\/push\/uploads\/([^/]+)\/parts\/([^/]+)$/, ["id", "part"], async () => (await import("../../app/api/push/uploads/[id]/parts/[part]/route")).PUT as Handler],
];

export type PushServer = { origin: string; seen: Seen[]; fault: Fault | null; reset(): void; close(): Promise<void> };

export async function startPushServer(): Promise<PushServer> {
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    try { for await (const c of req) chunks.push(c as Buffer); } catch { return; }
    const body = Buffer.concat(chunks);
    const url = new URL(req.url ?? "/", self.origin);
    const one: Seen = { method: req.method ?? "", path: decodeURIComponent(url.pathname), auth: req.headers.authorization, userAgent: req.headers["user-agent"], bytes: body.length, body };
    self.seen.push(one);
    if (self.fault?.(one, res, self.seen.length)) return;
    for (const [method, re, names, load] of ROUTES) {
      const m = re.exec(url.pathname);
      if (!m || method !== req.method) continue;
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers.set(k, v);
      const out = await (await load())(
        new Request(url, { method, headers, ...(body.length ? { body: new Uint8Array(body) } : {}) }),
        { params: Promise.resolve(Object.fromEntries(names.map((k, i) => [k, decodeURIComponent(m[i + 1])])) as never) },
      ).catch(() => new Response("panne", { status: 500 }));
      res.writeHead(out.status, Object.fromEntries(out.headers));
      res.end(Buffer.from(await out.arrayBuffer()));
      return;
    }
    res.writeHead(404).end();
  });
  const self: PushServer = {
    origin: "", seen: [], fault: null,
    reset() { self.seen.length = 0; self.fault = null; },
    close: () => new Promise((done) => { server.closeAllConnections(); server.close(() => done()); }),
  };
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  self.origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return self;
}

export type Ran = { code: number | null; out: string; err: string; all: string };
export type RunOptions = { env?: Record<string, string>; input?: string; cwd?: string; onSpawn?: (child: ChildProcess) => void };

/** Environnement minimal, jamais hérité : ni le vrai $HOME, ni le vrai trousseau. */
export function cliEnv(home: string, extra: Record<string, string> = {}): Record<string, string> {
  return { PATH: "/usr/bin:/bin", HOME: home, LANG: "fr_FR.UTF-8", CORTEX_TOKEN_STORE: "file", CORTEX_RETRY_MS: "5", ...extra };
}

export function runCli(args: string[], home: string, o: RunOptions = {}): Promise<Ran> {
  return new Promise((done, fail) => {
    const child = spawn(process.execPath, [CLI, ...args], { env: cliEnv(home, o.env) as NodeJS.ProcessEnv, cwd: o.cwd ?? home, stdio: ["pipe", "pipe", "pipe"] });
    o.onSpawn?.(child);
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { err += d; });
    child.on("error", fail);
    child.on("close", (code) => done({ code, out, err, all: `${out}\n${err}` }));
    child.stdin.on("error", () => {});
    child.stdin.end(o.input ?? "");
  });
}

/** Faux `security` : garde les mots de passe dans un fichier, et note chaque ligne d'arguments dans `argv.log`. */
export function fakeSecurity(dir: string): { bin: string; argv: () => string } {
  fs.mkdirSync(dir, { recursive: true });
  const bin = path.join(dir, "security");
  fs.writeFileSync(bin, `#!/bin/sh
D="${dir}"
echo "$*" >> "$D/argv.log"
case "$1" in
  -i) IFS= read -r line; echo "$line" | sed -n 's/.*-w "\\([^"]*\\)".*/\\1/p' > "$D/store"; exit 0 ;;
  find-generic-password) [ -s "$D/store" ] && cat "$D/store" && exit 0; exit 44 ;;
  delete-generic-password) [ -s "$D/store" ] && rm "$D/store" && exit 0; exit 44 ;;
esac
exit 1
`, { mode: 0o755 });
  return { bin, argv: () => (fs.existsSync(path.join(dir, "argv.log")) ? fs.readFileSync(path.join(dir, "argv.log"), "utf8") : "") };
}
