/**
 * RAPPORT D'AVANT RETRAIT DU VOLUME (storage:migrate -- --avant-retrait, lib/storage/retrait) : chaque
 * fichier du disque est classé ; seule une vraie perte le fait échouer ; un fichier supprimé dans l'app n'en
 * est pas une. Rien n'est écrit : disque, seau et base identiques après. Postgres : PGlite.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

process.env.DB_DRIVER = "postgres";
process.env.DATABASE_URL = "pglite://memory";
const env = process.env as Record<string, string | undefined>;

import { runWithCourse } from "../db/client";
import { runWithUser, userSlug } from "../db/context";
import { q } from "../db/q";
import { reportBeforeDetach, type Line } from "../lib/storage/retrait";
import { readReferences, verdictOf } from "../lib/storage/references";
import { S3Store } from "../lib/storage/s3";
import { fakeBucket } from "./helpers/fake-bucket";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-retrait-"));
const image = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-retrait-image-"));
const ME = `u/${userSlug("alice")}/reseaux`;

before(async () => {
  delete env.CORTEX_USER;
  const { ensureCoursesLoaded, reloadCourses } = await import("../lib/courses");
  await ensureCoursesLoaded();
  const { insertCourse } = await import("../db/courses-store");
  await insertCourse({
    id: "reseaux", owner_user_id: "alice", name: "Réseaux", short: "R", code: null, exam_name: "R", exam_kind: "Final", university: null,
    university_lines: "[]", faculty: null, teachers: "[]", language: "fr", profile_id: null, duration_min: 120, exam_date: null,
    db_file: null, refs_rel: null, exams_rel: null, uploads_rel: null, content_rel: null, created_at: "2026-09-01 00:00:00",
  });
  await reloadCourses();
  await runWithUser("alice", () => runWithCourse("reseaux", async () => {
    for (const p of ["refs/final.pdf", "lectures/cours-1.pdf", "refs/sur-ordi.pdf"]) await q.insert(`INSERT INTO sources (type, title, path, recency_weight) VALUES (?,?,?,?)`, "final", p, p, 1);
    await q.insert(`INSERT INTO exams (id, html_path) VALUES (?,?)`, 3, "exam-3.pdf");
    // Rapport d'ingestion : un scan sans texte n'a pas de source, l'app le liste quand même.
    await q.insert(`INSERT INTO jobs (type, target, report_json) VALUES (?,?,?)`, "ingest", null, JSON.stringify({ files: [{ path: "refs/scan.pdf", status: "no_text", items: 0 }] }));
    await q.insert(`INSERT INTO jobs (type, target) VALUES (?,?)`, "check", JSON.stringify({ image: "uploads/copie-7.png" }));
    const { recordLocal } = await import("../lib/originals/registry");
    await recordLocal({ path: "refs/sur-ordi.pdf", name: "x", sha256: "0", size: 1, origin: "upload" });
  }));
});
after(async () => {
  const { closePostgres } = await import("../db/driver-postgres");
  await closePostgres();
  for (const k of ["DB_DRIVER", "DATABASE_URL"]) delete env[k];
  for (const d of [root, image]) fs.rmSync(d, { recursive: true, force: true });
});

function write(rel: string, body: string, base = root): void {
  const f = path.join(base, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, body);
}
const rels = (ls: Line[]) => ls.map((l) => l.rel).sort();
/** Photo du disque : chemins, contenus et dates. */
const snapshot = () => (fs.readdirSync(root, { recursive: true }) as string[]).sort().map((r) => {
  const s = fs.lstatSync(path.join(root, r));
  return `${r} ${s.mtimeMs} ${s.isFile() ? fs.readFileSync(path.join(root, r), "utf8") : ""}`;
});

