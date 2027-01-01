/**
 * ARRÊT GRACIEUX, requêtes et aides payées (27/12/2026) : un SIGTERM sans job sortait aussitôt et
 * coupait les requêtes HTTP en cours. Une aide synchrone du tuteur est débitée AVANT l'appel au
 * modèle et remboursée dans un catch qui ne s'exécutait alors jamais : payée, rien reçu.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { channel } from "node:diagnostics_channel";
import { EventEmitter } from "node:events";
import http from "node:http";
import net, { type AddressInfo } from "node:net";
import path from "node:path";
import { after, beforeEach, test } from "node:test";

process.env.DB_DRIVER = "postgres";
process.env.DATABASE_URL = "pglite://memory";
process.env.BILLING_ENABLED = "1";
process.env.SIGNUP_FREE_CREDITS = "6";
process.env.AI_BUDGET_MARGIN = "unlimited";

import { runWithCourse } from "../db/client";
import { runWithUser } from "../db/context";
import { drainRequests, inFlightRequests, installGracefulShutdown, paidAid, refundPaidAids, resetDrainForTests, shutdownLimits, trackHttpRequests, trackTask, type ShutdownLimits } from "../lib/drain";

const LIMITS: ShutdownLimits = { httpMs: 5_000, aidMs: 5_000, minServeMs: 0, waitTasks: false, hardMs: Infinity };
const servers: http.Server[] = [];

beforeEach(() => resetDrainForTests());
after(async () => {
  resetDrainForTests();
  for (const s of servers) { s.closeAllConnections(); s.close(); }
  await (await import("../db/driver-postgres")).closePostgres();
  for (const k of ["DB_DRIVER", "DATABASE_URL", "BILLING_ENABLED", "SIGNUP_FREE_CREDITS", "AI_BUDGET_MARGIN"]) delete process.env[k];
});

async function server(handler: http.RequestListener): Promise<string> {
  trackHttpRequests();
  const s = http.createServer(handler);
  servers.push(s);
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  return `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
}
/** Envoie le signal ; rend le délai jusqu'à la sortie. */
function sigterm(limits: Partial<ShutdownLimits> = {}, log: (m: string) => void = () => {}): Promise<number> {
  const t0 = Date.now();
  return new Promise((resolve) => {
    installGracefulShutdown({ handOff: async () => {}, budgetMs: () => 0, limits: () => ({ ...LIMITS, ...limits }), refund: refundPaidAids, log, exit: () => resolve(Date.now() - t0) });
    process.emit("SIGTERM");
  });
}
const waitFor = async (ok: () => boolean) => { while (!ok()) await new Promise((r) => setTimeout(r, 5)); };

test("une requête en cours finit avant la sortie ; une requête arrivée pendant l'arrêt est servie", async () => {
  const url = await server((req, res) => { setTimeout(() => res.end("ok"), req.url === "/lente" ? 600 : 0); });
  let done = false;
  const slow = fetch(`${url}/lente`).then((r) => r.text()).then((t) => { done = true; return t; });
  await waitFor(() => inFlightRequests() === 1);
  const exited = sigterm();
  assert.equal(await (await fetch(`${url}/nouvelle`)).text(), "ok");
  const ms = await exited;
  assert.equal(await slow, "ok");
  assert.ok(done && ms >= 300 && ms < 3_000, `sortie en ${ms} ms`);
});

test("au repos (connexion gardée ouverte, sonde, flux d'événements) : sortie immédiate", async () => {
  const url = await server((req, res) => {
    if (req.url === "/flux") { res.setHeader("content-type", "text/event-stream"); res.write(": ouvert\n\n"); return; }
    if (req.url !== "/api/health") res.end("ok");
  });
  await (await fetch(`${url}/page`)).text(); // la connexion keep-alive reste ouverte
  const ac = new AbortController();
  const stream = await fetch(`${url}/flux`, { signal: ac.signal });
  const probe = fetch(`${url}/api/health`, { signal: ac.signal }).catch(() => {});
  await new Promise((r) => setTimeout(r, 50));
  assert.ok((await sigterm()) < 300);
  ac.abort();
  await probe;
  await stream.text().catch(() => {});
});

test("une requête qui ne finit pas est coupée à la borne ; un client parti ne compte plus", async () => {
  const url = await server(() => {});
  const gone = new AbortController();
  const a = fetch(url, { signal: gone.signal }).catch(() => {});
  const b = fetch(url).catch(() => {});
  await waitFor(() => inFlightRequests() === 2);
  gone.abort();
  await a;
  await waitFor(() => inFlightRequests() === 1);
  const ms = await sigterm({ httpMs: 400 });
  assert.ok(ms >= 390 && ms < 2_000, `sortie en ${ms} ms`);
  servers.at(-1)!.closeAllConnections();
  await b;
});

