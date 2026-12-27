/**
 * UN JOB N'EST « TERMINÉ » QU'UNE FOIS SES FICHIERS DANS LE SEAU, et la photo d'une réponse suit sa
 * correction : le worker peut tourner dans un autre conteneur que celui qui a reçu le fichier.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, afterEach, before, test } from "node:test";

import { fakeBucket } from "./helpers/fake-bucket";

const tmps: string[] = [];
const mkTmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-job-files-")); tmps.push(d); return d; };
process.env.CORTEX_DATA_DIR = mkTmp();
// Chargés après l'environnement : la racine des données se lit au chargement de lib/courses.
let withJobFiles: typeof import("../lib/job-files").withJobFiles;
let withRetry: typeof import("../lib/job-files").withRetry;
let setStorageForTests: typeof import("../lib/storage").setStorageForTests;
let S3Store: typeof import("../lib/storage/s3").S3Store;
before(async () => {
  ({ withJobFiles, withRetry } = await import("../lib/job-files"));
  ({ setStorageForTests } = await import("../lib/storage"));
  ({ S3Store } = await import("../lib/storage/s3"));
});
afterEach(() => setStorageForTests(null));
after(() => { delete process.env.CORTEX_DATA_DIR; for (const d of tmps) fs.rmSync(d, { recursive: true, force: true }); });

function remote() {
  const root = mkTmp();
  const fake = fakeBucket();
  setStorageForTests(new S3Store({ bucket: fake.bucket, root, prefix: "", presign: false }));
  return { root, ...fake };
}

test("envoi en échec deux fois puis rétabli : le travail n'est pas rejoué, tout part au seau, suppressions comprises", async () => {
  const { root, bucket, objects } = remote();
  const dir = path.join(root, "u/ben/ml/exams");
  await bucket.put("u/ben/ml/exams/vieux.pdf", Buffer.from("v"));
  await bucket.put("u/ben/ml/exams/reste.pdf", Buffer.from("r"));
  const put = bucket.put;
  let failures = 2;
  bucket.put = async (...a) => { if (failures-- > 0) throw new Error("503 seau"); return put(...a); };
  let runs = 0;
  const r = await withJobFiles([dir], async () => {
    runs++;
    fs.writeFileSync(path.join(dir, "exam-1.pdf"), "nouveau");
    fs.rmSync(path.join(dir, "vieux.pdf"));
    return 7;
  }, 5);
  assert.deepEqual([r.result, r.flushError, runs], [7, undefined, 1]);
  assert.deepEqual([...objects.keys()].sort(), ["u/ben/ml/exams/exam-1.pdf", "u/ben/ml/exams/reste.pdf"]);
});

test("échec définitif : trois essais, le résultat et l'erreur reviennent ; une exception du travail remonte telle quelle", async () => {
  const { root, bucket } = remote();
  const dir = path.join(root, "u/ben/ml/exams");
  let puts = 0;
  bucket.put = async () => { puts++; throw new Error("seau mort"); };
  const r = await withJobFiles([dir], async () => { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, "a.pdf"), "a"); return 0; }, 5);
  assert.equal(r.result, 0);
  assert.match(String(r.flushError), /seau mort/);
  assert.equal(puts, 3);
  await assert.rejects(withJobFiles([dir], async () => { throw new Error("travail"); }, 5), /travail/);
});

test("withRetry : trois essais au plus", async () => {
  let n = 0;
  assert.equal(await withRetry(async () => { if (++n < 3) throw new Error("x"); return n; }, 1), 3);
  n = 0;
  await assert.rejects(withRetry(async () => { n++; throw new Error("x"); }, 1));
  assert.equal(n, 3);
});

test("scripts/run-job.ts : « done » ne s'écrit que dans complete(), jouée après l'envoi des fichiers", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "scripts", "run-job.ts"), "utf8");
  assert.equal((src.match(/status: "done"|\? "done"/g) ?? []).length, 1);
  assert.ok(src.indexOf("await withJobFiles(") < src.indexOf("withRetry(completion)"));
});

test("correction d'une photo reçue par un autre conteneur : elle seule est rapatriée du seau, avant l'appel au modèle", async () => {
  Object.assign(process.env, { CORTEX_USER: "owner", CORTEX_CLAUDE_BIN: "/usr/bin/false" });
  try {
    const { runWithCourse } = await import("../db/client");
    const { uploadsDir } = await import("../lib/paths");
    const { dataRoot, ensureCoursesLoaded } = await import("../lib/courses");
    const jobs = await import("../lib/jobs");
    const { executeCheckJob } = await import("../lib/check-job");
    await ensureCoursesLoaded();
    await runWithCourse("ml", async () => {
      const fake = fakeBucket();
      setStorageForTests(new S3Store({ bucket: fake.bucket, root: dataRoot(), prefix: "", presign: false }));
      const image = "01234567-89ab-cdef-0123-456789abcdef.png";
      const key = (f: string) => path.relative(dataRoot(), path.join(uploadsDir(), f)).split(path.sep).join("/");
      await fake.bucket.put(key(image), Buffer.from("photo"));
      await fake.bucket.put(key("autre.png"), Buffer.from("autre"));
      const { id } = await jobs.insertReservedJob("check", JSON.stringify({ statement: "2 + 2 ?", answer: "", image }), "job:owner:ml:x");
      await executeCheckJob(id); // le moteur est absent : la correction échoue, après le rapatriement
      assert.equal(fs.readFileSync(path.join(uploadsDir(), image), "utf8"), "photo");
      assert.equal(fs.existsSync(path.join(uploadsDir(), "autre.png")), false);
    });
  } finally { delete process.env.CORTEX_USER; }
});
