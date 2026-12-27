/** RELANCES, base de données sur SQLite (fichier auth.db jetable). Cas : relances-store-cases.ts. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
// Import statique sans risque : les cas n'importent la base qu'à l'intérieur des tests, après ces variables.
import { storeCases } from "./relances-store-cases";
import { after } from "node:test";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-relances-"));
process.env.CORTEX_DATA_DIR = tmp;
delete process.env.DB_DRIVER;
delete process.env.DATABASE_URL;

storeCases({ label: "SQLite", multiProcess: true });

after(() => {
  delete process.env.CORTEX_DATA_DIR;
  fs.rmSync(tmp, { recursive: true, force: true });
});