async function reservedAid(user: string, fn: () => Promise<string>) {
  const { reserveGeneration, runAssistReserved } = await import("../lib/billing/reserve");
  const { getBalanceCenti } = await import("../lib/billing/credits");
  const inUser = <T,>(f: () => Promise<T>) => runWithUser(user, () => runWithCourse("ml", f));
  const ref = `assist:${user}:essai`;
  const balance = () => inUser(() => getBalanceCenti(user));
  const r = await inUser(() => reserveGeneration({ bucket: "assist", kind: "check-solution", costCenti: 30, ref }));
  assert.ok(r.ok);
  return { balance, run: () => inUser(() => runAssistReserved("check-solution", ref, paidAid("check-solution", fn))) };
}

test("aide payée encore en cours à la borne : remboursée avant la sortie, une seule fois", async () => {
  let finish!: (v: string) => void;
  const aid = await reservedAid("u-coupee", () => new Promise<string>((r) => { finish = r; }));
  const debited = await aid.balance();
  const running = aid.run();
  await waitFor(() => !!finish);
  const logs: string[] = [];
  const ms = await sigterm({ httpMs: 50, aidMs: 400 }, (m) => logs.push(m));
  assert.ok(ms >= 390, `la borne des aides s'applique (${ms} ms)`);
  assert.equal(await aid.balance(), debited + 30, logs.join("\n"));
  assert.ok(logs.some((l) => /1 aide\(s\) payée\(s\) coupée\(s\)/.test(l)), logs.join("\n"));
  await refundPaidAids([{ kind: "check-solution", ref: "assist:u-coupee:essai" }]);
  assert.equal(await aid.balance(), debited + 30, "rejouer le remboursement ne rend rien de plus");
  finish("trop tard");
  await assert.rejects(running, /interrompue et ses crédits rendus/, "remboursée : la réponse ne se livre plus");
  assert.equal(await aid.balance(), debited + 30);
});

for (const back of [30, 0]) {
  test(`aide qui finit PENDANT son remboursement (${back} centième(s) rendu(s)) : ${back ? "remboursée, pas livrée" : "livrée, rien n'a été rendu"}`, async () => {
    let finish!: (v: string) => void;
    const aid = await reservedAid(`u-croisee-${back}`, () => new Promise<string>((r) => { finish = r; }));
    const running = aid.run();
    running.catch(() => {});
    await waitFor(() => !!finish);
    await drainRequests({ limits: { ...LIMITS, httpMs: 0, aidMs: 20 }, signalAt: Date.now(), refund: async () => {
      finish("réponse");
      await new Promise((r) => setTimeout(r, 100));
      return [back];
    } });
    if (back) await assert.rejects(running, /crédits rendus/);
    else assert.equal(await running, "réponse");
  });
}

test("requêtes enchaînées sur une connexion coupée : aucune ne reste comptée ; connexion gardée : pas d'écouteurs qui s'empilent", async () => {
  const sockets: import("node:net").Socket[] = [];
  const url = new URL(await server((req, res) => { if (req.url === "/ok") res.end("ok"); }));
  servers.at(-1)!.on("connection", (c) => sockets.push(c));
  const c = net.connect(Number(url.port), "127.0.0.1");
  c.on("error", () => {});
  c.write("GET /a HTTP/1.1\r\nHost: x\r\n\r\n".repeat(3));
  await waitFor(() => inFlightRequests() === 3);
  c.destroy();
  const t0 = Date.now();
  await waitFor(() => inFlightRequests() === 0 || Date.now() - t0 > 1_000);
  assert.equal(inFlightRequests(), 0);

  // Node 22 (la prod) : seule la réponse en cours reçoit 'close', les suivantes jamais (corrigé en Node 26) ; d'où la
  // fermeture de la connexion en filet.
  // Rejoué sur le canal, pour échouer sur toute version.
  const socket = new EventEmitter();
  const answers = Array.from({ length: 3 }, () => Object.assign(new EventEmitter(), { getHeader: () => undefined }));
  for (const response of answers) channel("http.server.request.start").publish({ request: { url: "/a", method: "GET", socket }, response });
  assert.deepEqual([inFlightRequests(), socket.listenerCount("close")], [3, 1]);
  answers[0].emit("finish");
  assert.equal(inFlightRequests(), 2);
  socket.emit("close");
  assert.equal(inFlightRequests(), 0);

  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  const get = () => new Promise<void>((ok, ko) => http.get(new URL("/ok", url), { agent }, (r) => { r.resume(); r.on("end", ok); }).on("error", ko));
  await get();
  const kept = sockets.at(-1)!;
  const listeners = kept.listenerCount("close");
  for (let i = 0; i < 5; i++) await get();
  assert.equal(sockets.at(-1), kept, "même connexion");
  assert.equal(kept.listenerCount("close"), listeners);
  agent.destroy();
});

