/**
 * DEUX CONTENEURS SANS VOLUME (déploiement chevauché) : deux disques, un seul seau.
 *  - transit partagé (STORAGE_TRANSIT=bucket) : l'original d'un compte gratuit reçu par l'un est lu par
 *    l'autre, part du seau dès qu'il est réglé, n'est ni sauvegardé ni rangé comme un fichier gardé ;
 *  - réglage absent : rien de tout cela, mêmes appels au seau et mêmes fichiers qu'avant ;
 *  - une copie locale d'un objet supprimé ailleurs ne réapparaît pas ; un fichier pas encore envoyé, si ;
 *  - un même nom réclamé par deux conteneurs n'est donné qu'à un seul.
 */
import assert from "node:assert/strict";
import { after, describe, test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { S3Store } from "../lib/storage/s3";
import { fakeBucket } from "./helpers/fake-bucket";

const tmps: string[] = [];
function mkTmp(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-partage-"));
  tmps.push(d);
  return d;
}
after(() => { for (const d of tmps) fs.rmSync(d, { recursive: true, force: true }); });

function two(opts: { sharedTransit?: boolean; prefix?: string; conditional?: boolean } = {}) {
  const fake = fakeBucket(undefined, { conditional: opts.conditional });
  const box = () => {
    const root = mkTmp();
    const store = new S3Store({ bucket: fake.bucket, root, prefix: opts.prefix ?? "", presign: true, sharedTransit: opts.sharedTransit ?? true });
    return { root, store, at: (rel: string) => path.join(root, rel) };
  };
  return { fake, a: box(), b: box() };
}
const REF = "u/ana/ml/refs/final-2024.pdf";
const keys = (f: ReturnType<typeof fakeBucket>) => [...f.objects.keys()].sort();
const nav = () => new Request("http://cortex.test/f", { headers: { "sec-fetch-dest": "document" } });

describe("transit partagé par le seau", () => {
  test("reçu par l'un, lu par l'autre : lecture, listage, diffusion, job ; sous _transit/ seulement", async () => {
    const { fake, a, b } = two({ prefix: "prod/" });
    assert.equal(await a.store.put(a.at(REF), "%PDF-gratuit", { exclusive: true, localOnly: true }), true);
    assert.deepEqual(keys(fake), [`prod/_transit/${REF}`]);
    assert.equal((await b.store.read(b.at(REF)))?.toString(), "%PDF-gratuit");
    assert.equal((await b.store.stat(b.at(REF)))?.size, 12);
    assert.deepEqual((await b.store.list(b.at("u/ana/ml"))).map((f) => f.path), [b.at(REF)]);
    const res = await b.store.serve(b.at(REF), nav(), { contentType: "application/pdf", headers: {} });
    assert.equal(res?.status, 200, "relayé : jamais d'URL présignée qui survivrait à la suppression");
    assert.equal(await res!.text(), "%PDF-gratuit");
    await b.store.withLocalDir([b.at("u/ana/ml")], async () => {
      assert.equal(fs.readFileSync(b.at(REF), "utf8"), "%PDF-gratuit", "le moteur le trouve sur son disque");
      fs.mkdirSync(b.at("u/ana/ml/exams"), { recursive: true });
      fs.writeFileSync(b.at("u/ana/ml/exams/exam-1.pdf"), "%PDF-exam");
    });
    assert.deepEqual(keys(fake), [`prod/_transit/${REF}`, "prod/u/ana/ml/exams/exam-1.pdf"], "le job n'en fait pas un fichier gardé");
  });

  test("réglé par l'un : parti du seau, et l'autre ne le ressert ni ne le relit", async () => {
    const { fake, a, b } = two();
    const EXAM = "u/ana/ml/exams/exam-1.pdf";
    await a.store.put(a.at(EXAM), "%PDF");
    await a.store.put(a.at(REF), "%PDF", { localOnly: true });
    await b.store.withLocalDir([b.at("u/ana/ml")], async () => { await b.store.remove(b.at(REF)); });
    assert.deepEqual(keys(fake), [EXAM]);
    assert.equal(fs.existsSync(a.at(REF)), true, "la copie de A est encore sur son disque");
    assert.equal(await a.store.read(a.at(REF)), null);
    assert.equal(await a.store.stat(a.at(REF)), null);
    assert.deepEqual((await a.store.list(a.at("u/ana"))).map((f) => f.path), [a.at(EXAM)]);
    assert.equal(await a.store.serve(a.at(REF), nav(), { contentType: "application/pdf", headers: {} }), null);
    await a.store.withLocalDir([a.at("u/ana/ml")], async () => assert.equal(fs.existsSync(a.at(REF)), false));
    assert.deepEqual(keys(fake), [EXAM], "et ne le renvoie pas");
    assert.equal(await a.store.put(a.at(REF), "%PDF-2", { exclusive: true, localOnly: true }), true, "le nom est de nouveau libre");
  });

  test("devenu Premium : le fichier passe sous sa clé et quitte _transit/ ; l'autre conteneur le suit", async () => {
    const { fake, a, b } = two();
    await a.store.put(a.at(REF), "%PDF", { localOnly: true });
    await b.store.put(b.at(REF), (await b.store.read(b.at(REF)))!);
    assert.deepEqual(keys(fake), [REF]);
    await a.store.withLocalDir([a.at("u/ana/ml")], async () => { fs.appendFileSync(a.at(REF), "-v2"); });
    assert.equal(fake.objects.get(REF)?.body.toString(), "%PDF-v2", "plus de repère de transit chez A : sa modification part au seau");
  });

  test("supprimer un compte ou un cours efface aussi ses originaux en transit, sans toucher au voisin", async () => {
    const { fake, a, b } = two();
    await a.store.put(a.at(REF), "%PDF", { localOnly: true });
    await a.store.put(a.at("u/ana/ml/exams/exam-1.pdf"), "%PDF");
    await a.store.put(a.at("u/ana/ml2/refs/x.pdf"), "%PDF", { localOnly: true });
    await b.store.remove(b.at("u/ana/ml"));
    assert.deepEqual(keys(fake), ["_transit/u/ana/ml2/refs/x.pdf"]);
    await b.store.remove(b.at("u/ana"));
    assert.deepEqual(keys(fake), []);
  });

  test("reçu par l'autre pendant une ingestion : refreshLocal l'amène, le job ne l'envoie pas", async () => {
    const { fake, a, b } = two();
    await b.store.withLocalDir([b.at("u/ana/ml")], async () => {
      await a.store.put(a.at(REF), "%PDF-tard", { localOnly: true });
      assert.equal(fs.existsSync(b.at(REF)), false);
      await b.store.refreshLocal([b.at(REF)]);
      assert.equal(fs.readFileSync(b.at(REF), "utf8"), "%PDF-tard");
    });
    assert.deepEqual(keys(fake), [`_transit/${REF}`]);
  });

  test("remplacé par l'un : la date vue par l'autre n'est jamais antérieure à l'écriture", async () => {
    const { a, b } = two();
    await a.store.put(a.at(REF), "%PDF-v1", { localOnly: true });
    const before = Date.now();
    await a.store.put(a.at(REF), "%PDF-v2-longue", { localOnly: true });
    // settleOriginals : « lu avant l'écriture » ne doit pas passer pour « lu après ».
    assert.ok((await b.store.stat(b.at(REF)))!.mtimeMs >= before);
    assert.ok((await a.store.stat(a.at(REF)))!.mtimeMs >= Math.floor(before) - 1);
    await b.store.refreshLocal([b.at("u/ana/ml")]);
    assert.ok((await b.store.stat(b.at(REF)))!.mtimeMs >= before);
  });

  test("activé sur un disque qui a déjà du transit : l'original pas encore dans le seau reste lisible", async () => {
    const fake = fakeBucket();
    const root = mkTmp();
    const make = (sharedTransit: boolean) => new S3Store({ bucket: fake.bucket, root, prefix: "", presign: true, sharedTransit });
    const f = path.join(root, REF);
    await make(false).put(f, "%PDF-avant", { localOnly: true });
    const on = make(true);
    assert.equal((await on.read(f))?.toString(), "%PDF-avant");
    await on.withLocalDir([path.join(root, "u/ana/ml")], async () => assert.equal(fs.existsSync(f), true));
    assert.equal(await on.put(f, "autre", { exclusive: true, localOnly: true }), false);
    // Et coupé après coup : ce que ce disque a en transit reste lisible.
    await on.put(f, "%PDF-apres", { localOnly: true });
    assert.equal((await make(false).read(f))?.toString(), "%PDF-apres");
  });

  test("la sauvegarde hors site ne copie jamais le transit", async () => {
    const { snapshotObjects } = await import("../lib/backup-objects");
    const { fake, a } = two({ prefix: "prod/" });
    await a.store.put(a.at(REF), "%PDF-gratuit", { localOnly: true });
    await a.store.put(a.at("u/ben/ml/refs/x.pdf"), "%PDF-garde");
    const dest = fakeBucket();
    const cfg = { prefix: "bk/" } as Parameters<typeof snapshotObjects>[0]["cfg"];
    const r = await snapshotObjects({ source: fake.bucket, sourcePrefix: "prod/", store: dest.bucket, cfg, log: () => {} });
    assert.deepEqual(r.index.objects.map((o) => o.key), ["u/ben/ml/refs/x.pdf"]);
    assert.equal(dest.objects.size, 1);
  });
});

test("réglage absent : l'original gratuit reste sur ce disque, le seau reçoit exactement les mêmes appels", async () => {
  const { transitInBucket } = await import("../lib/storage/transit");
  assert.equal(transitInBucket({}), false);
  assert.equal(transitInBucket({ STORAGE_TRANSIT: "disk" }), false);
  assert.equal(transitInBucket({ STORAGE_TRANSIT: "bucket" }), true);
  const { fake, a, b } = two({ sharedTransit: false });
  await a.store.put(a.at(REF), "%PDF", { exclusive: true, localOnly: true });
  await a.store.read(a.at(REF));
  await a.store.stat(a.at(REF));
  await a.store.withLocalDir([a.at("u/ana/ml")], async () => {});
  await a.store.refreshLocal([a.at("u/ana/ml")]);
  assert.equal(await b.store.read(b.at(REF)), null, "l'autre conteneur ne le voit pas : le comportement d'aujourd'hui");
  await a.store.remove(a.at(REF));
  await a.store.put(a.at("u/ana/ml/x.md"), "v1");
  assert.deepEqual(fake.calls, [
    `head ${REF}`, `get ${REF}`, `head ${REF}`, "list u/ana/ml", `get ${REF}`, `list ${REF}`, "put u/ana/ml/x.md",
  ]);
  assert.equal(fs.existsSync(a.at(".synced")), false, "aucun repère de copie");
});

for (const sharedTransit of [false, true]) {
  describe(`copies périmées et noms disputés (transit ${sharedTransit ? "partagé" : "local"})`, () => {
    const F = "u/ben/ml/refs/annale.pdf";

    if (sharedTransit) test("supprimé par l'autre conteneur : ne réapparaît ni en lecture, ni en liste, ni dans un job", async () => {
      const { fake, a, b } = two({ sharedTransit });
      await a.store.put(a.at("u/ben/ml/refs/autre.pdf"), "%PDF");
      await a.store.put(a.at(F), "%PDF");
      await b.store.withLocalDir([b.at("u/ben/ml")], async () => {});
      assert.equal(fs.existsSync(b.at(F)), true);
      await a.store.remove(a.at(F));
      assert.equal(await b.store.read(b.at(F)), null);
      assert.equal(await b.store.stat(b.at(F)), null);
      assert.deepEqual((await b.store.list(b.at("u/ben"))).map((f) => path.basename(f.path)), ["autre.pdf"]);
      assert.equal(await b.store.usageBytes(b.at("u/ben")), 4);
      assert.equal(await b.store.serve(b.at(F), nav(), { contentType: "application/pdf", headers: {} }), null);
      await b.store.withLocalDir([b.at("u/ben/ml")], async () => assert.equal(fs.existsSync(b.at(F)), false, "l'ingestion ne le relit pas"));
      assert.equal(fake.objects.size, 1);
    });

    test("un fichier écrit ici et pas encore envoyé reste lu, même s'il était une copie", async () => {
      const { a, b } = two({ sharedTransit });
      await a.store.put(a.at(F), "%PDF");
      await a.store.remove(a.at(F));
      await b.store.put(b.at(F), "%PDF-b");
      fs.writeFileSync(b.at(F), "%PDF-b-modifié");
      await a.store.remove(a.at(F));
      assert.equal((await b.store.read(b.at(F)))?.toString(), "%PDF-b-modifié");
      await b.store.withLocalDir([b.at("u/ben/ml")], async () => assert.equal(fs.existsSync(b.at(F)), true));
    });

    if (sharedTransit) test("remplacé ailleurs dans la même seconde par une autre taille : la copie est rafraîchie", async () => {
      const { a, b } = two({ sharedTransit });
      await a.store.put(a.at(F), "v1");
      await b.store.put(b.at(F), "v2-plus-longue");
      await a.store.withLocalDir([a.at(F)], async () => assert.equal(fs.readFileSync(a.at(F), "utf8"), "v2-plus-longue"));
    });

    test("même nom réclamé par deux conteneurs à la fois : un seul l'obtient, rien n'est écrasé", async () => {
      const opts: { localOnly?: boolean }[] = sharedTransit ? [{}, { localOnly: true }] : [{}];
      for (const o of opts) {
        const { fake, a, b } = two({ sharedTransit });
        // Les deux « le nom est-il libre ? » passent avant le premier envoi.
        const head = fake.bucket.head.bind(fake.bucket);
        let waiting: (() => void)[] = [];
        fake.bucket.head = async (k) => {
          const r = await head(k);
          await new Promise<void>((go) => { waiting.push(go); if (waiting.length === 2) { waiting.forEach((w) => w()); waiting = []; } });
          return r;
        };
        const won = await Promise.all([
          a.store.put(a.at(F), "de A", { exclusive: true, ...o }),
          b.store.put(b.at(F), "de B", { exclusive: true, ...o }),
        ]);
        assert.deepEqual([...won].sort(), [false, true]);
        fake.bucket.head = head;
        const kept = won[0] ? "de A" : "de B";
        assert.equal((await a.store.read(a.at(F)))?.toString(), kept);
        assert.equal((await b.store.read(b.at(F)))?.toString(), kept);
      }
    });

    test("seau qui ignore If-None-Match : un nom déjà pris est quand même refusé", async () => {
      const { a, b } = two({ sharedTransit, conditional: false });
      assert.equal(await a.store.put(a.at(F), "v1", { exclusive: true }), true);
      assert.equal(await b.store.put(b.at(F), "v2", { exclusive: true }), false);
      assert.equal(await b.store.put(b.at(F), "v2", { exclusive: true, localOnly: true }), false);
    });
  });
}

/** Revue adverse du 27/12/2026 : aucun chemin ne doit effacer une copie unique. */
describe("jamais la seule copie", () => {
  const COURSE = "u/ben/ml";
  const files = Array.from({ length: 12 }, (_, i) => `${COURSE}/refs/annale-${i}.pdf`);
  const quietly = async (fn: () => Promise<void>) => {
    const said: string[] = [];
    const real = console.error;
    console.error = (...a: unknown[]) => { said.push(a.join(" ")); };
    try { await fn(); } finally { console.error = real; }
    return said;
  };

  for (const sharedTransit of [false, true]) {
    test(`I1 : seau vidé, ou préfixe changé (transit ${sharedTransit ? "partagé" : "local"}) : rien n'est effacé du disque`, async () => {
      for (const breakage of ["vidé", "préfixe", "presque vidé"]) {
        const { fake, a } = two({ sharedTransit });
        for (const f of files) await a.store.put(a.at(f), "%PDF");
        // Copies repérées, comme après `--verify --reperer` ou un passage avec le réglage actif.
        const { markSynced } = await import("../lib/storage/synced");
        for (const f of files) markSynced(a.root, a.at(f));
        if (breakage === "vidé") fake.objects.clear();
        if (breakage === "presque vidé") for (const f of files.slice(4)) fake.objects.delete(f);
        const store = new S3Store({ bucket: fake.bucket, root: a.root, prefix: breakage === "préfixe" ? "autre/" : "", presign: true, sharedTransit });
        const said = await quietly(async () => {
          await store.withLocalDir([a.at(`${COURSE}/refs`), a.at(COURSE)], async () => {
            for (const f of files) assert.equal(fs.readFileSync(a.at(f), "utf8"), "%PDF", breakage);
          });
          await store.list(a.at(COURSE));
          await store.put(a.at(files[11]), "autre", { exclusive: true, localOnly: true });
          await store.put(a.at(files[11]), "autre", { exclusive: true });
        });
        for (const f of files) assert.equal(fs.readFileSync(a.at(f), "utf8"), "%PDF", breakage);
        if (sharedTransit) assert.match(said.join("\n"), /Rien n'est effacé/);
        else assert.equal((await store.read(a.at(files[11])))?.toString(), "%PDF", "lu sur le disque, comme avant");
      }
    });
  }

  test("I2 : réécrit pendant les vérifications du seau, le fichier reste ; de même pendant un téléchargement", async () => {
    const { fake, a, b } = two();
    for (const f of files) await a.store.put(a.at(f), "%PDF");
    fake.objects.delete(files[0]);
    const head = fake.bucket.head.bind(fake.bucket);
    fake.bucket.head = async (k) => { const r = await head(k); if (k.endsWith("annale-0.pdf")) fs.writeFileSync(a.at(files[0]), "NEUF"); return r; };
    await a.store.withLocalDir([a.at(COURSE)], async () => assert.equal(fs.readFileSync(a.at(files[0]), "utf8"), "NEUF"));
    fake.bucket.head = head;
    assert.equal(fake.objects.has(files[0]), false);

    await b.store.withLocalDir([b.at(COURSE)], async () => {});
    fake.objects.get(files[1])!.at = new Date(Date.now() + 60_000);
    const stream = fake.bucket.stream.bind(fake.bucket);
    fake.bucket.stream = async (k, r) => { if (k === files[1]) fs.writeFileSync(b.at(files[1]), "écrit ici"); return stream(k, r); };
    await b.store.withLocalDir([b.at(COURSE)], async () => assert.equal(fs.readFileSync(b.at(files[1]), "utf8"), "écrit ici"));
  });

  test("I3 : envoi abouti dont la réponse s'est perdue (le SDK le rejoue, 412) : c'est le nôtre", async () => {
    for (const localOnly of [false, true]) {
      const { fake, a, b } = two();
      const put = fake.bucket.put.bind(fake.bucket);
      fake.bucket.put = async (k, body, type, opts) => { await put(k, body, type); if (opts?.ifAbsent) await put(k, body, type, opts); };
      assert.equal(await a.store.put(a.at(REF), "%PDF", { exclusive: true, localOnly }), true);
      assert.equal(fs.readFileSync(a.at(REF), "utf8"), "%PDF");
      // Pris par un autre contenu entre-temps : toujours refusé, et rien n'est écrasé.
      fake.bucket.put = async (k, body, type, opts) => { await put(k, Buffer.from("d'un autre"), type); await put(k, body, type, opts); };
      const other = "u/ana/ml/refs/autre.pdf";
      assert.equal(await b.store.put(b.at(other), "%PDF", { exclusive: true, localOnly }), false);
      assert.equal((await b.store.read(b.at(other)))?.toString(), "d'un autre");
    }
  });

  test("fin de job : un fichier effacé par le moteur mais remplacé ailleurs depuis reste dans le seau", async () => {
    const { fake, a, b } = two();
    for (const f of files) await a.store.put(a.at(f), "%PDF");
    await b.store.withLocalDir([b.at(COURSE)], async () => {
      await a.store.put(a.at(files[0]), "%PDF-v2");
      for (const f of files.slice(0, 2)) fs.unlinkSync(b.at(f));
    });
    assert.equal(fake.objects.get(files[0])?.body.toString(), "%PDF-v2");
    assert.equal(fake.objects.has(files[1]), false, "l'effacement du moteur est propagé");
  });
});
