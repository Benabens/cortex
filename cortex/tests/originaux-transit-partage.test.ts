/**
 * TRANSIT PARTAGÉ, DU DÉPÔT AU DÉPART (STORAGE_TRANSIT=bucket) : l'original d'un compte gratuit survit à un
 * conteneur remplacé, part du seau dès qu'il est réglé, à l'échéance sinon ; un reste sans ligne au registre
 * est balayé ; un compte ou un cours supprimé n'y laisse rien. Le conteneur neuf est le même
 * dossier vidé : même seau, disque perdu. Faux seau, aucun réseau.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { S3Store } from "../lib/storage/s3";
import { fakeBucket } from "./helpers/fake-bucket";
import { newCourse } from "./helpers/ingest-course";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-transit-seau-"));
const ENV: Record<string, string> = { CORTEX_DATA_DIR: tmp, MAX_COURSES_CREATED_PER_HOUR: "unlimited", BILLING_ENABLED: "1", STORAGE_QUOTA_MB: "unlimited" };
Object.assign(process.env, ENV);
delete process.env.CORTEX_OWNER_EMAIL;
delete process.env.CORTEX_OWNER_USER_ID;

const HOUR = 3600_000;
const stamp = (ms: number) => new Date(ms).toISOString().slice(0, 19).replace("T", " ");
const PAGE = "<html><body><h1>Final 2024</h1><p>Exercice 1. Les ondes amorties de Orvelle, calculer la fréquence propre du système.</p></body></html>";

let fake: ReturnType<typeof fakeBucket>;
let clock: { now: Date };
let intake: typeof import("../lib/originals/intake");
let registry: typeof import("../lib/originals/registry");
let retention: typeof import("../lib/originals/retention");
let index: typeof import("../lib/storage");

/** Le conteneur est remplacé : son disque part, le seau reste. */
function newContainer(): void {
  for (const e of fs.readdirSync(tmp)) if (!/\.(db|sqlite)/.test(e)) {
    // Les bases SQLite du test tiennent lieu de Postgres : elles restent.
    for (const f of fs.readdirSync(path.join(tmp, e), { recursive: true, withFileTypes: true })) {
      if (f.isFile() && !/\.db(-wal|-shm)?$/.test(f.name)) fs.rmSync(path.join(f.parentPath, f.name));
    }
  }
  index.setStorageForTests(new S3Store({ bucket: fake.bucket, root: tmp, prefix: "", presign: true, sharedTransit: true }));
}

before(async () => {
  intake = await import("../lib/originals/intake");
  registry = await import("../lib/originals/registry");
  retention = await import("../lib/originals/retention");
  index = await import("../lib/storage");
});
beforeEach(() => {
  clock = { now: new Date() };
  fake = fakeBucket(clock);
  index.setStorageForTests(new S3Store({ bucket: fake.bucket, root: tmp, prefix: "", presign: true, sharedTransit: true }));
});
after(() => {
  index.setStorageForTests(null);
  for (const k of Object.keys(ENV)) delete process.env[k];
  fs.rmSync(tmp, { recursive: true, force: true });
});

async function inCourse<T>(course: string, fn: () => Promise<T>): Promise<T> {
  const { runWithCourse } = await import("../db/client");
  return runWithCourse(course, fn);
}
const deposit = (c: { id: string; refsDir: string }, name = "final-2024.html", body = PAGE) =>
  inCourse(c.id, () => intake.storeOriginal(c.id, c.refsDir, name, Buffer.from(body), {}));

test("déposé, conteneur remplacé, indexé par le suivant, réglé : plus rien dans le seau, l'index reste", async () => {
  const c = await newCourse("Orvelle partage");
  assert.equal((await deposit(c))?.home, "local");
  assert.deepEqual([...fake.objects.keys()].map((k) => k.split("/")[0]), ["_transit"]);
  newContainer();
  assert.equal(fs.existsSync(path.join(c.refsDir, "final-2024.html")), false);
  await inCourse(c.id, async () => {
    const { ingestRefFile } = await import("../lib/sources");
    await ingestRefFile("refs/final-2024.html");
    const r = await intake.settleOriginals({ after: "ingest", paths: ["refs/final-2024.html"], readFrom: Date.now() + 1 });
    assert.equal(r.purged, 1);
    assert.equal((await registry.localOriginal("refs/final-2024.html"))?.state, "local");
    assert.equal(await registry.isIndexed("refs/final-2024.html"), true);
  });
  assert.equal(fake.objects.size, 0);
});

