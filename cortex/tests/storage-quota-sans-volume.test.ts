/**
 * GARDE D'ESPACE LIBRE SANS VOLUME (stockage objet seul). Le disque du conteneur est celui de la machine
 * hôte : 4 % libres sur 2 To n'empêchent pas de copier un envoi. Seule la place absolue compte. Avec un
 * volume, la règle des 10 % ne bouge pas.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, afterEach, before, test } from "node:test";
import { S3Store } from "../lib/storage/s3";
import { fakeBucket } from "./helpers/fake-bucket";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-sans-volume-"));
process.env.CORTEX_DATA_DIR = tmp;
process.env.STORAGE_QUOTA_MB = "150";
const GiB = 1024 ** 3;
const MiB = 1024 ** 2;

let quota: typeof import("../lib/storage-quota");
let storage: typeof import("../lib/storage");
before(async () => {
  delete process.env.CORTEX_USER;
  const { ensureCoursesLoaded } = await import("../lib/courses");
  await ensureCoursesLoaded();
  quota = await import("../lib/storage-quota");
  storage = await import("../lib/storage");
});
afterEach(() => {
  quota.setStatfsForTests(null);
  quota.setOnVolumeForTests(null);
  storage.setStorageForTests(null);
});
after(() => {
  for (const k of ["CORTEX_DATA_DIR", "STORAGE_QUOTA_MB"]) delete process.env[k];
  fs.rmSync(tmp, { recursive: true, force: true });
});
const useBucket = () => storage.setStorageForTests(new S3Store({ bucket: fakeBucket().bucket, root: tmp, prefix: "", presign: true }));

test("sans volume : le pourcentage de la machine hôte ne refuse rien, la place absolue si", async () => {
  useBucket();
  quota.setOnVolumeForTests(false);
  quota.setStatfsForTests(() => ({ free: 80 * GiB, total: 2000 * GiB })); // 4 %
  assert.equal(await quota.checkStorage("owner", 30 * MiB), null);
  assert.equal(quota.volumeSpace(), null, "le bilan ne juge pas un volume qui n'existe pas");
  quota.setStatfsForTests(() => ({ free: 520 * MiB, total: 1 * GiB })); // 51 %, mais la copie n'y tiendrait pas avec la marge
  assert.equal((await quota.checkStorage("owner", 30 * MiB))?.status, 413);
  assert.equal(await quota.checkStorage("owner", 0, { minFreeBytes: quota.GENERATION_MIN_FREE_BYTES }), null, "une génération passe encore");
});

test("avec un volume, seau ou non : 10 % exigés, comme avant", async () => {
  const low = () => ({ free: 80 * GiB, total: 2000 * GiB });
  useBucket();
  quota.setOnVolumeForTests(true);
  quota.setStatfsForTests(low);
  assert.equal((await quota.checkStorage("owner", 1))?.status, 413);
  assert.ok(quota.volumeSpace());
  storage.setStorageForTests(null); // disque seul : la détection ne s'en mêle pas
  quota.setOnVolumeForTests(false);
  assert.equal((await quota.checkStorage("owner", 1))?.status, 413);
});
