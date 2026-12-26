/**
 * PLAN D'UN ENVOI (POST /api/push/courses/<cours>/plan) : les empreintes d'abord, seuls les fichiers
 * nouveaux ou changés partent. Rien n'est écrit dans le cours. Un contenu déjà présent est reconnu sous
 * n'importe quel nom, qu'il vienne de l'app, d'un ticket ou d'un envoi précédent.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { textPdf } from "./helpers/pdf";
import { fact, pushClient, sha, tokenOf } from "./helpers/push";

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-push-plan-"));
const ENV: Record<string, string> = { PUSH_ENABLED: "1", CORTEX_DATA_DIR: DATA_DIR, DB_DRIVER: "postgres", DATABASE_URL: "pglite://memory" };
Object.assign(process.env, ENV);
const ANA = "usr_ana_plan";
const LEO = "usr_leo_plan";
let course = "";
let leos = "";
let ana: ReturnType<typeof pushClient>;

async function inCourse<T>(fn: () => Promise<T>): Promise<T> {
  const { runWithUser } = await import("../db/context");
  const { runWithCourse } = await import("../db/client");
  return runWithUser(ANA, () => runWithCourse(course, fn));
}
async function deposit(name: string, data: Buffer, category?: "past_exam" | "lecture") {
  const { addFileSource } = await import("../lib/course-source");
  return inCourse(() => addFileSource(course, { name, data, category, contentType: "application/pdf" }));
}

before(async () => {
  delete process.env.CORTEX_USER;
  const { ensureCoursesLoaded, reloadCourses } = await import("../lib/courses");
  await ensureCoursesLoaded();
  const { setStatfsForTests } = await import("../lib/storage-quota");
  setStatfsForTests(() => ({ free: 100 * 1024 ** 3, total: 200 * 1024 ** 3 }));
  const { authRun } = await import("../db/auth-store");
  const { buildCourseRow } = await import("../lib/course-create");
  const { insertCourse } = await import("../db/courses-store");
  for (const id of [ANA, LEO]) await authRun(`INSERT INTO users (id, email, name) VALUES (?,?,?)`, id, `${id}@example.com`, id);
  const mine = buildCourseRow({ name: "Computer Architecture", code: "CS-200", language: "en" }, ANA);
  const his = buildCourseRow({ name: "Cours de Léo", language: "fr" }, LEO);
  await insertCourse(mine);
  await insertCourse(his);
  await reloadCourses();
  course = mine.id;
  leos = his.id;
  ana = pushClient((await tokenOf(ANA)).token);
});

after(async () => {
  const { setStatfsForTests } = await import("../lib/storage-quota");
  setStatfsForTests(null);
  const { closePostgres } = await import("../db/driver-postgres");
  await closePostgres();
  for (const k of [...Object.keys(ENV), "STORAGE_QUOTA_MB", "INDEX_QUOTA_MB", "BILLING_ENABLED"]) delete process.env[k];
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

test("fichier nouveau : à envoyer ; déjà dans le cours sous un autre nom : inchangé, avec l'endroit ; rien n'est écrit", async () => {
  const known = textPdf("Pipeline et aleas");
  const fresh = textPdf("Caches associatifs");
  await deposit("Pipeline (prof).pdf", known, "lecture");
  const r = await ana.plan(course, [fact("cours/cours-2b.pdf", known), fact("cours/cours-3.pdf", fresh)]);
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.files, [
    { path: "cours/cours-2b.pdf", category: "lecture", action: "unchanged", stored_as: "lectures/Pipeline_prof.pdf" },
    { path: "cours/cours-3.pdf", category: "lecture", action: "send" },
  ]);
  assert.deepEqual([r.body.send, r.body.unchanged, r.body.refused, r.body.send_bytes], [1, 1, 0, fresh.length]);
  assert.equal(r.body.indexing_pending, false);
  assert.deepEqual((await ana.plan(course, [fact("cours/cours-3.pdf", fresh)])).body.send, 1, "un plan n'écrit rien : le même répond pareil");
});

test("deux fichiers identiques dans le lot : un seul part", async () => {
  const twin = textPdf("Un doublon du dossier");
  const r = await ana.plan(course, [fact("cours/a.pdf", twin), fact("copies/a (1).pdf", twin)]);
  assert.deepEqual(r.body.files, [
    { path: "cours/a.pdf", category: "lecture", action: "send" },
    { path: "copies/a (1).pdf", category: "notes", action: "unchanged", same_as: "cours/a.pdf" },
  ]);
});

test("catégorie : celle donnée, sinon devinée du chemin par la règle de l'app, et rendue ; une annale au nom collé rangée dans series/ en est une", async () => {
  const s = sha("categorie");
  const at = (path: string, i: number, category?: string) => ({ path, size: 10 + i, sha256: sha(`${s}${i}`), ...(category ? { category } : {}) });
  const r = await ana.plan(course, [
    at("series/OrgaMachinesMidterm2024.pdf", 1), at("series/2025-2026/Memory_Exercises.pdf", 2), at("cours/1a. Jeu d'instructions.pdf", 3),
    at("ressources/carte de reference.pdf", 4), at("fiches/fiche-final-2024.pdf", 5), at("series/serie-1.pdf", 6, "exam_info"),
  ]);
  assert.deepEqual(r.body.files.map((f) => f.category), ["past_exam", "exercises", "lecture", "notes", "notes", "exam_info"]);
});

test("only_if : le fichier ne part que s'il est de cette catégorie ; écarté, il ne compte ni dans la place ni comme doublon", async () => {
  process.env.STORAGE_QUOTA_MB = "2";
  try {
    const mb = 1024 * 1024;
    const same = sha("identiques");
    const r = await ana.plan(course, [
      { path: "ressources/livre.pdf", size: 1.5 * mb, sha256: sha("livre"), only_if: "past_exam" },
      { path: "ressources/epreuve.pdf", size: 10, sha256: same, only_if: "past_exam" },
      { path: "A imprimer/OrgaMachinesFinal2023.pdf", size: 10, sha256: same, only_if: "past_exam" },
      { path: "cours/ch1.pdf", size: 1.5 * mb, sha256: sha("ch1") },
      { path: "x.pdf", size: 10, sha256: sha("x"), only_if: "inconnue" },
    ]);
    assert.deepEqual(r.body.files.map((f) => f.error ?? f.action), ["skipped", "skipped", "send", "send", "push_category_invalid"]);
    assert.equal(r.body.files[0].category, "notes");
    assert.deepEqual([r.body.skipped, r.body.send, r.body.refused, r.body.send_bytes], [2, 2, 1, 1.5 * mb + 10]);
  } finally {
    delete process.env.STORAGE_QUOTA_MB;
  }
});

test("refusés un par un, avec un code stable et une phrase ; le reste du lot passe", async () => {
  const ok = textPdf("Un fichier correct");
  const s = sha("x");
  const r = await ana.plan(course, [
    { path: "cours/notes.docx", size: 10, sha256: s }, { path: "gros.pdf", size: 31 * 1024 * 1024, sha256: s },
    { path: "vide.pdf", size: 0, sha256: s }, { path: "../../etc/passwd.pdf", size: 10, sha256: s },
    { path: "/Users/ana/cours.pdf", size: 10, sha256: s }, { path: "a.pdf", size: 10, sha256: "abc" },
    { path: "b.pdf", size: 10, sha256: s, category: "inconnue" }, { path: "c.pdf", size: -1, sha256: s },
    fact("cours/ok.pdf", ok), fact("cours/ok.pdf", ok),
  ]);
  assert.deepEqual(r.body.files.map((f) => f.error ?? f.action), [
    "source_file_formats_accepted", "source_file_too_large_plain", "source_file_empty", "push_path_invalid",
    "push_path_invalid", "push_sha256_invalid", "push_category_invalid", "push_size_invalid", "send", "push_path_invalid",
  ]);
  for (const f of r.body.files.filter((x) => x.action === "refused")) assert.ok(f.message && f.message.length > 5, f.path);
  assert.equal(r.body.refused, 9);
});

test("un corps mal formé ou trop long est refusé en bloc ; un cours d'un autre compte ou inconnu : 404", async () => {
  for (const files of [undefined, "x", [], [null]]) {
    const r = await ana.plan(course, files);
    assert.equal(r.status, 400, JSON.stringify(files));
    assert.equal(r.body.error, "push_body_invalid");
  }
  const many = Array.from({ length: 501 }, (_, i) => ({ path: `f${i}.pdf`, size: 10, sha256: sha(String(i)) }));
  assert.equal((await ana.plan(course, many)).body.error, "push_too_many_files");
  for (const id of [leos, "cours-inconnu", "../x"]) {
    const r = await ana.plan(id, [fact("a.pdf", textPdf("a"))]);
    assert.equal(r.status, 404, id);
    assert.equal(r.body.error, "course_unknown");
  }
});

test("quota : les premiers fichiers tiennent, ceux qui dépassent sont refusés avec la raison", async () => {
  process.env.STORAGE_QUOTA_MB = "2";
  try {
    const mb = 1024 * 1024;
    const r = await ana.plan(course, [
      { path: "un.pdf", size: mb, sha256: sha("un") }, { path: "deux.pdf", size: 1.5 * mb, sha256: sha("deux") }, { path: "trois.pdf", size: 0.5 * mb, sha256: sha("trois") },
    ]);
    assert.deepEqual(r.body.files.map((f) => f.error ?? f.action), ["send", "storage_quota_reached", "send"]);
  } finally {
    delete process.env.STORAGE_QUOTA_MB;
  }
});

test("index plein d'un compte gratuit : rien à envoyer, tout est refusé avec la raison", async () => {
  Object.assign(process.env, { BILLING_ENABLED: "1", INDEX_QUOTA_MB: "1" });
  try {
    const { recordIndexUsage } = await import("../lib/originals/index-quota");
    await recordIndexUsage(ANA, course, 2 * 1024 * 1024);
    const r = await ana.plan(course, [fact("cours/nouveau.pdf", textPdf("nouveau"))]);
    assert.equal(r.body.files[0].error, "index_quota_reached");
  } finally {
    const { authRun } = await import("../db/auth-store");
    await authRun(`DELETE FROM index_usage WHERE user_id = ?`, ANA);
    delete process.env.BILLING_ENABLED;
    delete process.env.INDEX_QUOTA_MB;
  }
});

test("originaux déjà dans le cloud sans empreinte connue : lus une fois, puis plus jamais ; seulement ceux de la bonne taille", async () => {
  const a = textPdf("Un original d'avant push, premier");
  const b = Buffer.concat([textPdf("Un autre original"), Buffer.alloc(500, 32)]);
  await deposit("avant-a.pdf", a, "lecture");
  await deposit("avant-b.pdf", b, "past_exam");
  const { storage } = await import("../lib/storage");
  const files = storage();
  const read = files.read.bind(files);
  const seen: string[] = [];
  files.read = async (f) => { seen.push(path.basename(f)); return read(f); };
  try {
    assert.equal((await ana.plan(course, [fact("x/a.pdf", a)])).body.files[0].action, "unchanged");
    assert.ok(seen.includes("avant-a.pdf"));
    assert.ok(!seen.includes("avant-b.pdf"), "une autre taille ne peut pas être ce fichier : pas lu");
    seen.length = 0;
    assert.equal((await ana.plan(course, [fact("x/a.pdf", a)])).body.files[0].action, "unchanged");
    assert.deepEqual(seen, [], "l'empreinte est gardée");
  } finally {
    files.read = read;
  }
  // Le fichier a changé sur place : l'empreinte gardée ne vaut plus.
  const changed = Buffer.from(a);
  changed[changed.length - 10] ^= 1;
  const { coursePaths } = await import("../lib/courses");
  const abs = path.join((await inCourse(async () => coursePaths(course))).contentRoot, "lectures", "avant-a.pdf");
  fs.writeFileSync(abs, changed);
  fs.utimesSync(abs, new Date(), new Date(Date.now() + 5000));
  assert.equal((await ana.plan(course, [fact("x/a.pdf", a)])).body.files[0].action, "send");
});

test("compte gratuit : un original resté sur l'ordinateur (index seul) est inchangé", async () => {
  const data = textPdf("Un cours dont seul l'index reste");
  const { recordLocal } = await import("../lib/originals/registry");
  await inCourse(() => recordLocal({ path: "lectures/index-seul.pdf", name: "index-seul.pdf", sha256: sha(data), size: data.length, origin: "upload" }));
  const r = await ana.plan(course, [fact("cours/index-seul.pdf", data)]);
  assert.deepEqual(r.body.files, [{ path: "cours/index-seul.pdf", category: "lecture", action: "unchanged", stored_as: "lectures/index-seul.pdf" }]);
});

test("compte gratuit : un original en transit perdu avant d'être indexé (disque du conteneur) est redemandé", async () => {
  const data = textPdf("Un cours perdu en route");
  const { recordTransit } = await import("../lib/originals/registry");
  await inCourse(() => recordTransit({ path: "lectures/perdu.pdf", name: "perdu.pdf", sha256: sha(data), size: data.length, origin: "upload" }));
  assert.equal((await ana.plan(course, [fact("cours/perdu.pdf", data)])).body.files[0].action, "send");
});
