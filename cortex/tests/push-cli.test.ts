/**
 * `cortex push`, LA COMMANDE (cli/cortex.js) : un vrai processus, contre les vraies routes /api/push/ servies en HTTP,
 * avec un dossier de cours fictif de la forme d'un vrai (cours/, series/ où traînent des annales, ressources/,
 * « A imprimer/ », notes/). Base : un vrai Postgres quand CORTEX_TEST_PG_URL est posée, PGlite en mémoire sinon.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { corruptPdf, textPdf } from "./helpers/pdf";
import { tokenOf } from "./helpers/push";
import { CLI, cliEnv, fakeSecurity, runCli, startPushServer, type PushServer, type RunOptions } from "./helpers/push-cli";

const PG_BASE = process.env.CORTEX_TEST_PG_URL ?? "";
const pgBaseDb = (() => { try { return new URL(PG_BASE).pathname.replace(/^\//, ""); } catch { return ""; } })();
const REAL_PG = !!PG_BASE && /test/i.test(pgBaseDb);
const DB = `cortextest_pushcli_${process.pid}`;
const DB_URL = REAL_PG ? (() => { const u = new URL(PG_BASE); u.pathname = `/${DB}`; return u.toString(); })() : "pglite://memory";
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "cortex-push-cli-")));
const ENV: Record<string, string> = { PUSH_ENABLED: "1", CORTEX_DATA_DIR: path.join(TMP, "data"), DB_DRIVER: "postgres", DATABASE_URL: DB_URL };
Object.assign(process.env, ENV);

const ANA = "usr_ana_push_cli";
let server: PushServer;
let token = "";
let course = "";
let ingests = 0;
const homes: string[] = [];

async function admin(sql: string): Promise<void> {
  const postgres = (await import("postgres")).default;
  const c = postgres(PG_BASE, { max: 1, onnotice: () => {} });
  try { await c.unsafe(sql); } finally { await c.end(); }
}
async function addCourse(name: string, code?: string): Promise<string> {
  const { buildCourseRow } = await import("../lib/course-create");
  const { insertCourse } = await import("../db/courses-store");
  const { reloadCourses } = await import("../lib/courses");
  const row = buildCourseRow({ name, code, language: "en" }, ANA);
  await insertCourse(row);
  await reloadCourses();
  return row.id;
}
async function inCourse<T>(id: string, fn: () => Promise<T>): Promise<T> {
  const { runWithUser } = await import("../db/context");
  const { runWithCourse } = await import("../db/client");
  return runWithUser(ANA, () => runWithCourse(id, fn));
}
/** Fichiers rangés dans un cours : chemin du cours → octets. */
async function stored(id: string): Promise<Map<string, Buffer>> {
  return inCourse(id, async () => {
    const { coursePaths } = await import("../lib/courses");
    const { coursePathOf } = await import("../lib/originals/intake");
    const { refsDir, contentRoot } = coursePaths(id);
    const out = new Map<string, Buffer>();
    for (const dir of [refsDir, contentRoot]) {
      if (!fs.existsSync(dir)) continue;
      for (const f of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
        if (f.isFile()) { const abs = path.join(f.parentPath, f.name); out.set(coursePathOf(id, abs)!, fs.readFileSync(abs)); }
      }
    }
    return out;
  });
}
const endIngest = (id: string) => inCourse(id, async () => {
  const { q } = await import("../db/q");
  await q.run(`UPDATE jobs SET status = 'done' WHERE status IN ('queued','running')`);
});

const newHome = () => { const h = fs.mkdtempSync(path.join(TMP, "home-")); homes.push(h); return h; };
const cli = (args: string[], home: string, o: RunOptions = {}) => runCli(args, home, { ...o, env: { CORTEX_URL: server.origin, ...o.env } });
/** Avec le jeton en variable d'environnement, comme un agent ou une CI. */
const authed = (args: string[], home: string, o: RunOptions = {}) => cli(args, home, { ...o, env: { CORTEX_PUSH_TOKEN: token, ...o.env } });
type Json = {
  exit_code: number; error?: string; message?: string; course?: { id: string }; courses?: Array<{ id: string; command: string }>;
  files: Array<{ path: string; status: string; category?: string; stored_as?: string; reason?: string; error?: string }>;
  sent: number; unchanged: number; ignored: number; refused: number; sent_bytes: number; indexing: string | null; prepared: boolean | null;
};
const json = (out: string) => JSON.parse(out) as Json;
const put = (root: string, files: Record<string, Buffer | string>) => {
  for (const [rel, data] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), data);
  }
  return root;
};
const puts = () => server.seen.filter((r) => r.method === "PUT");
const statusOf = (j: Json) => Object.fromEntries(j.files.map((f) => [f.path, f.status]));

