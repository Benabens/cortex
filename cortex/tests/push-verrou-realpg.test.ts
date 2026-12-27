/**
 * VERROU DE RANGEMENT DE `cortex push` ENTRE DEUX CONTENEURS, sur un vrai Postgres (CORTEX_TEST_PG_URL, base
 * dont le nom contient « test » ; sauté sinon). `acrossContainers` saute la file du process : chaque
 * appel est ce que ferait un autre conteneur.
 */
import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { after, test } from "node:test";

const URL_ = process.env.CORTEX_TEST_PG_URL ?? "";
const ENABLED = !!URL_ && /test/i.test(new URL(URL_).pathname);
const skip = ENABLED ? false : "CORTEX_TEST_PG_URL absente (ou base sans « test » dans son nom)";
if (ENABLED) { process.env.DB_DRIVER = "postgres"; process.env.DATABASE_URL = URL_; process.env.PG_AUTH_POOL_MAX = "2"; }

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
after(async () => {
  if (!ENABLED) return;
  await (await import("../lib/push/lock")).closePushLock();
  await (await import("../db/driver-postgres-auth")).closeAuthPool();
});

test("même cours : jamais deux à la fois ; cours différents : en parallèle ; le contexte suit", { skip }, async () => {
  const { acrossContainers } = await import("../lib/push/lock");
  const { authPgQuery } = await import("../db/driver-postgres-auth");
  const ctx = new AsyncLocalStorage<number>();
  let inside = 0;
  let max = 0;
  // Plus d'appels que de connexions, chacun repassant par le pool de l'app : aucun blocage.
  const out = await Promise.all(Array.from({ length: 12 }, (_, i) => ctx.run(i, () => acrossContainers("alice|ml", async () => {
    inside++;
    max = Math.max(max, inside);
    await authPgQuery("SELECT pg_sleep(0.02)", []);
    inside--;
    return ctx.getStore();
  }))));
  assert.equal(max, 1);
  assert.deepEqual(out, Array.from({ length: 12 }, (_, i) => i));

  let both = 0;
  let together = false;
  const other = (key: string) => acrossContainers(key, async () => { both++; await pause(150); together ||= both === 2; await pause(50); both--; });
  await Promise.all([other("alice|ml"), other("bob|ml")]);
  assert.equal(together, true);
});

test("un rangement qui échoue rend le verrou et son erreur", { skip }, async () => {
  const { alone } = await import("../lib/push/lock");
  await assert.rejects(alone("alice", "ml", async () => { throw new Error("fichier refusé"); }), /fichier refusé/);
  assert.equal(await alone("alice", "ml", async () => "suivant"), "suivant");
});

test("connexion du verrou coupée pendant un rangement : il s'arrête avant sa prochaine écriture, et le suivant l'attend", { skip }, async () => {
  const { alone } = await import("../lib/push/lock");
  const { authPgQuery } = await import("../db/driver-postgres-auth");
  const steps: string[] = [];
  const first = alone("carol", "ml", async (check) => {
    check();
    steps.push("1 commence");
    await authPgQuery(`SELECT pg_terminate_backend(pid) FROM pg_locks WHERE locktype = 'advisory' AND granted AND pid <> pg_backend_pid()`, []);
    await pause(300);
    steps.push("1 s'arrête");
    check();
    steps.push("1 écrit encore");
  });
  const second = alone("carol", "ml", async () => { steps.push("2"); });
  await assert.rejects(first, /verrou de rangement perdu/);
  await second;
  assert.deepEqual(steps, ["1 commence", "1 s'arrête", "2"]);
});