test("le suivi ne prend aucune place sur l'événement 'close' d'une réponse (MaxListenersExceededWarning en prod)", async () => {
  // Prod : Next (≈ 7) + Sentry (3, via son contexte) posent déjà 10 écouteurs 'close' par réponse ; le nôtre faisait le 11e et
  // Node alertait « 11 close listeners added to [ServerResponse] » à chaque requête. Constant par réponse : du bruit, pas une fuite.
  const seen: number[] = [];
  const url = new URL(await server((req, res) => { seen.push(res.listenerCount("close")); res.end("ok"); }));
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  const get = () => new Promise<void>((ok, ko) => http.get(new URL("/ok", url), { agent }, (r) => { r.resume(); r.on("end", ok); }).on("error", ko));
  for (let i = 0; i < 4; i++) await get();
  agent.destroy();
  assert.deepEqual(seen, [0, 0, 0, 0]);
  // et la requête terminée n'est plus comptée
  await waitFor(() => inFlightRequests() === 0);
  assert.equal(inFlightRequests(), 0);
});

test("aide payée finie pendant l'arrêt : livrée et débitée", async () => {
  let started = false;
  const aid = await reservedAid("u-finie", () => { started = true; return new Promise<string>((r) => setTimeout(() => r("réponse"), 300)); });
  const debited = await aid.balance();
  const running = aid.run();
  await waitFor(() => started);
  const ms = await sigterm({ httpMs: 50 });
  assert.equal(await running, "réponse");
  assert.ok(ms >= 250 && ms < 2_000, `${ms} ms`);
  assert.equal(await aid.balance(), debited);
});

test("bornes : courtes avec un volume, larges sans, jamais au-delà du SIGKILL", () => {
  const RAILWAY_DEPLOYMENT_DRAINING_SECONDS = "1800";
  assert.deepEqual(shutdownLimits({ RAILWAY_DEPLOYMENT_DRAINING_SECONDS, RAILWAY_VOLUME_MOUNT_PATH: "/data" }), { httpMs: 10_000, aidMs: 30_000, minServeMs: 0, waitTasks: false, hardMs: 1_790_000 });
  assert.deepEqual(shutdownLimits({ RAILWAY_DEPLOYMENT_DRAINING_SECONDS }), { httpMs: 600_000, aidMs: 600_000, minServeMs: 30_000, waitTasks: true, hardMs: 1_790_000 });
  assert.equal(shutdownLimits({}).minServeMs, 0, "en local, un Ctrl-C au repos sort tout de suite");
  assert.equal(shutdownLimits({ RAILWAY_DEPLOYMENT_DRAINING_SECONDS: "20" }).hardMs, 16_000);
});

test("sans volume : durée minimale de service même au repos ; tâche de fond attendue, sinon coupée proprement", async () => {
  const idle = await sigterm({ minServeMs: 400 });
  assert.ok(idle >= 390 && idle < 2_000, `${idle} ms`);
  let cuts = 0;
  const finished = trackTask("sauvegarde", async () => { cuts++; });
  setTimeout(finished, 200);
  await drainRequests({ limits: { ...LIMITS, waitTasks: true }, signalAt: Date.now() });
  assert.equal(cuts, 0, "attendue sans volume");
  const logs: string[] = [];
  const done = trackTask("sauvegarde", async () => { cuts++; });
  await drainRequests({ limits: LIMITS, signalAt: Date.now(), log: (m) => logs.push(m) });
  done();
  assert.equal(cuts, 1, "coupée tout de suite avec un volume");
  assert.match(logs.join("\n"), /sauvegarde coupée par l'arrêt/);
});

test("vrai process, vrai SIGTERM : la réponse en cours arrive entière, puis sortie 0", async () => {
  const child = spawn(process.execPath, ["--import", "tsx", "-e", `
    (async () => {
      const m = await import("./lib/drain.ts");
      const d = m.trackHttpRequests ? m : m.default; // Node 22 (la prod) range les exports sous default
      d.trackHttpRequests();
      const s = require("node:http").createServer((_q, r) => { r.write("début "); setTimeout(() => r.end("fin"), 700); });
      d.installGracefulShutdown({ handOff: async () => {}, log: () => {} });
      s.listen(0, "127.0.0.1", () => console.log("PORT " + s.address().port));
    })();`], { cwd: path.join(__dirname, ".."), env: { ...process.env, RAILWAY_DEPLOYMENT_DRAINING_SECONDS: "" }, stdio: ["ignore", "pipe", "inherit"] });
  const code = new Promise<number | null>((r) => child.once("exit", (c) => r(c)));
  const port = await new Promise<string>((resolve) => child.stdout.on("data", (d) => { const m = /PORT (\d+)/.exec(String(d)); if (m) resolve(m[1]); }));
  const res = await fetch(`http://127.0.0.1:${port}/`);
  child.kill("SIGTERM");
  assert.equal(await res.text(), "début fin");
  assert.equal(await code, 0);
});

test("notre écouteur ne fait pas franchir le seuil d'alerte de Node aux réponses de Next (10 écouteurs « close »)", async () => {
  const seen: string[] = [];
  const onWarning = (w: Error) => { seen.push(w.name); };
  process.on("warning", onWarning);
  try {
    const url = await server((_req, res) => { for (let i = 0; i < 10; i++) res.on("close", () => {}); res.end("ok"); });
    await (await fetch(`${url}/page`)).text();
    await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(seen, []);
  } finally { process.off("warning", onWarning); }
});