before(async () => {
  delete process.env.CORTEX_USER;
  if (REAL_PG) await admin(`CREATE DATABASE "${DB}"`);
  const { ensureCoursesLoaded } = await import("../lib/courses");
  await ensureCoursesLoaded();
  const { setStatfsForTests } = await import("../lib/storage-quota");
  setStatfsForTests(() => ({ free: 100 * 1024 ** 3, total: 200 * 1024 ** 3 }));
  const { setIngestStarterForTests } = await import("../lib/method/upload");
  setIngestStarterForTests(async () => {
    const { activeJob, createJob } = await import("../lib/jobs");
    if (await activeJob("ingest")) return "running";
    ingests++;
    await createJob("ingest");
    return "started";
  });
  const { authRun } = await import("../db/auth-store");
  await authRun(`INSERT INTO users (id, email, name) VALUES (?,?,?)`, ANA, "ana@example.com", "Ana");
  course = await addCourse("Organisation des machines", "INF-210");
  await addCourse("Linear Algebra", "MATH-111");
  token = (await tokenOf(ANA)).token;
  server = await startPushServer();
});
beforeEach(() => server.reset());
after(async () => {
  await server.close();
  const { setStatfsForTests } = await import("../lib/storage-quota");
  setStatfsForTests(null);
  const { setIngestStarterForTests } = await import("../lib/method/upload");
  setIngestStarterForTests(null);
  const { closePostgres } = await import("../db/driver-postgres");
  await closePostgres();
  if (REAL_PG) await admin(`DROP DATABASE IF EXISTS "${DB}" WITH (FORCE)`);
  for (const k of Object.keys(ENV)) delete process.env[k];
  fs.rmSync(TMP, { recursive: true, force: true });
});

// ───────────────────────────── connexion ─────────────────────────────

test("login : le jeton lu sur l'entrée standard est vérifié puis rangé dans un fichier 600 d'un dossier 700 ; logout l'efface", async () => {
  const home = newHome();
  const r = await cli(["login"], home, { input: `${token}\n` });
  assert.equal(r.code, 0, r.all);
  assert.match(r.out, /2 cours/);
  assert.ok(!r.all.includes(token), "jamais affiché");
  const dir = path.join(home, ".config", "cortex");
  assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
  const file = path.join(dir, "token.json");
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.ok(fs.readFileSync(file, "utf8").includes(token));
  const root = put(path.join(home, "INF-210"), { "notes/rien.md": "x" });
  assert.equal((await cli(["push", root, "--dry-run"], home)).code, 0, "la commande suivante s'en sert");

  assert.equal((await cli(["logout"], home)).code, 0);
  assert.ok(!fs.existsSync(file) || !fs.readFileSync(file, "utf8").includes(token));
  const gone = await cli(["push", root], home);
  assert.equal(gone.code, 3);
  assert.match(gone.err, /cortex login/);
});

test("login : au trousseau quand il existe, sans que le jeton soit jamais un argument de processus", async () => {
  const home = newHome();
  const kc = fakeSecurity(path.join(home, "kc"));
  const env = { CORTEX_TOKEN_STORE: "", CORTEX_SECURITY_BIN: kc.bin };
  const r = await cli(["login"], home, { input: token, env });
  assert.equal(r.code, 0, r.all);
  assert.match(r.out, /trousseau/);
  assert.ok(!fs.existsSync(path.join(home, ".config", "cortex", "token.json")), "un seul endroit");
  const root = put(path.join(home, "INF-210"), { "notes/rien.md": "x" });
  assert.equal((await cli(["push", root, "--dry-run"], home, { env })).code, 0);
  assert.ok(kc.argv().includes("find-generic-password"));
  assert.ok(!kc.argv().includes("cx_push_"), kc.argv());
  assert.equal((await cli(["logout"], home, { env })).code, 0);
  assert.equal((await cli(["push", root], home, { env })).code, 3);
});

