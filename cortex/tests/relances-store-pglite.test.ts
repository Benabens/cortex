/** RELANCES, base de données sur PGlite (Postgres en mémoire, un seul processus). Cas : relances-store-cases.ts. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
// Import statique sans risque : les cas n'importent la base qu'à l'intérieur des tests, après ces variables.
import { storeCases } from "./relances-store-cases";
import { after } from "node:test";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-relances-pgl-"));
process.env.CORTEX_DATA_DIR = tmp;
process.env.DB_DRIVER = "postgres";
process.env.DATABASE_URL = "pglite://memory";

storeCases({ label: "PGlite", multiProcess: false });

after(async () => {
  const { closePostgres } = await import("../db/driver-postgres");
  await closePostgres();
  for (const k of ["DB_DRIVER", "DATABASE_URL", "CORTEX_DATA_DIR"]) delete process.env[k];
  fs.rmSync(tmp, { recursive: true, force: true });
});