test("échéance : le balayage d'un autre conteneur efface l'original oublié ; avant, il le garde", async () => {
  const c = await newCourse("Orvelle echeance");
  await deposit(c);
  newContainer();
  await retention.sweepOriginals(stamp(Date.now() + 23 * HOUR));
  assert.equal(fake.objects.size, 1);
  await retention.sweepOriginals(stamp(Date.now() + 25 * HOUR));
  assert.equal(fake.objects.size, 0);
  assert.equal(await inCourse(c.id, () => registry.localOriginal("refs/final-2024.html")), null);
});

test("reste sans ligne au registre, réglage coupé depuis : effacé à l'échéance", async () => {
  const c = await newCourse("Orvelle reste");
  const file = path.join(c.refsDir, "orphelin.pdf");
  await index.storage().put(file, "%PDF", { localOnly: true });
  await index.storage().put(path.join(tmp, "u/compte-parti/cours/refs/x.pdf"), "%PDF", { localOnly: true });
  index.setStorageForTests(new S3Store({ bucket: fake.bucket, root: tmp, prefix: "", presign: true }));
  assert.equal(await retention.sweepSharedTransit(stamp(Date.now() + 2 * HOUR)), 0);
  assert.equal(fake.objects.size, 2);
  assert.equal(await retention.sweepSharedTransit(stamp(Date.now() + 25 * HOUR)), 2);
  assert.equal(fake.objects.size, 0);
});

test("I3 : reste sans ligne dans un cours vivant : inscrit d'abord (une ingestion peut encore le lire), effacé à l'échéance suivante", async () => {
  const c = await newCourse("Orvelle adopte");
  await index.storage().put(path.join(c.refsDir, "orphelin.html"), PAGE, { localOnly: true });
  await retention.sweepOriginals(stamp(Date.now() + 25 * HOUR));
  assert.equal(fake.objects.size, 1);
  assert.equal((await inCourse(c.id, () => registry.localOriginal("refs/orphelin.html")))?.state, "transit");
  await retention.sweepOriginals(stamp(Date.now() + 26 * HOUR));
  assert.equal(fake.objects.size, 0);
});

test("I3 : déjà indexé sans ligne : le registre le dit resté sur l'ordinateur, son index survit", async () => {
  const c = await newCourse("Orvelle indexe");
  await index.storage().put(path.join(c.refsDir, "orphelin.html"), PAGE, { localOnly: true });
  await inCourse(c.id, async () => (await import("../lib/sources")).ingestRefFile("refs/orphelin.html"));
  await retention.sweepSharedTransit(stamp(Date.now() + 25 * HOUR));
  assert.equal(fake.objects.size, 0);
  assert.equal((await inCourse(c.id, () => registry.localOriginal("refs/orphelin.html")))?.state, "local");
});

test("I3 : même fichier redéposé alors que sa ligne manque : inscrit cette fois", async () => {
  const c = await newCourse("Orvelle doublon");
  await index.storage().put(path.join(c.refsDir, "final-2024.html"), PAGE, { localOnly: true });
  assert.equal((await deposit(c))?.duplicate, true);
  assert.equal((await inCourse(c.id, () => registry.localOriginal("refs/final-2024.html")))?.state, "transit");
});

test("balayage sur une base sans aucun cours : rien n'est effacé du seau", async () => {
  const courses = await import("../lib/courses");
  const { authAll, authRun } = await import("../db/auth-store");
  await newCourse("Orvelle vide");
  await index.storage().put(path.join(tmp, "u/x/cours/refs/x.pdf"), "%PDF", { localOnly: true });
  const owners = await authAll<{ id: string; owner_user_id: string }>(`SELECT id, owner_user_id FROM courses`);
  await authRun(`CREATE TABLE courses_ailleurs AS SELECT * FROM courses`);
  await authRun(`DELETE FROM courses`);
  await courses.reloadCourses();
  try {
    assert.equal(await retention.sweepSharedTransit(stamp(Date.now() + 25 * HOUR)), 0);
    assert.equal(fake.objects.size, 1);
  } finally {
    await authRun(`INSERT INTO courses SELECT * FROM courses_ailleurs`);
    await authRun(`DROP TABLE courses_ailleurs`);
    await courses.reloadCourses();
  }
  assert.ok(owners.length > 0);
});