test("login : trousseau qui refuse → fichier 600, dit à l'écran", async () => {
  const home = newHome();
  const bin = path.join(home, "security-ko");
  fs.writeFileSync(bin, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  const r = await cli(["login"], home, { input: token, env: { CORTEX_TOKEN_STORE: "", CORTEX_SECURITY_BIN: bin } });
  assert.equal(r.code, 0, r.all);
  assert.match(r.out, /token\.json/);
  assert.equal(fs.statSync(path.join(home, ".config", "cortex", "token.json")).mode & 0o777, 0o600);
});

test("jeton refusé, vide, ou qui n'en est pas un : code 3, rien n'est rangé, rien n'est montré", async () => {
  const home = newHome();
  const wrong = `cx_push_${"A".repeat(43)}`;
  for (const input of [wrong, "", 'x" -w y\ndelete-keychain', `${token} suite`]) {
    const r = await cli(["login"], home, { input });
    assert.equal(r.code, 3, input);
    assert.ok(!r.all.includes(wrong) && !r.all.includes(token));
  }
  assert.ok(!fs.existsSync(path.join(home, ".config", "cortex", "token.json")));
  const root = put(path.join(home, "INF-210"), { "cours/a.pdf": textPdf("a") });
  const r = await cli(["push", root, "--json"], home, { env: { CORTEX_PUSH_TOKEN: wrong } });
  assert.equal(r.code, 3);
  assert.equal(json(r.out).error, "push_token_invalid");
  assert.ok(!r.all.includes(wrong));
});

test("un jeton passé en argument est refusé sans être répété ; option inconnue, chemin absent : code 2", async () => {
  const home = newHome();
  const r = await cli(["login", token], home);
  assert.equal(r.code, 2);
  assert.ok(!r.all.includes(token));
  for (const args of [["push"], ["push", home, "--nimporte"], ["push", path.join(home, "absent")], ["push", home, "--course"], ["inconnue"]]) {
    assert.equal((await authed(args, home)).code, 2, args.join(" "));
  }
  assert.equal(server.seen.length, 0);
});

// ───────────────────────────── où part le jeton ─────────────────────────────

test("le jeton ne part qu'en HTTPS (sauf cet ordinateur), vers l'adresse pour laquelle il a été rangé", async () => {
  const home = newHome();
  const root = put(path.join(home, "INF-210"), { "cours/a.pdf": textPdf("a") });
  for (const url of ["http://cortex.example.com", "ftp://127.0.0.1", "https://x:y@cortex.example.com", "pas une adresse"]) {
    const r = await authed(["push", root], home, { env: { CORTEX_URL: url } });
    assert.equal(r.code, 2, url);
  }
  await cli(["login"], home, { input: token });
  const other = await startPushServer();
  try {
    const r = await cli(["push", root], home, { env: { CORTEX_URL: other.origin } });
    assert.equal(r.code, 3, "un jeton rangé pour une adresse ne sert pas à une autre");
    assert.equal(other.seen.length, 0);
  } finally { await other.close(); }
});

test("une redirection n'est jamais suivie : le jeton n'arrive pas ailleurs", async () => {
  const home = newHome();
  const root = put(path.join(home, "INF-210"), { "cours/a.pdf": textPdf("a") });
  const hits: string[] = [];
  const thief = http.createServer((req, res) => { hits.push(req.headers.authorization ?? "sans jeton"); res.end("{}"); });
  await new Promise<void>((ready) => thief.listen(0, "127.0.0.1", ready));
  try {
    const to = `http://127.0.0.1:${(thief.address() as AddressInfo).port}/`;
    for (const status of [301, 302, 307, 308]) {
      server.fault = (_req, res) => { res.writeHead(status, { location: to }).end(); return true; };
      const r = await authed(["push", root, "--json"], home);
      assert.equal(r.code, 1, String(status));
      assert.equal(json(r.out).error, "redirect_refused");
    }
    assert.deepEqual(hits, []);
  } finally { thief.closeAllConnections(); await new Promise((d) => thief.close(d)); }
});

// ───────────────────────────── un dossier de cours ─────────────────────────────

/** Un PDF valide de la taille voulue : un vrai PDF, puis un commentaire qui le remplit. */
function bigPdf(title: string, bytes: number): Buffer {
  const base = textPdf(title);
  return Buffer.concat([base, Buffer.from("\n%"), crypto.randomBytes(Math.floor((bytes - base.length - 2) / 2)).toString("hex").slice(0, bytes - base.length - 2)].map((x) => Buffer.from(x)));
}

/** Le dossier d'un vrai cours, en fictif : annales au nom collé dans series/, carnet, livres et notes à côté. */
const courseFolder = (root: string, tag: string) => put(root, {
  "cours/1a. Jeu d'instructions.pdf": textPdf(`${tag} ch1`),
  "cours/2. Mémoire cache.pdf": textPdf(`${tag} ch2`),
  "series/OrgaMachinesMidterm2024.pdf": textPdf(`${tag} midterm 2024`),
  "series/_INF_210__Exercise_Book.pdf": textPdf(`${tag} carnet`),
  "series/README.md": "mes notes",
  "series/2025-2026/Memory_Hierarchy_Exercises.pdf": textPdf(`${tag} hierarchie`),
  "annales/README.md": "vide",
  "A imprimer/OrgaMachinesFinal2023.pdf": textPdf(`${tag} final 2023`),
  "A imprimer/reference card (INF-210).pdf": textPdf(`${tag} carte`),
  "ressources/Livre de reference.pdf": textPdf(`${tag} livre`),
  "notes/semaine 1.md": "notes",
  ".DS_Store": "x", ".git/objets.pdf": textPdf("git"), "node_modules/lib/doc.pdf": textPdf("lib"),
});

test("un dossier de cours : le cours est deviné, ce qui compte part avec sa catégorie, le reste est listé ; relancer n'envoie rien ; un fichier modifié part seul", async () => {
  const home = newHome();
  const root = courseFolder(path.join(home, "EPFL", "OrgaMachines"), "lot 1");
  const before = execFileSync("find", [root], { encoding: "utf8" });
  const dry = json((await authed(["push", root, "--dry-run", "--json"], home)).out);
  assert.equal(dry.exit_code, 0);
  assert.equal(puts().length + server.seen.filter((r) => /uploads|finish/.test(r.path)).length, 0, "un essai n'envoie rien");
  assert.deepEqual(Object.fromEntries(dry.files.filter((f) => f.status === "to_send").map((f) => [f.path, f.category])), {
    "cours/1a. Jeu d'instructions.pdf": "lecture",
    "cours/2. Mémoire cache.pdf": "lecture",
    "series/OrgaMachinesMidterm2024.pdf": "past_exam",
    "series/_INF_210__Exercise_Book.pdf": "exercises",
    "series/2025-2026/Memory_Hierarchy_Exercises.pdf": "exercises",
    "A imprimer/OrgaMachinesFinal2023.pdf": "past_exam",
  });
  assert.deepEqual(dry.files.filter((f) => f.status === "ignored").map((f) => f.path).sort(), [
    "A imprimer/reference card (INF-210).pdf", "annales/README.md", "notes/semaine 1.md", "ressources/Livre de reference.pdf", "series/README.md",
  ].sort());

  server.reset();
  const n = ingests;
  const first = await authed(["push", root], home);
  assert.equal(first.code, 0, first.all);
  assert.match(first.out, /INF-210/);
  assert.match(first.out, /À envoyer : 6/);
  assert.match(first.out, /Ignorés : 5/);
  assert.match(first.out, /Envoyés : 6/);
  assert.match(first.out, /Indexation lancée/);
  assert.ok(!first.all.includes(token));
  assert.equal(server.seen.filter((r) => r.path.endsWith("/finish")).length, 1, "une seule indexation demandée");
  assert.equal(ingests, n + 1);
  assert.ok(server.seen.every((r) => r.auth === `Bearer ${token}`));
  const kept = [...(await stored(course)).keys()];
  assert.ok(kept.some((p) => /^refs\/.*Midterm2024/.test(p)) && kept.some((p) => /^refs\/.*Final2023/.test(p)), kept.join(", "));
  await endIngest(course);

  server.reset();
  const second = json((await authed(["push", root, "--json"], home)).out);
  assert.equal(second.exit_code, 0);
  assert.deepEqual([second.sent, second.unchanged, second.sent_bytes, puts().length], [0, 6, 0, 0], "second passage : 0 octet");
  assert.equal(server.seen.filter((r) => r.path.endsWith("/uploads")).length, 0);

  put(root, { "cours/2. Mémoire cache.pdf": textPdf("lot 1 ch2, version 2") });
  const third = json((await authed(["push", root, "--json"], home)).out);
  assert.deepEqual([third.sent, third.unchanged], [1, 5]);
  assert.equal(third.files.find((f) => f.status === "sent")!.path, "cours/2. Mémoire cache.pdf");
  assert.equal(execFileSync("find", [root], { encoding: "utf8" }), before, "le dossier de cours n'est jamais modifié");
  await endIngest(course);
});

test("--all envoie aussi le reste ; un sous-dossier ou un fichier donné part toujours, sous le même chemin que depuis le dossier", async () => {
  const home = newHome();
  const root = courseFolder(path.join(home, "INF-210"), "lot 2");
  const sub = json((await authed(["push", path.join(root, "ressources"), "--dry-run", "--json"], home)).out);
  assert.deepEqual(statusOf(sub), { "ressources/Livre de reference.pdf": "to_send" });
  const one = json((await authed(["push", path.join(root, "A imprimer", "reference card (INF-210).pdf"), "--dry-run", "--json"], home)).out);
  assert.deepEqual(statusOf(one), { "A imprimer/reference card (INF-210).pdf": "to_send" });
  const note = json((await authed(["push", "semaine 1.md", "--dry-run", "--json"], home, { cwd: path.join(root, "notes") })).out);
  assert.deepEqual(statusOf(note), { "notes/semaine 1.md": "to_send" });
  const all = json((await authed(["push", root, "--all", "--dry-run", "--json"], home)).out);
  assert.equal(all.files.filter((f) => f.status === "to_send").length, 11);
  assert.ok(!all.files.some((f) => /\.git|node_modules|DS_Store/.test(f.path)));
  for (const p of [".DS_Store", "node_modules/lib/doc.pdf"]) assert.equal((await authed(["push", path.join(root, p)], home)).code, 2, p);
});

test("liens symboliques : un fichier du dossier est suivi, ce qui en sort ne part jamais", async () => {
  const home = newHome();
  const root = put(path.join(home, "INF-210"), { "cours/a.pdf": textPdf("lien a"), ".cache/b.pdf": textPdf("lien b") });
  const outside = put(path.join(home, "prive"), { "secret.pdf": textPdf("secret") });
  fs.symlinkSync(path.join(root, "cours", "a.pdf"), path.join(root, "cours", "alias.pdf"));
  fs.symlinkSync(path.join(outside, "secret.pdf"), path.join(root, "cours", "secret.pdf"));
  fs.symlinkSync(path.join(root, ".cache", "b.pdf"), path.join(root, "cours", "b.pdf"));
  fs.symlinkSync(outside, path.join(root, "cours", "dossier"));
  fs.symlinkSync("..", path.join(root, "cours", "boucle"));
  const r = json((await authed(["push", root, "--dry-run", "--json"], home)).out);
  assert.deepEqual(statusOf(r), { "cours/a.pdf": "to_send", "cours/alias.pdf": "unchanged" });
});

test("un livre trop gros hors des dossiers du cours est ignoré, pas refusé ; un fichier refusé dans le cours n'arrête pas les autres : code 6", async () => {
  const home = newHome();
  const root = put(path.join(home, "INF-210"), { "ressources/Gros livre.pdf": Buffer.alloc(31 * 1024 * 1024, 1), "cours/bon.pdf": textPdf("bon chapitre") });
  const ok = json((await authed(["push", root, "--dry-run", "--json"], home)).out);
  assert.equal(ok.exit_code, 0);
  assert.equal(statusOf(ok)["ressources/Gros livre.pdf"], "ignored");
  put(root, { "cours/abime.pdf": corruptPdf(), "cours/vide.pdf": "" });
  const r = await authed(["push", root], home);
  assert.equal(r.code, 6, r.all);
  assert.match(r.out, /abime\.pdf/);
  assert.match(r.out, /Envoyés : 1/);
  await endIngest(course);
});

// ───────────────────────────── coupures ─────────────────────────────

test("14 Mo coupés en route : un essai est rejoué, une panne longue s'arrête en code 5, relancer ne renvoie que les morceaux manquants", async () => {
  const home = newHome();
  const data = bigPdf("gros", 14 * 1024 * 1024);
  const root = put(path.join(home, "INF-210"), { "cours/gros.pdf": data });
  let cut = false;
  server.fault = (req, res) => { if (req.method === "PUT" && req.path.endsWith("/2")) { cut = true; res.socket!.destroy(); return true; } };
  const r = await authed(["push", root], home);
  assert.ok(cut);
  assert.equal(r.code, 5, r.all);
  assert.match(r.err, /[Rr]elance/);
  assert.equal(server.seen.filter((q) => q.path.endsWith("/finish")).length, 0);

  server.reset();
  let once = 0;
  server.fault = (req, res) => { if (req.method === "PUT" && once++ === 0) { res.writeHead(503).end(); return true; } };
  const again = json((await authed(["push", root, "--json"], home)).out);
  assert.equal(again.exit_code, 0);
  assert.deepEqual(puts().map((q) => q.path.split("/").at(-1)), ["2", "2", "3"], "les morceaux 0 et 1 étaient là");
  assert.ok(again.sent_bytes < 7 * 1024 * 1024);
  assert.ok([...(await stored(course)).values()].some((b) => b.equals(data)), "le fichier rangé est l'original");
  await endIngest(course);
});

test("processus tué en plein envoi (veille, terminal fermé) : relancer finit", async () => {
  const home = newHome();
  const root = put(path.join(home, "INF-210"), { "cours/tue.pdf": bigPdf("tue", 9 * 1024 * 1024) });
  server.fault = (req) => { if (req.method === "PUT" && req.path.endsWith("/1")) child?.kill("SIGKILL"); };
  let child: import("node:child_process").ChildProcess | undefined;
  const r = await authed(["push", root], home, { onSpawn: (c) => { child = c; } });
  assert.equal(r.code, null);
  server.reset();
  assert.equal((await authed(["push", root], home)).code, 0);
  assert.ok(puts().every((q) => !q.path.endsWith("/0")));
  await endIngest(course);
});

test("débit dépassé : attend et repart ; quota du compte ou jeton révoqué en route : s'arrête sans insister", async () => {
  const home = newHome();
  const root = put(path.join(home, "INF-210"), { "cours/debit.pdf": textPdf("debit") });
  let n = 0;
  server.fault = (_q, res) => { if (n++ % 2 === 0) { res.writeHead(429, { "retry-after": "1", "content-type": "application/json" }).end('{"error":"rate_limited","message":"…"}'); return true; } };
  assert.equal((await authed(["push", root], home)).code, 0);
  await endIngest(course);

  put(root, { "cours/revoque.pdf": textPdf("revoque") });
  server.reset();
  server.fault = (q, res) => { if (q.method === "PUT") { res.writeHead(401, { "content-type": "application/json" }).end('{"error":"push_token_invalid","message":"non"}'); return true; } };
  assert.equal((await authed(["push", root], home)).code, 3);
  assert.equal(puts().length, 1);

  server.reset();
  server.fault = (q, res) => { if (q.path.endsWith("/uploads")) { res.writeHead(429, { "content-type": "application/json" }).end('{"error":"push_too_many_uploads","message":"trop"}'); return true; } };
  const r = json((await authed(["push", root, "--json"], home)).out);
  assert.deepEqual([r.exit_code, statusOf(r)["cours/revoque.pdf"]], [5, "failed"]);
  assert.equal(server.seen.filter((q) => q.path.endsWith("/uploads")).length, 1);
});

test("fichier modifié pendant l'envoi : nouvelle empreinte, c'est la dernière version qui arrive", async () => {
  const home = newHome();
  const root = put(path.join(home, "INF-210"), { "cours/bouge.pdf": bigPdf("v1", 5 * 1024 * 1024) });
  const v2 = bigPdf("v2", 5 * 1024 * 1024);
  let done = false;
  server.fault = (q) => { if (q.method === "PUT" && !done) { done = true; fs.writeFileSync(path.join(root, "cours", "bouge.pdf"), v2); } };
  assert.equal((await authed(["push", root], home)).code, 0);
  assert.ok([...(await stored(course)).values()].some((b) => b.equals(v2)));
  await endIngest(course);
});

test("plus de 500 fichiers : plusieurs plans, une seule indexation", async () => {
  const home = newHome();
  const root = put(path.join(home, "INF-210"), Object.fromEntries(Array.from({ length: 501 }, (_, i) => [`ressources/doc ${i}.pdf`, `x${i}`])));
  put(root, { "cours/dernier.pdf": textPdf("dernier") });
  const r = json((await authed(["push", root, "--json"], home)).out);
  assert.equal(r.exit_code, 0);
  assert.deepEqual([r.sent, r.ignored], [1, 501]);
  assert.deepEqual(server.seen.filter((q) => q.path.endsWith("/plan")).map((q) => (JSON.parse(q.body.toString()) as { files: unknown[] }).files.length), [500, 2]);
  assert.equal(server.seen.filter((q) => q.path.endsWith("/finish")).length, 1);
  await endIngest(course);
});

// ───────────────────────────── quel cours ─────────────────────────────

test("cours incertain : rien ne part, la liste donne la ligne exacte à relancer ; le choix est ensuite retenu hors du dossier", async () => {
  const home = newHome();
  const root = put(path.join(home, "Mes polys d'automne"), { "cours/poly.pdf": textPdf("poly choisi") });
  const r = await authed(["push", root], home);
  assert.equal(r.code, 4);
  assert.equal(server.seen.filter((q) => q.method !== "GET").length, 0);
  const lines = json((await authed(["push", root, "--json"], home)).out).courses!;
  assert.equal(lines.length, 2);
  const chosen = lines.find((l) => l.id === course)!;
  assert.ok(r.err.includes(chosen.command), r.err);
  // La ligne proposée se colle telle quelle dans un shell, apostrophe et espaces compris.
  const args = execFileSync("/bin/sh", ["-c", `for a in ${chosen.command.replace(/^cortex /, "")}; do printf '%s\\n' "$a"; done`], { encoding: "utf8" }).trim().split("\n");
  assert.deepEqual(args, ["push", root, "--course", course]);
  assert.equal((await authed(args, home)).code, 0);
  await endIngest(course);

  assert.deepEqual(fs.readdirSync(root), ["cours"]);
  const again = json((await authed(["push", path.join(root, "cours", "poly.pdf"), "--json"], home)).out);
  assert.deepEqual([again.exit_code, again.course!.id, statusOf(again)["cours/poly.pdf"]], [0, course, "unchanged"]);
});

test("le nom du dossier ne choisit que s'il ne désigne qu'un cours ; --course prend l'identifiant, le code ou le nom", async () => {
  const home = newHome();
  const guess = async (name: string, ...more: string[]) => {
    const root = put(path.join(home, name), { "cours/x.pdf": textPdf("x") });
    const r = json((await authed(["push", root, "--dry-run", "--json", ...more], home)).out);
    return r.course?.id ?? r.error;
  };
  const algebra = (await import("../lib/courses")).activeCoursesOf(ANA).find((c) => c.id !== course)!.id;
  for (const n of ["INF-210", "inf210", "INF 210 - automne 2026", "Organisation des Machines", "Organisation des machines 2026", "OrgaMachines"]) assert.equal(await guess(n), course, n);
  for (const n of ["LinAlg", "MATH-111"]) assert.equal(await guess(n), algebra, n);
  for (const n of ["Linear Algebra II", "INF-2101", "Organisation", "INF-210 et MATH-111", "Documents"]) assert.equal(await guess(n), "course_ambiguous", n);
  assert.equal(await guess("INF-210/cours/Linear Algebra"), "course_ambiguous", "deux dossiers qui se contredisent");
  for (const w of [algebra, "math-111", "Linear algebra"]) assert.equal(await guess("Documents", "--course", w), algebra, w);
  for (const w of ["inconnu", "Rien du tout"]) assert.equal(await guess("Documents", "--course", w), "course_unknown", w);
});

test("PUSH_ENABLED coupé, ou une adresse qui n'est pas Cortex : code 1, expliqué", async () => {
  const home = newHome();
  const root = put(path.join(home, "INF-210"), { "cours/a.pdf": textPdf("a") });
  delete process.env.PUSH_ENABLED;
  try {
    const r = json((await authed(["push", root, "--json"], home)).out);
    assert.deepEqual([r.exit_code, r.error], [1, "push_disabled"]);
  } finally { process.env.PUSH_ENABLED = "1"; }
  server.fault = (_q, res) => { res.writeHead(200, { "content-type": "text/html" }).end("<html>"); return true; };
  assert.equal(json((await authed(["push", root, "--json"], home)).out).error, "bad_response");
});

test("le jeton n'est jamais dans les arguments ni la sortie, même si un fichier ou le serveur le répète", async () => {
  const home = newHome();
  const root = put(path.join(home, "INF-210"), { [`cours/${token.slice(0, 60)}.pdf`]: textPdf("nom piege"), "cours/\u001b[31mrouge.pdf": textPdf("nom rouge") });
  let ps = "";
  server.fault = (q, res) => {
    if (q.path.endsWith("/plan")) ps = execFileSync("/bin/ps", ["-axww", "-o", "command"], { encoding: "utf8" });
    if (q.path.endsWith("/uploads")) { res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ error: "push_path_invalid", message: `refus ${token}` })); return true; }
  };
  const r = await cli(["login"], home, { input: token });
  assert.equal(r.code, 0);
  for (const flag of [[], ["--json"]]) {
    const p = await cli(["push", root, ...flag], home);
    assert.equal(p.code, 6);
    assert.ok(!p.all.includes(token.slice(0, 20)), "sortie");
    assert.ok(!p.all.includes("\u001b"), "caractères de contrôle");
  }
  assert.match(ps, /cortex\.js push/);
  assert.ok(!ps.includes(token), "arguments de processus");
  assert.ok(!fs.readFileSync(CLI, "utf8").includes("/Users/"));
});

