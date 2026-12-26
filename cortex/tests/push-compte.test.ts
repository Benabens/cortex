/**
 * `cortex push` ET LES DONNÉES DU COMPTE — jetons, envois en cours et fichiers à indexer partent avec
 * le compte ou le cours ; un jeton (même son empreinte) ne sort ni par l'export, ni par la console SQL
 * de l'admin ; rien d'un autre compte n'est touché.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { textPdf } from "./helpers/pdf";
import { fact, pushClient, sha, tokenOf } from "./helpers/push";

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-push-compte-"));
const ENV: Record<string, string> = { PUSH_ENABLED: "1", CORTEX_DATA_DIR: DATA_DIR, DB_DRIVER: "postgres", DATABASE_URL: "pglite://memory" };
Object.assign(process.env, ENV);

const ANA = "usr_ana_push_compte";
const LEO = "usr_leo_push_compte";
const TABLES = ["push_tokens", "push_pending", "upload_tickets"] as const;
const tokens: Record<string, string> = {};
const courses: Record<string, string> = {};

const rows = async (table: string, user: string, extra = ""): Promise<number> => {
  const { authGet } = await import("../db/auth-store");
  return Number((await authGet<{ n: number }>(`SELECT count(*) n FROM ${table} WHERE user_id = ?${extra}`, user))?.n ?? 0);
};

async function newCourse(user: string, name: string): Promise<string> {
  const { buildCourseRow } = await import("../lib/course-create");
  const { insertCourse } = await import("../db/courses-store");
  const { reloadCourses } = await import("../lib/courses");
  const row = buildCourseRow({ name, language: "fr" }, user);
  await insertCourse(row);
  await reloadCourses();
  return row.id;
}

/** Un fichier rangé (à indexer) et un autre à moitié envoyé. */
async function push(user: string, course: string): Promise<void> {
  const c = pushClient(tokens[user]);
  const pdf = textPdf(`Cours de ${course}`);
  assert.equal((await c.send(course, fact("cours/un.pdf", pdf), pdf)).body.status, "stored");
  assert.equal((await c.open(course, { path: "cours/deux.pdf", size: 5_000_000, sha256: sha("deux") })).status, 201);
}

before(async () => {
  delete process.env.CORTEX_USER;
  const { ensureCoursesLoaded } = await import("../lib/courses");
  await ensureCoursesLoaded();
  const { setStatfsForTests } = await import("../lib/storage-quota");
  setStatfsForTests(() => ({ free: 100 * 1024 ** 3, total: 200 * 1024 ** 3 }));
  const { authRun } = await import("../db/auth-store");
  for (const u of [ANA, LEO]) {
    await authRun(`INSERT INTO users (id, email, name) VALUES (?,?,?)`, u, `${u}@example.com`, u);
    tokens[u] = (await tokenOf(u)).token;
    courses[u] = await newCourse(u, `Reseaux ${u}`);
    await push(u, courses[u]);
  }
});

after(async () => {
  const { setStatfsForTests } = await import("../lib/storage-quota");
  setStatfsForTests(null);
  const { closePostgres } = await import("../db/driver-postgres");
  await closePostgres();
  for (const k of Object.keys(ENV)) delete process.env[k];
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

test("l'export du compte ne contient ni jeton, ni empreinte de jeton, ni la mémoire technique des empreintes de fichiers", async () => {
  const c = pushClient(tokens[ANA]);
  const known = textPdf("Autre")
  await c.plan(courses[ANA], [fact("cours/un.pdf", textPdf(`Cours de ${courses[ANA]}`)), fact("cours/autre.pdf", known)]);
  const { writeAccountExport } = await import("../lib/account-export");
  const dir = fs.mkdtempSync(path.join(DATA_DIR, "export-"));
  await writeAccountExport(ANA, dir);
  const all = execFileSync("find", [dir, "-type", "f"], { encoding: "utf8" }).trim().split("\n");
  assert.ok(all.length > 0);
  assert.equal(all.some((f) => /push_tokens|push_pending|source_digests/.test(f)), false, all.join("\n"));
  const text = all.map((f) => fs.readFileSync(f, "utf8")).join("\n");
  assert.equal(text.includes(tokens[ANA]), false);
  assert.equal(text.includes(sha(tokens[ANA])), false);
  assert.ok(!/push_tokens|token_hash/.test(text));
});

test("la console SQL de l'admin refuse les tables de push", async () => {
  const { runReadOnlySql } = await import("../lib/admin/sql-run");
  for (const t of ["push_tokens", "push_pending"]) {
    const r = await runReadOnlySql(`SELECT * FROM ${t}`);
    assert.equal(r.ok, false);
    assert.match(JSON.stringify(r), new RegExp(t));
  }
});

test("supprimer un cours efface ce qui l'attendait, sans toucher aux jetons ni aux autres cours", async () => {
  const other = await newCourse(ANA, "Cours a jeter");
  await push(ANA, other);
  const { deleteCourseWithData } = await import("../lib/course-deletion");
  const r = await deleteCourseWithData(ANA, other);
  assert.equal(r.ok, true, JSON.stringify(r));
  for (const t of ["push_pending", "upload_tickets"]) assert.equal(await rows(t, ANA, ` AND course = '${other}'`), 0, t);
  assert.equal(await rows("push_tokens", ANA), 1);
  assert.equal(await rows("push_pending", ANA, ` AND course = '${courses[ANA]}'`), 1);
});

test("supprimer le compte efface jetons, envois et lots ; le jeton ne vaut plus rien ; l'autre compte garde tout", async () => {
  const before = await Promise.all(TABLES.map((t) => rows(t, LEO)));
  const { deleteAccount } = await import("../lib/account-deletion");
  await deleteAccount(ANA);
  for (const t of TABLES) assert.equal(await rows(t, ANA), 0, t);
  assert.equal((await pushClient(tokens[ANA]).plan(courses[ANA], [])).status, 401);
  assert.deepEqual(await Promise.all(TABLES.map((t) => rows(t, LEO))), before);
  assert.equal((await pushClient(tokens[LEO]).plan(courses[LEO], [fact("cours/un.pdf", textPdf(`Cours de ${courses[LEO]}`))])).body.unchanged, 1);
});
