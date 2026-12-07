/** « Offrir des crédits » sur Postgres (PGlite) : mêmes cas que sur SQLite (helpers/admin-grant-cases). */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after } from "node:test";
import { registerGrantCases } from "./helpers/admin-grant-cases";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-grant-pg-"));
process.env.CORTEX_DATA_DIR = tmp; // AVANT tout import de la base
process.env.DB_DRIVER = "postgres";
process.env.DATABASE_URL = "pglite://memory";

registerGrantCases();

after(async () => {
  const { closePostgres } = await import("../db/driver-postgres");
  await closePostgres();
  for (const k of ["DB_DRIVER", "DATABASE_URL", "CORTEX_DATA_DIR"]) delete process.env[k];
  fs.rmSync(tmp, { recursive: true, force: true });
});