test("nouvelle version écrite pendant le règlement, pas encore inscrite : elle reste", async () => {
  const c = await newCourse("Orvelle remplace");
  await deposit(c);
  const file = path.join(c.refsDir, "final-2024.html");
  await inCourse(c.id, async () => {
    await (await import("../lib/sources")).ingestRefFile("refs/final-2024.html");
    await index.storage().put(file, "<p>version 2</p>", { localOnly: true });
    const r = await intake.settleOriginals({ after: "ingest", paths: ["refs/final-2024.html"], readFrom: Date.now() + 1 });
    assert.equal(r.purged, 0);
    assert.equal((await index.storage().read(file))?.toString(), "<p>version 2</p>");
  });
});

test("lot de push qui attend son index (48 h) : l'original de 25 h reste", async () => {
  const c = await newCourse("Orvelle lot");
  await deposit(c);
  const { authRun } = await import("../db/auth-store");
  await authRun(`INSERT INTO push_pending (user_id, course, last_at, after_job, rev) VALUES (?,?,?,0,1)`, "owner", c.id, stamp(Date.now()));
  await retention.sweepOriginals(stamp(Date.now() + 25 * HOUR));
  assert.equal(fake.objects.size, 1);
  await authRun(`DELETE FROM push_pending WHERE course = ?`, c.id);
  await retention.sweepOriginals(stamp(Date.now() + 25 * HOUR));
  assert.equal(fake.objects.size, 0);
});

test("devenu Premium sans nouveau job : à l'échéance l'original est rangé, pas effacé", async () => {
  const c = await newCourse("Orvelle premium");
  await deposit(c);
  newContainer();
  process.env.FREE_ORIGINALS_CLOUD = "1"; // le compte a désormais droit au cloud
  try {
    await retention.sweepSharedTransit(stamp(Date.now() + 25 * HOUR));
  } finally { delete process.env.FREE_ORIGINALS_CLOUD; }
  const [key] = [...fake.objects.keys()];
  assert.match(key, /^u\/.*\/refs\/final-2024\.html$/);
  assert.equal(fake.objects.size, 1);
  assert.equal(fake.objects.get(key)?.body.toString(), PAGE);
});

test("arrivé par un autre conteneur pendant l'ingestion : pendingTransit l'amène sur ce disque", async () => {
  const c = await newCourse("Orvelle pendant");
  const since = stamp(Date.now() - 1000);
  await deposit(c);
  newContainer();
  const file = path.join(c.refsDir, "final-2024.html");
  assert.equal(fs.existsSync(file), false);
  assert.equal(await inCourse(c.id, () => intake.pendingTransit(since)), 1);
  assert.equal(fs.readFileSync(file, "utf8"), PAGE);
});

test("suppression d'un cours : ses originaux en transit partent du seau", async () => {
  const c = await newCourse("Orvelle suppression");
  await deposit(c);
  newContainer();
  const { deleteCourseWithData } = await import("../lib/course-deletion");
  const r = await deleteCourseWithData("owner", c.id, { allowOwner: true, cancelJobs: async () => {} });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(fake.objects.size, 0);
});

test("suppression d'un compte et export de ses données : le transit est exporté, puis effacé", async () => {
  const c = await newCourse("Orvelle compte");
  await deposit(c);
  newContainer();
  const { writeAccountExport } = await import("../lib/account-export");
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-transit-export-"));
  try {
    await writeAccountExport("owner", out);
    assert.equal(fs.readFileSync(path.join(out, "fichiers", c.id, "refs/final-2024.html"), "utf8"), PAGE);
  } finally { fs.rmSync(out, { recursive: true, force: true }); }
  const { userSlug } = await import("../db/context");
  await index.storage().remove(path.join(tmp, "u", userSlug("owner"))); // ce que fait lib/account-deletion
  assert.equal(fake.objects.size, 0);
});