test("chaque fichier est classé, une ligne citée par la base est une perte, un fichier supprimé non, et rien n'est écrit", async () => {
  const fake = fakeBucket();
  const store = new S3Store({ bucket: fake.bucket, root, prefix: "", presign: true, sharedTransit: true });
  await store.put(path.join(root, ME, "exams/exam-1.pdf"), "%PDF-1"); // dans le seau
  write(`${ME}/refs/final.pdf`, "%PDF"); // cité, jamais envoyé
  write(`${ME}/content/lectures/cours-1.pdf`, "%PDF"); // idem, support
  write(`${ME}/refs/retiree.pdf`, "%PDF"); // plus cité : ne prouve pas une suppression
  write(`${ME}/uploads/photo.png`, "png"); // idem
  write(`${ME}/refs/scan.pdf`, "%PDF"); // illisible, listé par le rapport d'ingestion
  write(`${ME}/uploads/copie-7.png`, "png"); // nommée par un job
  write(`${ME}/exams/exam-1-corrige.pdf`, "%PDF"); // l'examen 3 existe, le 1 plus : supprimé
  write(`${ME}/refs/sur-ordi.pdf`, "%PDF"); // resté sur l'ordinateur : son absence est voulue
  write(`${ME}/exams/exam-3-corrige.pdf`, "%PDF"); // examen 3 en base
  write(`${ME}/exams/exam-8.pdf`, "%PDF"); // plus grand que tous les numéros : pas une preuve
  write(`${ME}/refs/figref/courbe.png`, "png"); // la base ne le nommerait pas : dans le doute, perte
  write("u/quelqun_00000000/parti/refs/x.pdf", "%PDF"); // aucun cours en base
  await store.put(path.join(root, ME, "exams/revision.json"), "{}");
  write(`${ME}/exams/revision.json`, '{"v":2}'); // modifié ici depuis
  const later = new Date(Date.now() + 5000);
  fs.utimesSync(path.join(root, ME, "exams/revision.json"), later, later);
  await store.put(path.join(root, ME, "exams/vieux.json"), "copie");
  fake.objects.get(`${ME}/exams/vieux.json`)!.body = Buffer.from("remplacé ailleurs");
  await store.put(path.join(root, ME, "refs/transit-ok.pdf"), "%PDF", { localOnly: true });
  await new S3Store({ bucket: fake.bucket, root, prefix: "", presign: true }).put(path.join(root, ME, "refs/transit-disque.pdf"), "%PDF", { localOnly: true });
  for (const f of [".page-cache/u/x-1.png", ".export-tmp/x/a.json", ".cortex-volume-initialise", ".seed-done-cs-202", "auth.db", "auth.db-wal", "backups/b/data.tar.gz", "inconnu.bin"]) write(f, "x");
  write("refs/livre.pdf", "%PDF-image");
  write("refs/livre.pdf", "%PDF-image", image);
  fs.symlinkSync("/etc/hosts", path.join(root, "lien"));

  const disk = snapshot();
  const objects = [...fake.objects].map(([k, v]) => `${k} ${v.at.getTime()}`);
  fake.calls.length = 0;
  const references = await readReferences();
  const r = await reportBeforeDetach({ bucket: fake.bucket, root, prefix: "", references, sqliteInUse: false, shippedDir: image, log: () => {} });

  assert.deepEqual(rels(r.lost), [
    "lien", `${ME}/content/lectures/cours-1.pdf`, `${ME}/exams/exam-3-corrige.pdf`, `${ME}/exams/revision.json`,
    `${ME}/refs/final.pdf`, `${ME}/refs/scan.pdf`, `${ME}/refs/transit-disque.pdf`, `${ME}/uploads/copie-7.png`,
  ].sort());
  assert.deepEqual(rels(r.unclear), [
    "inconnu.bin", `${ME}/exams/exam-8.pdf`, `${ME}/refs/figref/courbe.png`, `${ME}/refs/retiree.pdf`, `${ME}/uploads/photo.png`,
    "u/quelqun_00000000/parti/refs/x.pdf",
  ].sort());
  assert.match(r.lost.find((l) => l.rel.endsWith("refs/final.pdf"))!.why, /cité par sources/);
  assert.deepEqual(rels(r.dropped), [`${ME}/exams/exam-1-corrige.pdf`, `${ME}/refs/sur-ordi.pdf`]);
  assert.deepEqual(rels(r.outdated), [`${ME}/exams/vieux.json`]);
  assert.deepEqual(rels(r.transit), [`${ME}/refs/transit-ok.pdf`]);
  assert.deepEqual(rels(r.shipped), ["refs/livre.pdf"]);
  assert.deepEqual(rels(r.sqlite), ["auth.db", "auth.db-wal"]);
  assert.deepEqual(rels(r.backups), ["backups/b/data.tar.gz"]);
  assert.equal(r.cache.length, 2);
  assert.equal(r.same, 1);
  const classified = r.same + [r.lost, r.unclear, r.dropped, r.outdated, r.transit, r.shipped, r.cache, r.markers, r.sqlite, r.backups].reduce((n, l) => n + l.length, 0);
  assert.equal(classified, r.files, "aucun fichier passé sous silence");

  assert.deepEqual(snapshot(), disk);
  assert.deepEqual([...fake.objects].map(([k, v]) => `${k} ${v.at.getTime()}`), objects);
  assert.deepEqual(fake.calls.filter((c) => !/^(list|stream) /.test(c)), []);
});

test("sans base lisible, tout fichier absent du seau est une perte ; SQLite utilisée aussi", async () => {
  assert.equal(verdictOf(`${ME}/refs/retiree.pdf`, null).state, "unknown");
  const alone = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-retrait-seul-"));
  try {
    write("cortex.db", "x", alone);
    const r = await reportBeforeDetach({ bucket: fakeBucket().bucket, root: alone, prefix: "", references: null, sqliteInUse: true, log: () => {} });
    assert.deepEqual(rels(r.lost), ["cortex.db"]);
  } finally { fs.rmSync(alone, { recursive: true, force: true }); }
});

