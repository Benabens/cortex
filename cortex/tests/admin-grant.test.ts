/** « Offrir des crédits » sur SQLite, le pilote par défaut (cas communs : helpers/admin-grant-cases). */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after } from "node:test";
import { registerGrantCases } from "./helpers/admin-grant-cases";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-grant-"));
process.env.CORTEX_DATA_DIR = tmp; // AVANT tout import de la base
process.env.DB_DRIVER = "sqlite";

registerGrantCases();

after(() => {
  for (const k of ["DB_DRIVER", "CORTEX_DATA_DIR"]) delete process.env[k];
  fs.rmSync(tmp, { recursive: true, force: true });
});
