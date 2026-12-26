/**
 * `cortex push` DE BOUT EN BOUT, côté serveur : les vraies routes /api/push/, un vrai jeton, un dossier de cours
 * fictif. Base : un vrai Postgres quand CORTEX_TEST_PG_URL est posée (base dédiée créée puis supprimée, comme
 * mcp-comparch-e2e ; c'est le cas de `npm run ci:local`), PGlite en mémoire sinon. Aucun modèle n'est appelé.
 *
 *   1. un PDF de 14 Mo coupé au milieu puis repris : l'original rangé est le même, octet pour octet ;
 *   2. second plan ⇒ inchangé ; fichier modifié ⇒ il remplace l'ancien, sans toucher à ce que l'app a déposé ;
 *   3. une seule indexation par lot, même si le client disparaît avant la fin ;
 *   4. jeton ou envoi d'un autre compte, cours d'un autre compte : refusés.
 */
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { corruptPdf, textPdf } from "./helpers/pdf";
import { fact, pushClient, sha, tokenOf } from "./helpers/push";

const PG_BASE = process.env.CORTEX_TEST_PG_URL ?? "";
const pgBaseDb = (() => { try { return new URL(PG_BASE).pathname.replace(/^\//, ""); } catch { return ""; } })();
const REAL_PG = !!PG_BASE && /test/i.test(pgBaseDb);
const DB = `cortextest_push_${process.pid}`;
const DB_URL = REAL_PG ? (() => { const u = new URL(PG_BASE); u.pathname = `/${DB}`; return u.toString(); })() : "pglite://memory";
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-push-e2e-"));
const ENV: Record<string, string> = { PUSH_ENABLED: "1", CORTEX_DATA_DIR: DATA_DIR, DB_DRIVER: "postgres", DATABASE_URL: DB_URL };
Object.assign(process.env, ENV);

const ANA = "usr_ana_push_e2e";
const LEO = "usr_leo_push_e2e";
const ingests: number[] = [];
let course = "";
let ana: ReturnType<typeof pushClient>;
let leo: ReturnType<typeof pushClient>;

async function admin(fn: (sql: import("postgres").Sql) => Promise<unknown>): Promise<void> {
  const postgres = (await import("postgres")).default;
  const sql = postgres(PG_BASE, { max: 1, onnotice: () => {} });
  try { await fn(sql); } finally { await sql.end(); }
}
async function inCourse<T>(fn: () => Promise<T>): Promise<T> {
  const { runWithUser } = await import("../db/context");
  const { runWithCourse } = await import("../db/client");
  return runWithUser(ANA, () => runWithCourse(course, fn));
}
/** Fichiers du cours sur le disque : chemin du cours → octets. */
async function onDisk(): Promise<Map<string, Buffer>> {
  return inCourse(async () => {
    const { coursePaths } = await import("../lib/courses");
    const { coursePathOf } = await import("../lib/originals/intake");
    const { refsDir, contentRoot } = coursePaths(course);
    const out = new Map<string, Buffer>();
    for (const dir of [refsDir, contentRoot]) {
      if (!fs.existsSync(dir)) continue;
      for (const f of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
        if (f.isFile()) { const abs = path.join(f.parentPath, f.name); out.set(coursePathOf(course, abs)!, fs.readFileSync(abs)); }
      }
    }
    return out;
  });
}
const count = async (sql: string, ...args: string[]) => { const { authGet } = await import("../db/auth-store"); return Number((await authGet<{ n: number }>(sql, ...args))?.n ?? 0); };

before(async () => {
  delete process.env.CORTEX_USER;
  if (REAL_PG) await admin((sql) => sql.unsafe(`CREATE DATABASE "${DB}"`));
  const { ensureCoursesLoaded, reloadCourses } = await import("../lib/courses");
  await ensureCoursesLoaded();
  const { setStatfsForTests } = await import("../lib/storage-quota");
  setStatfsForTests(() => ({ free: 100 * 1024 ** 3, total: 200 * 1024 ** 3 }));
  // Une vraie ligne de job, sans process enfant : le test décide quand l'ingestion finit.
  const { setIngestStarterForTests } = await import("../lib/method/upload");
  setIngestStarterForTests(async () => {
    const { activeJob, createJob } = await import("../lib/jobs");
    if (await activeJob("ingest")) return "running";
    ingests.push(await createJob("ingest"));
    return "started";
  });
  const { authRun } = await import("../db/auth-store");
  const { buildCourseRow } = await import("../lib/course-create");
  const { insertCourse } = await import("../db/courses-store");
  for (const id of [ANA, LEO]) await authRun(`INSERT INTO users (id, email, name) VALUES (?,?,?)`, id, `${id}@example.com`, id);
  const row = buildCourseRow({ name: "Computer Architecture", code: "CS-200", language: "en" }, ANA);
  await insertCourse(row);
  await reloadCourses();
  course = row.id;
  ana = pushClient((await tokenOf(ANA)).token);
  leo = pushClient((await tokenOf(LEO)).token);
});

after(async () => {
  const { setStatfsForTests } = await import("../lib/storage-quota");
  setStatfsForTests(null);
  const { setIngestStarterForTests } = await import("../lib/method/upload");
  setIngestStarterForTests(null);
  const { closePostgres } = await import("../db/driver-postgres");
  await closePostgres();
  if (REAL_PG) await admin((sql) => sql.unsafe(`DROP DATABASE IF EXISTS "${DB}" WITH (FORCE)`));
  for (const k of [...Object.keys(ENV), "BILLING_ENABLED"]) delete process.env[k];
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

const big = Buffer.concat([textPdf("Polycopie complet"), crypto.randomBytes(14 * 1024 * 1024)]);

test("un PDF de 14 Mo coupé au milieu puis repris : seuls les morceaux manquants repartent, l'original est rangé octet pour octet", async () => {
  const file = fact("cours/polycopie.pdf", big);
  assert.equal((await ana.plan(course, [file])).body.send, 1);
  const opened = await ana.open(course, file);
  assert.equal(opened.status, 201);
  assert.equal(opened.body.status, "receiving");
  assert.equal(opened.body.parts, Math.ceil(big.length / opened.body.part_bytes));
  assert.ok(opened.body.part_bytes >= 1024 * 1024 && opened.body.part_bytes <= 8 * 1024 * 1024);
  const slice = (i: number) => big.subarray(i * opened.body.part_bytes, (i + 1) * opened.body.part_bytes);

  const first = await ana.part(opened.body.id, 0, slice(0));
  assert.equal(first.status, 200);
  assert.equal(first.body.missing, "1-3");
  await ana.part(opened.body.id, 2, slice(2));
  // Coupure : la commande repart de zéro, sans rien se rappeler, et rouvre le même fichier.
  const again = await ana.open(course, file);
  assert.equal(again.status, 200, "un envoi en cours est repris");
  assert.equal(again.body.id, opened.body.id);
  assert.equal(again.body.missing, "1,3");
  assert.equal((await ana.state(opened.body.id)).body.received, 2);
  // Un morceau déjà reçu, rejoué : toléré.
  assert.equal((await ana.part(opened.body.id, 0, slice(0))).body.received, 2);
  await ana.part(opened.body.id, 1, slice(1));
  const last = await ana.part(opened.body.id, 3, slice(3));
  assert.equal(last.status, 200);
  assert.equal(last.body.status, "stored");
  assert.deepEqual(last.body.stored, { path: "lectures/polycopie.pdf", replaced: false, duplicate: false });

  assert.ok((await onDisk()).get("lectures/polycopie.pdf")?.equals(big), "octet pour octet");
  assert.equal(await count(`SELECT count(*) n FROM upload_chunks`), 0, "les morceaux ne restent pas en base");
  // La réponse du dernier morceau s'est perdue : le rejouer dit que c'est rangé, sans second fichier.
  const replay = await ana.part(opened.body.id, 3, slice(3));
  assert.equal(replay.status, 200);
  assert.equal(replay.body.status, "stored");
  assert.equal(replay.body.stored?.path, "lectures/polycopie.pdf");
  assert.equal((await onDisk()).size, 1);
});

test("second plan du même dossier : inchangé, rien à envoyer", async () => {
  const r = await ana.plan(course, [fact("cours/polycopie.pdf", big)]);
  assert.deepEqual(r.body.files, [{ path: "cours/polycopie.pdf", category: "lecture", action: "unchanged", stored_as: "lectures/polycopie.pdf" }]);
});

test("annale au nom collé, rangée dans series/ sur l'ordinateur : elle arrive avec les annales du cours", async () => {
  const data = v("Midterm 2024");
  assert.deepEqual((await ana.send(course, fact("series/OrgaMachinesMidterm2024.pdf", data), data)).body.stored, { path: "refs/OrgaMachinesMidterm2024.pdf", replaced: false, duplicate: false });
});

test("un morceau abîmé : l'empreinte finale le voit, rien n'est rangé, et le fichier peut repartir de zéro", async () => {
  const data = Buffer.concat([textPdf("Serie 3"), crypto.randomBytes(5 * 1024 * 1024)]);
  const file = fact("series/serie-3.pdf", data);
  const o = (await ana.open(course, file)).body;
  const damaged = Buffer.from(data.subarray(0, o.part_bytes));
  damaged[1000] ^= 0xff;
  await ana.part(o.id, 0, damaged);
  const bad = await ana.part(o.id, 1, data.subarray(o.part_bytes));
  assert.equal(bad.status, 409);
  assert.equal(bad.body.error, "push_sha256_mismatch");
  assert.ok(!(await onDisk()).has("series/serie-3.pdf"));
  const resumed = await ana.open(course, file);
  assert.equal(resumed.body.missing, "0-1", "on ne sait pas quel morceau est faux : tous sont à renvoyer");
  const sent = await ana.send(course, file, data);
  assert.equal(sent.body.stored?.path, "series/serie-3.pdf");
});

test("morceau de mauvaise taille, hors bornes ou trop gros : refusé, l'envoi continue", async () => {
  const data = Buffer.concat([textPdf("Serie 4"), crypto.randomBytes(5 * 1024 * 1024)]);
  const o = (await ana.open(course, fact("series/serie-4.pdf", data))).body;
  for (const [n, bytes, status] of [[0, data.subarray(0, 10), 400], [2, data.subarray(0, 10), 400], ["x", data.subarray(0, 10), 400], [0, Buffer.alloc(0), 400], [0, Buffer.alloc(o.part_bytes + 1), 413]] as const) {
    const r = await ana.part(o.id, n, bytes);
    assert.equal(r.status, status, String(n));
    assert.equal(r.body.error, status === 413 ? "request_body_too_large" : "push_part_invalid");
  }
  assert.equal((await ana.state(o.id)).body.received, 0);
});

test("un fichier refusé à la lecture (PDF abîmé) n'est pas rangé et ne bloque pas la suite", async () => {
  const bad = corruptPdf();
  const r = await ana.send(course, fact("cours/abime.pdf", bad), bad);
  assert.equal(r.status >= 400 && r.status < 500, true);
  assert.ok(r.body.error && r.body.message);
  assert.ok(![...(await onDisk()).keys()].some((p) => p.includes("abime")));
  assert.equal(await count(`SELECT count(*) n FROM upload_chunks c JOIN upload_tickets t ON t.token_hash = c.token_hash WHERE t.rel = ?`, "cours/abime.pdf"), 0);
});

test("l'envoi d'un autre compte, un identifiant inventé ou un ticket du connecteur : introuvables ; un cours d'un autre compte : 404", async () => {
  const data = textPdf("Serie privee");
  const o = (await ana.open(course, fact("series/privee.pdf", data))).body;
  assert.equal((await leo.state(o.id)).status, 404);
  assert.equal((await leo.part(o.id, 0, data)).status, 404);
  assert.equal((await ana.state("f".repeat(64))).body.error, "push_upload_unknown");
  assert.equal((await ana.state("../x")).status, 404);
  assert.equal((await leo.open(course, fact("a.pdf", data))).body.error, "course_unknown");
  // Un ticket request_upload du même compte n'est pas un envoi de push.
  const { issueUpload } = await import("../lib/method/upload");
  const { digest } = await import("../lib/oauth/secrets");
  const t = await issueUpload({ userId: ANA, courseId: course, filename: "x.pdf", origin: "https://cortex.test" });
  assert.equal((await ana.state(digest(t.token))).status, 404);
});

test("place en attente bornée : 20 envois ouverts et 60 Mo de morceaux au plus ; l'abandonné est effacé", async () => {
  const { authRun } = await import("../db/auth-store");
  await authRun(`DELETE FROM upload_chunks`);
  await authRun(`DELETE FROM upload_tickets`);
  const f = (i: number) => ({ path: `lot/f${i}.pdf`, size: 1000, sha256: sha(String(i)) });
  for (let i = 0; i < 20; i++) assert.equal((await ana.open(course, f(i))).status, 201);
  const over = await ana.open(course, f(20));
  assert.equal(over.status, 429);
  assert.equal(over.body.error, "push_too_many_uploads");
  assert.equal(over.headers.get("retry-after"), "60");
  assert.equal((await ana.open(course, f(3))).status, 200, "reprendre un envoi ouvert reste possible");
  // Le même chemin avec un autre contenu : l'ancien envoi est abandonné, pas ajouté.
  assert.equal((await ana.open(course, { ...f(3), sha256: sha("autre") })).status, 201);
  assert.equal(await count(`SELECT count(*) n FROM upload_tickets`), 20);

  await authRun(`UPDATE upload_tickets SET expires_at = ?`, "2026-01-01 00:00:00");
  await authRun(`INSERT INTO upload_chunks (token_hash, part, parts, data, chars, created_at) SELECT token_hash, 0, 1, 'AAAA', 4, expires_at FROM upload_tickets`);
  assert.equal((await ana.open(course, f(30))).status, 201);
  assert.equal(await count(`SELECT count(*) n FROM upload_chunks`), 0);
  assert.equal(await count(`SELECT count(*) n FROM upload_tickets`), 1);
});

const v = (t: string) => textPdf(`Fiche ${t}`);
const actions = async (files: Parameters<typeof ana.plan>[1]) => (await ana.plan(course, files)).body.files.map((f) => f.action);

test("fichier modifié (même chemin) : la nouvelle version remplace l'ancienne à sa place, une seule reste", async () => {
  await ana.send(course, fact("cours/fiche-cours.pdf", v("un")), v("un"));
  const before = (await onDisk()).size;
  assert.deepEqual(await actions([fact("cours/fiche-cours.pdf", v("deux"))]), ["send"]);
  const r = await ana.send(course, fact("cours/fiche-cours.pdf", v("deux")), v("deux"));
  assert.deepEqual(r.body.stored, { path: "lectures/fiche-cours.pdf", replaced: true, duplicate: false });
  const disk = await onDisk();
  assert.equal(disk.size, before);
  assert.ok(disk.get("lectures/fiche-cours.pdf")?.equals(v("deux")));
  assert.deepEqual(await actions([fact("cours/fiche-cours.pdf", v("deux"))]), ["unchanged"]);
});

test("un fichier déposé par l'app n'est jamais remplacé, même s'il porte le même nom", async () => {
  const { addFileSource } = await import("../lib/course-source");
  await inCourse(() => addFileSource(course, { name: "cours-app.pdf", data: v("app"), category: "lecture", contentType: "application/pdf" }));
  const r = await ana.send(course, fact("cours/cours-app.pdf", v("ordinateur")), v("ordinateur"));
  assert.deepEqual(r.body.stored, { path: "lectures/cours-app-2.pdf", replaced: false, duplicate: false });
  // Le fichier de push est ensuite remplacé dans l'app par un autre du même nom : ce n'est plus celui de push.
  const { coursePaths } = await import("../lib/courses");
  const abs = path.join((await inCourse(async () => coursePaths(course))).contentRoot, "lectures", "cours-app-2.pdf");
  fs.writeFileSync(abs, v("remis par l'app"));
  const again = await ana.send(course, fact("cours/cours-app.pdf", v("ordinateur 2")), v("ordinateur 2"));
  assert.deepEqual(again.body.stored, { path: "lectures/cours-app-3.pdf", replaced: false, duplicate: false });
  const disk = await onDisk();
  assert.ok(disk.get("lectures/cours-app.pdf")?.equals(v("app")));
  assert.ok(disk.get("lectures/cours-app-2.pdf")?.equals(v("remis par l'app")));
});

test("modifié vers un contenu déjà là : l'ancienne version part, rien n'est écrit en double", async () => {
  const { addFileSource } = await import("../lib/course-source");
  await inCourse(() => addFileSource(course, { name: "officiel.pdf", data: v("officiel"), category: "lecture", contentType: "application/pdf" }));
  await ana.send(course, fact("cours/brouillon-cours.pdf", v("brouillon")), v("brouillon"));
  const r = await ana.send(course, fact("cours/brouillon-cours.pdf", v("officiel")), v("officiel"));
  assert.deepEqual(r.body.stored, { path: "lectures/officiel.pdf", replaced: true, duplicate: true });
  assert.ok(!(await onDisk()).has("lectures/brouillon-cours.pdf"));
  // Le fichier de l'app ne devient pas celui de push : la version suivante est rangée à côté.
  const next = await ana.send(course, fact("cours/brouillon-cours.pdf", v("suite")), v("suite"));
  assert.equal(next.body.stored?.replaced, false);
  assert.ok((await onDisk()).get("lectures/officiel.pdf")?.equals(v("officiel")));
});

test("deux chemins au même contenu, l'un change : l'autre garde sa version", async () => {
  await ana.send(course, fact("cours/a-cours.pdf", v("jumeau")), v("jumeau"));
  // Envoyé quand même (deux ordinateurs, deux plans simultanés) : reconnu, pas rangé deux fois.
  const twin = await ana.send(course, fact("cours/b-cours.pdf", v("jumeau")), v("jumeau"));
  assert.deepEqual(twin.body.stored, { path: "lectures/a-cours.pdf", replaced: false, duplicate: true });
  const r = await ana.send(course, fact("cours/a-cours.pdf", v("a change")), v("a change"));
  assert.equal(r.body.stored?.replaced, false);
  assert.deepEqual(await actions([fact("cours/a-cours.pdf", v("a change")), fact("cours/b-cours.pdf", v("jumeau"))]), ["unchanged", "unchanged"]);
});

test("renommage croisé dans un même lot : le contenu dont la place va être reprise repart", async () => {
  await ana.send(course, fact("cours/semaine-1-cours.pdf", v("ancienne semaine 1")), v("ancienne semaine 1"));
  const lot = [fact("cours/semaine-1-cours.pdf", v("nouvelle semaine 1")), fact("cours/semaine-0-cours.pdf", v("ancienne semaine 1"))];
  assert.deepEqual(await actions(lot), ["send", "send"]);
  // Dans l'ordre le plus défavorable : le renommé d'abord, puis celui qui prend sa place.
  await ana.send(course, lot[1], v("ancienne semaine 1"));
  await ana.send(course, lot[0], v("nouvelle semaine 1"));
  assert.deepEqual(await actions(lot), ["unchanged", "unchanged"]);
});

test("remplacer retire l'ancien index quand la nouvelle version est rangée ailleurs (autre catégorie)", async () => {
  await ana.send(course, fact("divers/2024.pdf", v("sujet"), "lecture"), v("sujet"));
  const { q } = await import("../db/q");
  await inCourse(async () => {
    await q.ensureTable("sources");
    await q.run(`INSERT INTO sources (path, title, type) VALUES (?,?,?)`, "lectures/2024.pdf", "2024", "course_pdf");
  });
  const r = await ana.send(course, fact("divers/2024.pdf", v("sujet corrige"), "past_exam"), v("sujet corrige"));
  assert.deepEqual(r.body.stored, { path: "refs/2024.pdf", replaced: true, duplicate: false });
  const disk = await onDisk();
  assert.ok(disk.has("refs/2024.pdf") && !disk.has("lectures/2024.pdf"));
  assert.equal(await inCourse(async () => Number((await q.get<{ n: number }>(`SELECT count(*) n FROM sources WHERE path = ?`, "lectures/2024.pdf"))?.n)), 0);
});

test("un fichier de push reclassé dans l'app (support → annale) est remplacé là où l'étudiant l'a mis", async () => {
  await ana.send(course, fact("divers/epreuve-blanche-cours.pdf", v("epreuve")), v("epreuve"));
  const at = (await ana.plan(course, [fact("divers/epreuve-blanche-cours.pdf", v("epreuve"))])).body.files[0].stored_as!;
  const { q } = await import("../db/q");
  const { reclassifySource } = await import("../lib/reclassify");
  const moved = await inCourse(async () => {
    await q.ensureTable("sources");
    await q.run(`INSERT INTO sources (path, title, type) VALUES (?,?,?)`, at, "epreuve", "course_pdf");
    return reclassifySource(course, at, { as: "exam", kind: "final", year: 2024 });
  });
  assert.match(moved.path, /^refs\//);
  const r = await ana.send(course, fact("divers/epreuve-blanche-cours.pdf", v("epreuve v2")), v("epreuve v2"));
  assert.deepEqual(r.body.stored, { path: moved.path, replaced: true, duplicate: false });
});

test("supprimé dans l'app puis redéposé par l'étudiant : le fichier est à l'app, push range le sien à côté", async () => {
  const sent = await ana.send(course, fact("cours/repris-cours.pdf", v("repris")), v("repris"));
  const at = sent.body.stored!.path;
  const { removeUploadedRef } = await import("../lib/sources");
  const { addFileSource } = await import("../lib/course-source");
  await inCourse(async () => {
    await removeUploadedRef(at);
    assert.equal((await addFileSource(course, { name: path.basename(at), data: v("repris"), category: "lecture", contentType: "application/pdf" })).path, at);
  });
  const r = await ana.send(course, fact("cours/repris-cours.pdf", v("repris v2")), v("repris v2"));
  assert.equal(r.body.stored?.replaced, false);
  assert.ok((await onDisk()).get(at)?.equals(v("repris")), "le fichier de l'app est intact");
});

test("contenu déjà dans le cours : ouvrir l'envoi suffit, aucun octet ne part", async () => {
  // Deux fichiers modifiés vers le même contenu : le premier part, le second est rangé sans envoi.
  await ana.send(course, fact("cours/x-cours.pdf", v("x un")), v("x un"));
  await ana.send(course, fact("cours/y-cours.pdf", v("y un")), v("y un"));
  await ana.send(course, fact("cours/x-cours.pdf", v("xy deux")), v("xy deux"));
  const opened = await ana.open(course, fact("cours/y-cours.pdf", v("xy deux")));
  assert.equal(opened.status, 200);
  assert.deepEqual([opened.body.id, opened.body.status, opened.body.missing, opened.body.received], [null, "stored", "", opened.body.parts]);
  assert.deepEqual(opened.body.stored, { path: "lectures/x-cours.pdf", replaced: true, duplicate: true });
  assert.ok(!(await onDisk()).has("lectures/y-cours.pdf"), "l'ancienne version de y est partie");
  assert.equal(await count(`SELECT count(*) n FROM upload_tickets WHERE rel = ? AND sha256 = ?`, "cours/y-cours.pdf", sha(v("xy deux"))), 0);
});

test("panne du stockage au dernier morceau : l'envoi n'est pas perdu, le dernier morceau suffit à finir", async () => {
  const { storage } = await import("../lib/storage");
  const files = storage();
  const put = files.put.bind(files);
  const file = fact("cours/panne-cours.pdf", v("panne"));
  const opened = await ana.open(course, file);
  files.put = async () => { throw new Error("disque indisponible"); };
  try {
    await assert.rejects(ana.part(opened.body.id, 0, v("panne")), /disque indisponible/);
  } finally {
    files.put = put;
  }
  const again = await ana.open(course, file);
  assert.equal(again.body.id, opened.body.id);
  assert.deepEqual([again.body.status, again.body.missing, again.body.received], ["receiving", "0", 0], "toujours quelque chose à renvoyer");
  assert.equal((await ana.part(opened.body.id, 0, v("panne"))).body.status, "stored");
});

test("deux envois simultanés du même contenu, sous deux chemins : une seule copie", async () => {
  const same = v("simultane");
  const before = (await onDisk()).size;
  const [a, b] = await Promise.all(["cours/simul-a.pdf", "td/simul-b.pdf"].map((p) => ana.open(course, fact(p, same))));
  const done = await Promise.all([ana.part(a.body.id, 0, same), ana.part(b.body.id, 0, same)]);
  assert.deepEqual(done.map((d) => d.body.status), ["stored", "stored"]);
  assert.deepEqual(done.map((d) => d.body.stored!.duplicate).sort(), [false, true]);
  assert.equal((await onDisk()).size, before + 1);
});

test("quota presque plein : une version de même taille remplace l'ancienne ; un fichier de plus est refusé", async () => {
  const mb = 1024 * 1024;
  const heavy = (t: string, n: number) => Buffer.concat([v(t), Buffer.alloc(n, 32)]);
  await ana.send(course, fact("cours/lourd-cours.pdf", heavy("lourd", 2 * mb)), heavy("lourd", 2 * mb));
  const { userStorageBytes } = await import("../lib/storage-quota");
  process.env.STORAGE_QUOTA_MB = String(Math.ceil((await userStorageBytes(ANA)) / mb) + 1);
  try {
    const next = heavy("lourd v2", 2 * mb);
    const other = heavy("autre", 2 * mb);
    const plan = (await ana.plan(course, [fact("cours/lourd-cours.pdf", next), fact("cours/autre-lourd.pdf", other)])).body.files;
    assert.deepEqual(plan.map((f) => f.error ?? f.action), ["send", "storage_quota_reached"]);
    assert.equal((await ana.send(course, fact("cours/lourd-cours.pdf", next), next)).body.stored?.replaced, true);
    assert.equal((await ana.open(course, fact("cours/autre-lourd.pdf", other))).body.error, "storage_quota_reached");
  } finally {
    delete process.env.STORAGE_QUOTA_MB;
  }
});

const endJobs = (status: "done" | "error") => inCourse(async () => {
  const { q } = await import("../db/q");
  await q.run(`UPDATE jobs SET status = ? WHERE status IN ('queued','running')`, status);
});
const sweep = async () => (await import("../lib/push/batch")).sweepPushBatches();
const age = async (at: string) => (await import("../db/auth-store")).authRun(`UPDATE push_pending SET last_at = ?`, at);
/** Tout ce qui précède est indexé : le lot suivant part d'un état propre. */
async function settled() {
  await ana.finish(course);
  await endJobs("done");
  assert.equal((await ana.finish(course)).body.indexing, "up_to_date");
  ingests.length = 0;
}

test("fin de lot : une seule indexation pour tout le lot, demandée autant de fois qu'on veut", async () => {
  await settled();
  for (const n of ["un", "deux", "trois"]) await ana.send(course, fact(`lot1/cours-${n}.pdf`, v(`lot1 ${n}`)), v(`lot1 ${n}`));
  assert.equal(ingests.length, 0, "aucune indexation pendant l'envoi");
  assert.equal((await ana.plan(course, [fact("lot1/cours-un.pdf", v("lot1 un"))])).body.indexing_pending, true);
  const f = await ana.finish(course);
  assert.equal(f.status, 200);
  assert.equal(f.body.indexing, "started");
  assert.equal((await ana.finish(course)).body.indexing, "running");
  assert.equal(ingests.length, 1);
  await endJobs("done");
  assert.equal((await ana.finish(course)).body.indexing, "up_to_date");
  assert.equal((await ana.plan(course, [fact("lot1/cours-un.pdf", v("lot1 un"))])).body.indexing_pending, false);
  await sweep();
  assert.equal(ingests.length, 1, "rien à rattraper");
});

test("un lot sans rien de neuf ne lance aucune indexation ; un fichier refusé non plus", async () => {
  await settled();
  assert.equal((await ana.finish(course)).body.indexing, "up_to_date");
  const same = v("lot1 un");
  assert.equal((await ana.send(course, fact("ailleurs/cours-un.pdf", same), same)).body.stored?.duplicate, true);
  await ana.send(course, fact("cours/casse.pdf", corruptPdf()), corruptPdf());
  assert.equal((await ana.finish(course)).body.indexing, "up_to_date");
  assert.equal(ingests.length, 0);
});

test("le client disparaît avant la fin : le balayage lance l'indexation après 10 minutes de silence, pas avant", async () => {
  await settled();
  await ana.send(course, fact("lot2/cours-seul.pdf", v("lot2")), v("lot2"));
  await sweep();
  assert.equal(ingests.length, 0, "l'envoi est peut-être encore en cours");
  await age("2026-01-01 00:00:00");
  await sweep();
  assert.equal(ingests.length, 1);
  await sweep();
  assert.equal(ingests.length, 1, "elle tourne : pas de seconde");
  await endJobs("done");
  await sweep();
  assert.equal(await count(`SELECT count(*) n FROM push_pending`), 0);
});

test("fichier arrivé pendant une ingestion : une autre la suit, lancée sans attendre le client", async () => {
  await settled();
  await ana.send(course, fact("lot3/cours-a.pdf", v("lot3 a")), v("lot3 a"));
  await ana.finish(course);
  await ana.send(course, fact("lot3/cours-b.pdf", v("lot3 b")), v("lot3 b"));
  assert.equal((await ana.finish(course)).body.indexing, "running");
  await endJobs("done");
  await sweep();
  assert.equal(ingests.length, 2, "la première a pu lire le dossier avant l'arrivée du second fichier");
  await endJobs("done");
  assert.equal((await ana.finish(course)).body.indexing, "up_to_date");
});

test("ingestion échouée : le balayage réessaie, trois fois au plus ; le client peut toujours la redemander", async () => {
  await settled();
  await ana.send(course, fact("lot4/cours-a.pdf", v("lot4")), v("lot4"));
  await ana.finish(course);
  for (let i = 0; i < 5; i++) { await endJobs("error"); await sweep(); }
  assert.equal(ingests.length, 3);
  assert.equal((await ana.plan(course, [fact("lot4/cours-a.pdf", v("lot4"))])).body.indexing_pending, true);
  assert.equal((await ana.finish(course)).body.indexing, "started");
  await endJobs("done");
  assert.equal((await ana.finish(course)).body.indexing, "up_to_date");
});

test("suivre l'indexation se lit sans rien lancer : en attente, en cours, échouée, finie", async () => {
  await settled();
  const state = async () => (await ana.indexing(course)).body.indexing;
  assert.equal(await state(), "up_to_date");
  await ana.send(course, fact("lot5/cours-a.pdf", v("lot5")), v("lot5"));
  assert.equal(await state(), "waiting");
  await ana.finish(course);
  assert.equal(await state(), "running");
  await endJobs("error");
  for (let i = 0; i < 3; i++) assert.equal(await state(), "failed");
  assert.equal(ingests.length, 1, "lire l'état ne relance jamais une indexation échouée");
  await ana.finish(course);
  await endJobs("done");
  assert.equal(await state(), "up_to_date");
  assert.equal((await leo.indexing(course)).status, 404);
});

test("un cours jamais préparé le dit en fin de lot et au suivi : un booléen, rien d'autre sur le cours", async () => {
  await settled();
  const { q } = await import("../db/q");
  const said = async () => [(await ana.finish(course)).body, (await ana.indexing(course)).body];
  assert.deepEqual(await said(), [{ indexing: "up_to_date", prepared: false }, { indexing: "up_to_date", prepared: false }]);
  await ana.send(course, fact("lot5b/cours-a.pdf", v("lot5b")), v("lot5b"));
  assert.deepEqual((await ana.finish(course)).body, { indexing: "started", prepared: false });
  await endJobs("done");
  assert.deepEqual(await said(), [{ indexing: "up_to_date", prepared: false }, { indexing: "up_to_date", prepared: false }], "indexer n'est pas préparer");

  // Une préparation en cours ou finie suffit ; une préparation ratée, non.
  const { createJob } = await import("../lib/jobs");
  const job = await inCourse(() => createJob("prepare"));
  assert.equal((await ana.finish(course)).body.prepared, true, "déjà lancée : ne pas le redemander");
  await inCourse(() => q.run(`UPDATE jobs SET status = 'error' WHERE id = ?`, job));
  assert.equal((await ana.finish(course)).body.prepared, false);
  await inCourse(() => q.run(`UPDATE jobs SET status = 'done' WHERE id = ?`, job));
  assert.equal((await ana.indexing(course)).body.prepared, true);
  await inCourse(() => q.run(`DELETE FROM jobs WHERE id = ?`, job));

  // Des notions déjà là (job effacé, cours fourni avec son programme) : préparé aussi.
  await inCourse(async () => { await q.ensureTable("topics"); await q.run(`INSERT INTO topics (label, exam_weight, exam_count) VALUES (?,?,?)`, "Notion", 1, 0); });
  assert.equal((await ana.finish(course)).body.prepared, true);
  await inCourse(() => q.run(`DELETE FROM topics`));
  assert.deepEqual(Object.keys((await leo.finish(course)).body).filter((k) => k === "prepared" || k === "indexing"), [], "le cours d'un autre compte ne dit rien");
});

test("compte gratuit : tant qu'un lot attend son indexation, ses originaux en transit ne sont pas retirés", async () => {
  await settled();
  process.env.BILLING_ENABLED = "1";
  try {
    await ana.send(course, fact("lot5/cours-transit.pdf", v("transit")), v("transit"));
    const { q } = await import("../db/q");
    await inCourse(() => q.run(`UPDATE local_originals SET arrived_at = ?`, "2026-01-01 00:00:00"));
    const { sweepAccount } = await import("../lib/originals/retention");
    await sweepAccount(ANA);
    assert.ok((await onDisk()).has("lectures/cours-transit.pdf"), "parti sans index, il aurait fallu le renvoyer");
    await age("2026-01-01 00:00:00");
    await sweepAccount(ANA);
    assert.ok(!(await onDisk()).has("lectures/cours-transit.pdf"), "borné : après deux jours, la règle du transit reprend");
  } finally {
    delete process.env.BILLING_ENABLED;
  }
});