/** Un S3 minuscule : ListObjectsV2 vide, PUT conditionnel, DELETE. `mode` : ce qu'il fait d'If-None-Match. */
async function tinyS3(mode: "honore" | "ignore" | "501") {
  const seen: string[] = [];
  const keys = new Set<string>();
  const server = http.createServer((req, res) => {
    const cond = req.headers["if-none-match"];
    seen.push(`${req.method} ${cond ?? "-"}`);
    req.resume();
    req.on("end", () => {
      if (req.method === "PUT") {
        const error = (status: number, code: string) => { res.writeHead(status, { "content-type": "application/xml" }); res.end(`<Error><Code>${code}</Code></Error>`); };
        if (cond && mode === "501") return error(501, "NotImplemented");
        if (cond && mode === "honore" && keys.has(req.url!)) return error(412, "PreconditionFailed");
        keys.add(req.url!);
        return res.end();
      }
      res.writeHead(200, { "content-type": "application/xml" });
      res.end(req.method === "GET" ? "<ListBucketResult><IsTruncated>false</IsTruncated></ListBucketResult>" : "<DeleteResult/>");
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { seen, endpoint: `http://127.0.0.1:${(server.address() as { port: number }).port}`, close: () => new Promise((r) => { server.closeAllConnections(); server.close(r); }) };
}

test("vrai SDK : If-None-Match envoyé, 412 reconnu, et un seau qui répond 501 reçoit une écriture simple", async () => {
  const { isTaken, sdkBucket } = await import("../lib/storage/bucket");
  for (const mode of ["honore", "501"] as const) {
    const s3 = await tinyS3(mode);
    try {
      const b = sdkBucket({ endpoint: s3.endpoint, bucket: "b", accessKeyId: "k", secretAccessKey: "s", region: "auto", forcePathStyle: true });
      await b.put("x", Buffer.from("1"), "text/plain", { ifAbsent: true });
      const second = await b.put("x", Buffer.from("2"), "text/plain", { ifAbsent: true }).then(() => null, (e) => e);
      assert.equal(!!second && isTaken(second), mode === "honore");
      assert.equal(s3.seen[0], "PUT *");
      if (mode === "501") assert.ok(s3.seen.includes("PUT -"));
      s3.seen.length = 0;
      await b.put("y", Buffer.from("1"));
      assert.deepEqual(s3.seen, ["PUT -"], "sans ifAbsent, aucun en-tête de plus");
    } finally { await s3.close(); }
  }
});

test("script : --avant-retrait sort en 1 sur une perte, 0 sinon ; --sonde dit ce que fait le seau", async () => {
  // Dossier vide : rien à perdre ; puis un fichier que la base ne connaît pas.
  const data = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-retrait-cli-"));
  const run = (endpoint: string, flag: string) => new Promise<{ code: number | null; out: string }>((resolve) => {
    const p = spawn(process.execPath, ["--import", "tsx", "scripts/storage-migrate.ts", flag], {
      env: { ...process.env, CORTEX_DATA_DIR: data, STORAGE_S3_BUCKET: "b", STORAGE_S3_ENDPOINT: endpoint, STORAGE_S3_ACCESS_KEY_ID: "k", STORAGE_S3_SECRET_ACCESS_KEY: "s", STORAGE_S3_PATH_STYLE: "1", RAILWAY_ENVIRONMENT_NAME: "" },
    });
    let out = "";
    for (const s of [p.stdout, p.stderr]) s.on("data", (d) => { out += d; });
    p.on("close", (code) => resolve({ code, out }));
  });
  const ok = await tinyS3("honore");
  const deaf = await tinyS3("ignore");
  try {
    const empty = await run(ok.endpoint, "--avant-retrait");
    assert.equal(empty.code, 0, empty.out);
    assert.match(empty.out, /rien ne serait perdu/);
    write("u/a/b/refs/x.pdf", "%PDF", data);
    const lossy = await run(ok.endpoint, "--avant-retrait");
    assert.equal(lossy.code, 1, lossy.out);
    assert.match(lossy.out, /À VÉRIFIER .*: 1/);
    assert.match(lossy.out, /u\/a\/b\/refs\/x\.pdf/);
    assert.deepEqual(ok.seen.filter((s) => !s.startsWith("GET")), [], "le rapport ne fait que lire le seau");
    assert.deepEqual(fs.readdirSync(data), ["u"], "ni le disque");
    assert.equal((await run(ok.endpoint, "--sonde")).code, 0);
    assert.equal((await run(deaf.endpoint, "--sonde")).code, 1);
  } finally {
    await ok.close();
    await deaf.close();
    fs.rmSync(data, { recursive: true, force: true });
  }
});
