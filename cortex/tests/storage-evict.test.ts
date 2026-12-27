/**
 * ÉVICTION DES COPIES LOCALES (lib/storage/cache-evict, cache-sweep) :
 *  - ne part que ce qui est identique, octet pour octet, à son objet du seau ;
 *  - jamais une annale, un examen, un cours historique ni un original en transit ;
 *  - jamais pendant un job, de ce process ou d'un autre : withLocalDir prendrait la copie
 *    disparue pour une suppression du moteur et effacerait l'objet du seau ;
 *  - rien au-dessus du seuil d'espace libre, rien sans stockage objet.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { after, afterEach, describe, test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { setStorageForTests } from "../lib/storage";
import { holdLocalFiles, leaseAlive, localFilesHeld } from "../lib/storage/cache-evict";
import { cacheMinFreePercent, sweepLocalCopies } from "../lib/storage/cache-sweep";
import { LocalFsStore } from "../lib/storage/local";
import { S3Store } from "../lib/storage/s3";
import { setOnVolumeForTests, setStatfsForTests } from "../lib/storage-quota";
import { fakeBucket } from "./helpers/fake-bucket";

const tmps: string[] = [];
after(() => { for (const d of tmps) fs.rmSync(d, { recursive: true, force: true }); });
afterEach(() => { setStorageForTests(null); setStatfsForTests(null); setOnVolumeForTests(null); });

function setup(prefix = "") {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-evict-"));
  tmps.push(root);
  const fake = fakeBucket();
  const store = new S3Store({ bucket: fake.bucket, root, prefix, presign: false });
  const at = (rel: string) => path.join(root, rel);
  const add = async (rel: string, body = "contenu") => { await store.put(at(rel), body); return at(rel); };
  return { root, fake, store, at, add };
}
const ALL = 1e9;
const SERIE = "u/ben/elec/content/series/s1.pdf";

describe("ce qui part, ce qui reste", () => {
  test("une copie identique part du disque, reste au seau, et se relit", async () => {
    const { store, fake, add } = setup("prod/");
    const f = await add(SERIE);
    assert.deepEqual(await store.evictLocalCopies(ALL), { files: 1, bytes: 7, different: 0, busy: false });
    assert.equal(fs.existsSync(f), false);
    assert.ok(fake.objects.has(`prod/${SERIE}`));
    assert.equal((await store.read(f))?.toString(), "contenu");
    assert.equal(await store.usageBytes(path.dirname(f)), 7, "le quota du compte ne bouge pas");
  });

  test("annale, examen, capture, cours historique et base restent", async () => {
    const { store, at, add } = setup();
    const kept = ["u/ben/elec/refs/final.pdf", "u/ben/elec/exams/exam-1.pdf", "u/ben/elec/uploads/c.png", "algo/content/cours/c1.pdf"];
    for (const k of kept) await add(k);
    fs.mkdirSync(at("u/ben/elec/content"), { recursive: true });
    fs.writeFileSync(at("u/ben/elec/content/x.db"), "sqlite");
    assert.equal((await store.evictLocalCopies(ALL)).files, 0);
    for (const k of [...kept, "u/ben/elec/content/x.db"]) assert.ok(fs.existsSync(at(k)), k);
  });

  test("absent du seau, contenu différent de même taille, ou en transit : gardé", async () => {
    const { store, at, add } = setup();
    fs.mkdirSync(at("u/ben/elec/content/series"), { recursive: true });
    fs.writeFileSync(at("u/ben/elec/content/series/jamais-envoye.pdf"), "seul exemplaire");
    fs.writeFileSync(await add("u/ben/elec/content/series/modifie.pdf", "version1"), "version2");
    await store.put(at("u/gratuit/elec/content/series/transit.pdf"), "original", { localOnly: true });
    const r = await store.evictLocalCopies(ALL);
    assert.deepEqual([r.files, r.different], [0, 1]);
    assert.equal(fs.readFileSync(at("u/ben/elec/content/series/modifie.pdf"), "utf8"), "version2");
    assert.ok(fs.existsSync(at("u/ben/elec/content/series/jamais-envoye.pdf")));
    assert.ok(fs.existsSync(at("u/gratuit/elec/content/series/transit.pdf")));
  });

  test("les plus anciennes d'abord, et pas plus que demandé", async () => {
    const { store, add } = setup();
    const old = await add("u/ben/elec/content/series/vieux.pdf", "12345");
    const recent = await add("u/ben/elec/content/series/recent.pdf", "12345");
    fs.utimesSync(old, new Date(2026, 0, 1), new Date(2026, 0, 1));
    assert.equal((await store.evictLocalCopies(5)).files, 1);
    assert.deepEqual([fs.existsSync(old), fs.existsSync(recent)], [false, true]);
  });
});

describe("jamais pendant un job", () => {
  test("éviction lancée pendant withLocalDir : renonce, le fichier et son objet restent", async () => {
    const { store, fake, root, add } = setup();
    const f = await add(SERIE);
    await store.withLocalDir([path.join(root, "u/ben/elec/content")], async () => {
      assert.deepEqual(await store.evictLocalCopies(ALL), { files: 0, bytes: 0, different: 0, busy: true });
      assert.ok(fs.existsSync(f));
    });
    assert.ok(fake.objects.has(SERIE), "l'objet n'a pas été pris pour une suppression du moteur");
    assert.equal(localFilesHeld(root), false, "bail rendu");
    assert.equal((await store.evictLocalCopies(ALL)).files, 1);
  });

  test("après une éviction, un job retrouve ses fichiers et ne supprime rien du seau", async () => {
    const { store, fake, root, add } = setup();
    const f = await add(SERIE);
    await store.evictLocalCopies(ALL);
    await store.withLocalDir([path.join(root, "u/ben/elec/content")], async () => {
      assert.equal(fs.readFileSync(f, "utf8"), "contenu");
    });
    assert.ok(fake.objects.has(SERIE));
  });

  test("job démarré pendant la vérification d'un fichier : l'éviction renonce avant d'effacer", async () => {
    const { store, fake, root, add } = setup();
    const f = await add(SERIE);
    const get = fake.bucket.get.bind(fake.bucket);
    let release = () => {};
    fake.bucket.get = async (k) => { const b = await get(k); release = await holdLocalFiles(root); return b; };
    assert.equal((await store.evictLocalCopies(ALL)).busy, true);
    assert.ok(fs.existsSync(f));
    release();
  });

  test("éviction figée au-delà du délai du verrou, un job a démarré : la copie et l'objet restent", async (t) => {
    const { store, fake, root, add } = setup();
    const f = await add(SERIE);
    const read = fs.readFileSync;
    let release = () => {};
    const seen = await holdLocalFiles(root);
    const leases = fs.readdirSync(os.tmpdir()).filter((d) => d.startsWith("cortex-storage-"))
      .map((d) => path.join(os.tmpdir(), d, "leases")).find((d) => fs.existsSync(d) && fs.readdirSync(d).some((n) => n.startsWith(`${process.pid}-`)))!;
    const name = fs.readdirSync(leases).find((n) => n.startsWith(`${process.pid}-`))!;
    seen();
    t.mock.method(fs, "readFileSync", ((p: fs.PathOrFileDescriptor, ...a: []) => {
      const out = read(p, ...a);
      if (p === f) { fs.writeFileSync(path.join(leases, name), ""); release = () => fs.rmSync(path.join(leases, name), { force: true }); }
      return out;
    }) as typeof fs.readFileSync);
    const r = await store.evictLocalCopies(ALL);
    t.mock.restoreAll();
    release();
    assert.deepEqual([r.files, r.busy], [0, true]);
    assert.ok(fs.existsSync(f) && fake.objects.has(SERIE));
  });

  test("bail : vivant pour ce process, mort pour un PID disparu ou (Linux) réattribué", () => {
    const proc = fs.existsSync("/proc/self/stat");
    assert.equal(leaseAlive("999999999-0-abc"), false);
    if (proc) assert.equal(leaseAlive(`${process.pid}-1-abc`), false);
    else assert.equal(leaseAlive(`${process.pid}-0-abc`), true);
  });

  test("bail rendu même si le job échoue", async () => {
    const { store, root } = setup();
    await assert.rejects(store.withLocalDir([path.join(root, "u/ben/elec/content")], async () => { throw new Error("panne"); }), /panne/);
    assert.equal(localFilesHeld(root), false);
  });

  test("bail d'un AUTRE process : respecté tant qu'il vit, oublié à sa mort", async () => {
    const { store, root, add } = setup();
    const f = await add(SERIE);
    const code = `import("./lib/storage/cache-evict.ts").then(async (m) => { await (m.holdLocalFiles ?? m.default.holdLocalFiles)(process.argv[1]); console.log("ok"); setInterval(() => {}, 1000); });`;
    const child = spawn(process.execPath, ["--import", "tsx", "-e", code, root], { stdio: ["ignore", "pipe", "inherit"] });
    try {
      await once(child.stdout!, "data");
      assert.equal((await store.evictLocalCopies(ALL)).busy, true);
      assert.ok(fs.existsSync(f));
    } finally {
      const exited = once(child, "exit");
      child.kill("SIGKILL");
      await exited;
    }
    assert.equal((await store.evictLocalCopies(ALL)).files, 1);
  });
});

describe("seuil", () => {
  const disk = (freePercent: number) => { setOnVolumeForTests(true); setStatfsForTests(() => ({ free: freePercent * 10, total: 1000 })); };

  test("rien au-dessus de 30 % libres ; en dessous, retour à 40 %", async () => {
    const { store, fake, add } = setup();
    for (let i = 0; i < 5; i++) await add(`u/ben/elec/content/series/s${i}.pdf`, "x".repeat(100));
    setStorageForTests(store);
    disk(30);
    fake.calls.length = 0;
    assert.equal(await sweepLocalCopies(), null);
    assert.equal(fake.calls.length, 0, "aucun appel au seau");
    disk(20);
    assert.equal((await sweepLocalCopies())?.bytes, 200);
  });

  test("seau sans volume : le disque du conteneur ne dit rien du cache, jamais d'éviction", async () => {
    const { store, fake, add } = setup();
    await add(SERIE, "copie");
    setStorageForTests(store);
    disk(1);
    setOnVolumeForTests(false);
    fake.calls.length = 0;
    assert.equal(await sweepLocalCopies(), null);
    assert.equal(fake.calls.length, 0);
  });

  test("disque seul (sans seau) : jamais d'éviction", async () => {
    const { root, at } = setup();
    const store = new LocalFsStore(root);
    await store.put(at(SERIE), "seul exemplaire");
    setStorageForTests(store);
    disk(1);
    assert.equal(await sweepLocalCopies(), null);
    assert.ok(fs.existsSync(at(SERIE)));
  });

  test("STORAGE_CACHE_MIN_FREE_PERCENT : défaut 30, 0 coupe, illisible → défaut", () => {
    const v = (s?: string) => cacheMinFreePercent({ STORAGE_CACHE_MIN_FREE_PERCENT: s });
    assert.deepEqual([v(), v("0"), v("15"), v("abc"), v("-3"), v("100")], [30, null, 15, 30, 30, 30]);
  });
});