test("la liste des formats de la commande est celle de l'app", async () => {
  const { SOURCE_FILE_EXTENSIONS } = await import("../lib/course-source");
  const m = /const FORMATS = (\[[^\]]+\])/.exec(fs.readFileSync(CLI, "utf8"));
  assert.deepEqual(JSON.parse(m![1]), [...SOURCE_FILE_EXTENSIONS]);
});

test("aide : français ou anglais, et la ligne à coller quand la commande n'est pas dans le PATH", async () => {
  const home = newHome();
  const bin = path.join(home, ".local", "bin", "cortex");
  fs.mkdirSync(path.dirname(bin), { recursive: true });
  fs.copyFileSync(CLI, bin);
  fs.chmodSync(bin, 0o755);
  const sh = (env: Record<string, string>) => execFileSync(process.execPath, [bin], { env: cliEnv(home, env) as NodeJS.ProcessEnv, encoding: "utf8" });
  const fr = sh({ SHELL: "/bin/zsh" });
  assert.match(fr, /cortex push <dossier>/);
  assert.match(fr, /\.local\/bin:\$PATH"' >> ~\/\.zshrc/);
  assert.match(sh({ LANG: "en_US.UTF-8" }), /course folder|<folder>/);
  assert.doesNotMatch(sh({ PATH: `${path.dirname(bin)}:/usr/bin` }), /export PATH/);
});

// ───────────────────────────── défauts trouvés en revue ─────────────────────────────

test("racine du cours : un dossier « Cours » qui contient des cours n'en est pas un ; un nom répété plus bas ne la déplace pas", async () => {
  const home = newHome();
  const plan = async (p: string, ...more: string[]) => statusOf(json((await authed(["push", p, "--dry-run", "--json", ...more], home)).out));
  const files = { "cours/a.pdf": textPdf("a"), "ressources/livre.pdf": textPdf("livre") };
  // ~/Documents/Cours/Archi : c'est Archi, le cours ; ressources/ reste ignoré, et le choix est retenu.
  const archi = put(path.join(home, "Documents", "Cours", "Archi"), files);
  assert.deepEqual(await plan(archi, "--course", course), { "cours/a.pdf": "to_send", "ressources/livre.pdf": "ignored" });
  assert.equal((await authed(["push", archi, "--course", course], home)).code, 0);
  assert.equal((await authed(["push", archi], home)).code, 0, "retenu");
  await endIngest(course);

  const root = put(path.join(home, "INF-210"), { "series/INF-210 Serie 3/enonce.pdf": textPdf("serie 3"), "series/annales/f.pdf": textPdf("f") });
  assert.deepEqual(await plan(path.join(root, "series", "INF-210 Serie 3")), { "series/INF-210 Serie 3/enonce.pdf": "to_send" });
  assert.deepEqual(await plan(path.join(root, "series", "INF-210 Serie 3", "enonce.pdf")), { "series/INF-210 Serie 3/enonce.pdf": "to_send" });
  const sans = put(path.join(home, "Sans nom"), { "series/annales/f.pdf": textPdf("f") });
  assert.deepEqual(await plan(path.join(sans, "series", "annales"), "--course", course), { "series/annales/f.pdf": "to_send" });
  if (fs.existsSync(path.join(root, "SERIES"))) assert.deepEqual(Object.keys(await plan(path.join(root, "SERIES", "annales"))), ["series/annales/f.pdf"], "casse du disque, pas celle tapée");
});

test("un dossier parent retenu ne décide pas pour un sous-dossier qui porte le nom d'un autre cours", async () => {
  const home = newHome();
  const s1 = put(path.join(home, "S1"), { "cours/a.pdf": textPdf("s1 a") });
  assert.equal((await authed(["push", s1, "--course", course], home)).code, 0);
  await endIngest(course);
  const math = put(path.join(s1, "MATH-111"), { "cours/b.pdf": textPdf("math b"), "ressources/l.pdf": textPdf("math l") });
  assert.equal((await authed(["push", math], home)).code, 4, "les deux se contredisent : on demande");
  const r = json((await authed(["push", math, "--course", "MATH-111", "--json"], home)).out);
  assert.deepEqual(statusOf(r), { "cours/b.pdf": "sent", "ressources/l.pdf": "ignored" });
  await endIngest(r.course!.id);
  const again = json((await authed(["push", math, "--json"], home)).out);
  assert.deepEqual([again.exit_code, again.course!.id], [0, r.course!.id], "retenu, on ne redemande pas");
});

test("un dossier caché donné lui-même est refusé", async () => {
  const home = newHome();
  const root = put(path.join(home, ".prive"), { "cours/secret.pdf": textPdf("secret") });
  for (const p of [root, path.join(root, "cours"), path.join(root, "cours", "secret.pdf")]) assert.equal((await authed(["push", p, "--course", course], home)).code, 2, p);
  assert.equal(server.seen.filter((q) => q.method !== "GET").length, 0);
});

test("logout qui n'arrive pas à effacer le dit, code 1", async () => {
  const home = newHome();
  const kc = fakeSecurity(path.join(home, "kc"));
  const env = { CORTEX_TOKEN_STORE: "", CORTEX_SECURITY_BIN: kc.bin };
  await cli(["login"], home, { input: token, env });
  fs.writeFileSync(kc.bin, fs.readFileSync(kc.bin, "utf8").replace("delete-generic-password)", "delete-generic-password) exit 1;; jamais)"));
  const r = await cli(["logout"], home, { env });
  assert.equal(r.code, 1);
  assert.doesNotMatch(r.out, /effacé/);
});

test("hors des dossiers du cours, ni un nom trop long ni un fichier illisible ne donnent un code d'erreur ; dans le cours, si", async () => {
  const home = newHome();
  const root = put(path.join(home, "INF-210"), { [`ressources/${"L".repeat(170)}.pdf`]: "x", "ressources/ferme.pdf": "x", "cours/a.pdf": textPdf("lisible") });
  fs.chmodSync(path.join(root, "ressources", "ferme.pdf"), 0);
  const ok = json((await authed(["push", root, "--dry-run", "--json"], home)).out);
  assert.deepEqual([ok.exit_code, ok.ignored, ok.refused], [0, 2, 0]);
  put(root, { "cours/ferme.pdf": "x" });
  fs.chmodSync(path.join(root, "cours", "ferme.pdf"), 0);
  const ko = json((await authed(["push", root, "--dry-run", "--json"], home)).out);
  assert.deepEqual([ko.exit_code, ko.files.find((f) => f.path === "cours/ferme.pdf")!.error], [6, "file_unreadable"]);
});

test("un fichier sur lequel le serveur échoue toujours n'empêche pas les suivants d'arriver : code 5", async () => {
  const home = newHome();
  const root = put(path.join(home, "INF-210"), { "cours/1 bute.pdf": textPdf("bute"), "cours/2 passe.pdf": textPdf("passe") });
  server.fault = (q, res) => { if (q.path.endsWith("/uploads") && q.body.toString().includes("bute")) { res.writeHead(500).end(); return true; } };
  const r = json((await authed(["push", root, "--json"], home)).out);
  assert.deepEqual([r.exit_code, statusOf(r)], [5, { "cours/1 bute.pdf": "failed", "cours/2 passe.pdf": "sent" }]);
  assert.equal(r.indexing, "started");
  await endIngest(course);
});

test("un cours jamais préparé : la commande dit où lancer la préparation, sans prix ; elle se tait une fois le cours préparé", async () => {
  const home = newHome();
  const root = put(path.join(home, "INF-210"), { "cours/a.pdf": textPdf("jamais prepare") });
  const page = `${server.origin}/sources?course=${encodeURIComponent(course)}`;
  const line = (out: string) => out.split("\n").find((l) => l.includes(page)) ?? "";
  const sent = await authed(["push", root], home);
  assert.match(line(sent.out), /n'a pas encore été préparé.*« Préparer le cours »/, sent.all);
  await endIngest(course);
  const again = await authed(["push", root], home, { env: { LC_ALL: "en_US.UTF-8" } });
  assert.match(line(again.out), /has not been prepared yet.*"Prepare course"/, again.all);
  for (const l of [line(sent.out), line(again.out)]) assert.doesNotMatch(l, /crédit|credit|€|\$|gratuit|free/i);
  assert.equal(json((await authed(["push", root, "--json"], home)).out).prepared, false);
  const empty = put(path.join(newHome(), "MATH-111"), { "notes/plan.md": "rien a envoyer" });
  const none = await authed(["push", empty, "--course", "MATH-111"], home);
  assert.doesNotMatch(none.out, /préparé/, "rien envoyé, rien à préparer");
  const dry = await authed(["push", root, "--dry-run", "--json"], home);
  assert.equal(json(dry.out).prepared, null, "un essai ne demande rien au serveur");

  const { q } = await import("../db/q");
  await inCourse(course, async () => { await q.ensureTable("topics"); await q.run(`INSERT INTO topics (label, exam_weight, exam_count) VALUES (?,?,?)`, "Notion", 1, 0); });
  const ready = await authed(["push", root], home);
  assert.equal(ready.code, 0, ready.all);
  assert.equal(line(ready.out), "");
  assert.equal(json((await authed(["push", root, "--json"], home)).out).prepared, true);
  await inCourse(course, () => q.run(`DELETE FROM topics`));
});

test("un serveur d'avant, qui ne rend pas « prepared » : rien de plus n'est dit, --json le rend à null", async () => {
  const home = newHome();
  const root = put(path.join(home, "INF-210"), { "cours/a.pdf": textPdf("jamais prepare") });
  server.fault = (q, res) => { if (!/\/(finish|indexing)$/.test(q.path)) return false; res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ indexing: "up_to_date" })); return true; };
  const r = await authed(["push", root], home);
  assert.equal(r.code, 0, r.all);
  assert.match(r.out, /Indexation à jour/);
  assert.doesNotMatch(r.out, /préparé|sources\?course/);
  const j = json((await authed(["push", root, "--json"], home)).out);
  assert.deepEqual([j.exit_code, j.indexing, j.prepared], [0, "up_to_date", null]);
});

test("Ctrl+C : code 130, et --json rend quand même son objet", async () => {
  const home = newHome();
  const root = put(path.join(home, "INF-210"), { "cours/a.pdf": textPdf("interrompu") });
  let child: import("node:child_process").ChildProcess | undefined;
  server.fault = (q) => { if (q.path.endsWith("/plan")) { child!.kill("SIGINT"); return true; } };
  const r = await authed(["push", root, "--json"], home, { onSpawn: (c) => { child = c; } });
  assert.deepEqual([r.code, json(r.out).exit_code, json(r.out).error], [130, 130, "interrupted"]);
});

test("mêmes textes en français et en anglais ; même taille de plan que le serveur", async () => {
  const text = fs.readFileSync(CLI, "utf8");
  const keys = (from: string, to: string) => [...text.slice(text.indexOf(from), text.indexOf(to)).matchAll(/^ {2,4}(\w+):/gm)].map((m) => m[1]);
  assert.deepEqual(keys("const FR = {", "const EN = {"), keys("const EN = {", "const LANG ="));
  const { PLAN_MAX_FILES } = await import("../lib/push/plan");
  assert.match(text, new RegExp(`const PLAN_FILES = ${PLAN_MAX_FILES};`));
});
