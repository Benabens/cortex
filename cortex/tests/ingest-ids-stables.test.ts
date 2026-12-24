/**
 * IDENTIFIANTS STABLES DU CORPUS, en SQLite (le scénario : tests/helpers/stable-ids-scenario.ts ;
 * le même en vrai Postgres : tests/ingest-ids-stables-realpg.test.ts).
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { stableIdScenarios } from "./helpers/stable-ids-scenario";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-ids-stables-"));
process.env.CORTEX_DATA_DIR = tmp;
process.env.MAX_COURSES_CREATED_PER_HOUR = "unlimited";
process.env.STORAGE_QUOTA_MB = "unlimited";
delete process.env.CORTEX_OWNER_EMAIL;
delete process.env.CORTEX_OWNER_USER_ID;

after(() => {
  for (const k of ["CORTEX_DATA_DIR", "MAX_COURSES_CREATED_PER_HOUR", "STORAGE_QUOTA_MB"]) delete process.env[k];
  fs.rmSync(tmp, { recursive: true, force: true });
});

stableIdScenarios(test);
