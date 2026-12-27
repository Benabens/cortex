/** RELANCES, tâche d'envoi sur SQLite (fichier auth.db jetable, partagé par les processus enfants). Cas : relances-send-cases.ts. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after } from "node:test";
// Import statique sans risque : les cas n'importent la base qu'à l'intérieur des tests, après ces variables.
import { sendCases } from "./relances-send-cases";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-relances-send-"));
process.env.CORTEX_DATA_DIR = tmp;
delete process.env.DB_DRIVER;
delete process.env.DATABASE_URL;

sendCases({ label: "SQLite" });

after(() => {
  for (const k of ["CORTEX_DATA_DIR", "CORTEX_OWNER_USER_ID"]) delete process.env[k];
  fs.rmSync(tmp, { recursive: true, force: true });
});
