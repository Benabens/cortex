/**
 * RELANCES, base de données sur un VRAI Postgres (connexions et processus réellement parallèles),
 * activé par CORTEX_TEST_PG_URL, sauté sinon. La base doit être dédiée aux tests (« test » dans son
 * nom) : son schéma public est recréé.
 *
 *   CORTEX_TEST_PG_URL=postgres://postgres@127.0.0.1:55432/cortextest npx tsx --test tests/relances-store-pg.test.ts
 */
// Import statique sans risque : les cas n'importent la base qu'à l'intérieur des tests, après ces variables.
import { storeCases } from "./relances-store-cases";
import { after, before } from "node:test";

const URL_ = process.env.CORTEX_TEST_PG_URL ?? "";
const dbName = (() => { try { return new URL(URL_).pathname.replace(/^\//, ""); } catch { return ""; } })();
const ENABLED = !!URL_ && /test/i.test(dbName);
const skip = ENABLED ? false : "CORTEX_TEST_PG_URL absente (ou base sans « test » dans son nom)";
if (ENABLED) {
  process.env.DB_DRIVER = "postgres";
  process.env.DATABASE_URL = URL_;
}

before(async () => {
  if (!ENABLED) return;
  const postgres = (await import("postgres")).default;
  const sql = postgres(URL_, { max: 1, onnotice: () => {} });
  try {
    const schemas = await sql<{ nspname: string }[]>`SELECT nspname FROM pg_namespace WHERE nspname LIKE 't\\_%'`;
    for (const s of schemas) await sql.unsafe(`DROP SCHEMA IF EXISTS "${s.nspname}" CASCADE`);
    await sql.unsafe(`DROP SCHEMA IF EXISTS public CASCADE`);
    await sql.unsafe(`CREATE SCHEMA public`);
  } finally { await sql.end(); }
});

storeCases({ label: "Postgres", multiProcess: true, skip });

after(async () => {
  if (!ENABLED) return;
  const { closePostgres } = await import("../db/driver-postgres");
  await closePostgres();
  for (const k of ["DB_DRIVER", "DATABASE_URL"]) delete process.env[k];
});
