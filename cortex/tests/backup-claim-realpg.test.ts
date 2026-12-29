/**
 * SAUVEGARDE, UNE SEULE À LA FOIS (27/12/2026) : « réclamé mais sans preuve » était repris sans délai.
 * Deux conteneurs qui se chevauchent dumpaient et purgeaient donc ensemble. Vrai Postgres, vrais
 * process (CORTEX_TEST_PG_URL, base dédiée dont le nom contient « test ») ; sautée sinon.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import { after, before, test } from "node:test";

const URL_ = process.env.CORTEX_TEST_PG_URL ?? "";
const ENABLED = /\/[^/?]*test[^/?]*(\?|$)/i.test(URL_);
const skip = ENABLED ? false : "CORTEX_TEST_PG_URL absente (ou base sans « test » dans son nom)";
if (ENABLED) { process.env.DB_DRIVER = "postgres"; process.env.DATABASE_URL = URL_; }

const S3 = { BACKUP_S3_ENDPOINT: "https://s3.example.test", BACKUP_S3_BUCKET: "b", BACKUP_S3_ACCESS_KEY_ID: "a", BACKUP_S3_SECRET_ACCESS_KEY: "s", BACKUP_HOUR_UTC: "0" };
const DAY = "2026-12-20";
const reset = async () => {
  const { authRun } = await import("../db/auth-store");
  await authRun(`DELETE FROM app_meta WHERE key LIKE 'backup:%'`);
};

before(async () => { if (ENABLED) await reset(); });
after(async () => {
  if (!ENABLED) return;
  await reset();
  (await import("../lib/drain")).resetDrainForTests();
  await (await import("../db/driver-postgres")).closePostgres();
  delete process.env.DB_DRIVER; delete process.env.DATABASE_URL;
});

/** Un conteneur : son tick, avec un faux dump d'une seconde et demie qui rend compte à la fin. */
function container(delayMs: number): Promise<string> {
  const child = spawn(process.execPath, ["--import", "tsx", "-e", `
    (async () => {
      const m = await import("./lib/backup-schedule.ts"); const b = m.dailyBackupTick ? m : m.default; // Node 22 : exports sous default
      await new Promise((r) => setTimeout(r, ${delayMs}));
      const out = await b.dailyBackupTick({
        now: new Date("${DAY}T04:00:00Z"), expectDump: true, log: () => {},
        run: async () => { console.log("DUMP"); await new Promise((r) => setTimeout(r, 1500)); await b.recordBackupResult("${DAY}", { postgres: true, folder: "f" }); return 0; },
      });
      console.log(out); process.exit(0);
    })();`], { cwd: path.join(__dirname, ".."), env: { ...process.env, ...S3 }, stdio: ["ignore", "pipe", "inherit"] });
  let out = "";
  child.stdout.on("data", (d) => { out += d; });
  return new Promise((r) => child.once("exit", () => r(out)));
}

test("deux conteneurs qui se chevauchent : un seul dump, pendant comme après", { skip }, async () => {
  const outs = [...await Promise.all([container(0), container(0), container(700)]), await container(0)];
  assert.equal(outs.join("").match(/DUMP/g)?.length, 1, JSON.stringify(outs));
  assert.equal(outs.filter((o) => /^ok$/m.test(o)).length, 1);
});

test("réclamation d'un process mort : respectée deux heures, puis reprise ; arrêt pendant le dump : rendue aussitôt", { skip }, async () => {
  await reset();
  const { authRun } = await import("../db/auth-store");
  const { BACKUP_CLAIM_STALE_MS, dailyBackupTick, recordBackupResult } = await import("../lib/backup-schedule");
  const drain = await import("../lib/drain");
  let runs = 0;
  const run = async () => { runs++; await recordBackupResult(DAY, { postgres: true, folder: "f" }); return 0; };
  const tick = (r: (s: AbortSignal) => Promise<number>) => dailyBackupTick({ now: new Date(`${DAY}T04:00:00Z`), env: S3, expectDump: true, log: () => {}, run: r });
  const claimedAgo = (ms: number) => authRun(`INSERT INTO app_meta (key, value) VALUES ('backup:daily_claim', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value`, `${new Date(Date.now() - ms).toISOString()} chaine essai`);
  await claimedAgo(BACKUP_CLAIM_STALE_MS - 60_000);
  assert.equal(await tick(run), "skipped:done");
  assert.equal(runs, 0);
  await claimedAgo(BACKUP_CLAIM_STALE_MS + 60_000);
  assert.equal(await tick(run), "ok");
  assert.equal(runs, 1);

  await reset();
  let running = false;
  const cut = tick((signal) => { running = true; return new Promise((r) => signal.addEventListener("abort", () => r(-1))); });
  while (!running) await new Promise((r) => setTimeout(r, 10));
  await drain.drainRequests({ limits: { httpMs: 0, aidMs: 0, minServeMs: 0, waitTasks: false, hardMs: Infinity }, signalAt: Date.now() });
  assert.equal(await cut, "failed");
  assert.equal(await tick(run), "ok", "le conteneur suivant n'attend pas deux heures");
});
