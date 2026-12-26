/**
 * LES VUES DE LA MÉTHODE DANS L'APP (phase 4, couche F : B24-B25) — par la route réelle, PGlite, sans modèle.
 *
 * Verrouillé : la vue du dossier liste les notes clés d'abord (ordre du dossier B5), écarte les copies de
 * conflit, date la dernière synchro depuis l'ordinateur (même sans changement ; une note écrite par Cortex
 * n'en est pas une, et une copie d'avant le journal des synchros retombe sur la dernière note reçue), rend
 * une note en blocs (jamais de HTML brut) et le journal avec ses règles classées ; un chemin hors du dossier
 * ne rend rien ; un autre compte reçoit 404 ; la réponse n'est jamais mise en cache. La prochaine action
 * d'une matière suit l'ordre de B18 : examen imminent, cours absent, aucune feuille, feuille suivante,
 * exercices ratés, annales.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { NextRequest } from "next/server";
import { nextAction, type CourseOverview } from "../lib/method/overview";
import { typeForPath } from "../lib/method/note-format";
import type { FolderView } from "../lib/method/folder-view";

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-views-"));
const ENV: Record<string, string> = {
  CORTEX_DATA_DIR: DATA_DIR, DB_DRIVER: "postgres", DATABASE_URL: "pglite://memory", AUTH_ENABLED: "1",
  LLM_BASE_URL: "http://127.0.0.1:9/v1", MAX_GLOBAL_ASSIST_JOBS: "0", MAX_GLOBAL_JOBS: "0",
};
Object.assign(process.env, ENV);

const ALICE = "usr_alice_views";
const BOB = "usr_bob_views";
let COURSE = "";
let BOB_COURSE = "";
const FILES: Record<string, string> = {
  "cours/cours-s09.md": "# Semaine 9\nLa loi $\\mathcal{B}(n,p)$.",
  "fiches/loi-binomiale.md": "# Box\n1. Reconnaître",
  "notes/journal-erreurs.md": [
    "# Journal d'erreurs",
    "- 2026-11-20 · Serie 3, ex. 2 — ✗ Var = np · ✓ np(1-p) · ⇒ Variance binomiale : $np(1-p)$ (×1)",
    "- 2026-11-22 · Serie 4, ex. 1 — ✗ P(A∩B) = P(A)P(B) · ✓ dépendants · ⇒ Vérifier l'indépendance (×3)",
  ].join("\n"),
  "notes/avancement.md": "# Avancement\n- Semaine 9 faite\n\n<script>alert(1)</script>",
};

const note = (p: string, body: string) => `---\nmatiere: PROB-1\ntype: ${typeForPath(p)}\nsemaine: ${p.startsWith("cours/") ? "9" : "-"}\nmaj: 2026-12-01\n---\n\n${body}\n`;

before(async () => {
  delete process.env.CORTEX_USER;
  const { ensureCoursesLoaded, reloadCourses } = await import("../lib/courses");
  await ensureCoursesLoaded();
  const { authRun } = await import("../db/auth-store");
  await authRun(`INSERT INTO users (id, email, name) VALUES (?,?,?)`, ALICE, "alice@example.com", "Alice");
  await authRun(`INSERT INTO users (id, email, name) VALUES (?,?,?)`, BOB, "bob@example.com", "Bob");
  const { buildCourseRow } = await import("../lib/course-create");
  const { insertCourse } = await import("../db/courses-store");
  const row = buildCourseRow({ name: "Probabilités", code: "PROB-1", language: "fr" }, ALICE);
  await insertCourse(row);
  const other = buildCourseRow({ name: "Algèbre", code: "ALG-1", language: "fr" }, BOB);
  await insertCourse(other);
  await reloadCourses();
  COURSE = row.id;
  BOB_COURSE = other.id;

  const { inCourseOf } = await import("../lib/mcp/courses");
  const { syncNotes, writeNote } = await import("../lib/method/notes");
  const { q } = await import("../db/q");
  await inCourseOf(ALICE, "PROB-1", async () => {
    // Synchro de l'ordinateur à t0, puis une note écrite par Cortex (téléphone, web) plus tard : la synchro reste t0.
    const r = await syncNotes(Object.entries(FILES).map(([p, body]) => ({ path: p, content: note(p, body) })));
    assert.equal(r.rejected.length, 0, JSON.stringify(r.rejected));
    await q.run(`UPDATE course_notes SET updated_at = '2026-12-01 08:00:00'`);
    await q.run(`UPDATE notes_syncs SET at = '2026-12-01 08:00:00'`);
    await writeNote("notes/a-revoir.md", note("notes/a-revoir.md", "# À revoir\n- Série 4, ex. 1"));
    await q.run(`UPDATE course_notes SET updated_at = '2026-12-01 20:00:00' WHERE path = 'notes/a-revoir.md'`);
    await q.run(
      `INSERT INTO course_notes (path, content, type, matiere, semaine, maj, hash, bytes, updated_at, mtime, origin)
       VALUES ('notes/avancement.conflit-2026-12-01.md', 'ancienne version', 'conflit', 'PROB-1', NULL, '2026-12-01', 'x', 16, '2026-12-01 09:00:00', NULL, 'local')`,
    );
  });
});

after(async () => {
  const { closePostgres } = await import("../db/driver-postgres");
  await closePostgres();
  for (const k of Object.keys(ENV)) delete process.env[k];
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

async function view(user: string, course: string, p?: string): Promise<Response> {
  const { GET } = await import("../app/api/notes/route");
  const qs = new URLSearchParams({ course, ...(p ? { path: p } : {}) });
  return GET(new NextRequest(`http://cortex.test/api/notes?${qs}`, { headers: { "x-cortex-user": user } }));
}

test("dossier : notes clés d'abord dans l'ordre du dossier, sans copie de conflit, synchro = dernier envoi de l'ordinateur", async () => {
  const r = await view(ALICE, COURSE);
  assert.equal(r.status, 200);
  assert.match(r.headers.get("cache-control") ?? "", /no-store/);
  const v = (await r.json()) as FolderView;
  assert.deepEqual(v.notes.map((n) => n.path), [
    "notes/avancement.md", "notes/a-revoir.md", "notes/journal-erreurs.md", "cours/cours-s09.md", "fiches/loi-binomiale.md",
  ]);
  assert.deepEqual(v.notes.map((n) => n.key), [true, true, true, false, false]);
  assert.equal(v.notes[3].semaine, 9);
  assert.equal(v.last_sync, "2026-12-01 08:00:00", "la note écrite par Cortex à 20 h n'est pas une synchro");
  assert.equal(v.method.allowed, true, "facturation inactive (BILLING_ENABLED absent) : la méthode reste ouverte");
});

test("dossier : D9 — la méthode est fermée au gratuit avec la facturation active, ouverte quand la règle est coupée", async () => {
  process.env.BILLING_ENABLED = "1";
  try {
    const closed = (await (await view(ALICE, COURSE)).json()) as FolderView;
    assert.equal(closed.method.allowed, false, "compte gratuit, facturation active : pas la méthode");
  } finally {
    delete process.env.BILLING_ENABLED;
  }
  const open = (await (await view(ALICE, COURSE)).json()) as FolderView;
  assert.equal(open.method.allowed, true, "règle coupée : la méthode reste ouverte");
});

test("dossier : une synchro sans changement date la synchro ; sans journal des synchros, la dernière note reçue", async () => {
  const { inCourseOf } = await import("../lib/mcp/courses");
  const { syncNotes } = await import("../lib/method/notes");
  const { q } = await import("../db/q");
  const before = Date.now() - 2000;
  await inCourseOf(ALICE, "PROB-1", async () => {
    const r = await syncNotes(Object.entries(FILES).map(([p, body]) => ({ path: p, content: note(p, body) })));
    assert.equal(r.unchanged.length, Object.keys(FILES).length);
  });
  const synced = ((await (await view(ALICE, COURSE)).json()) as FolderView).last_sync ?? "";
  assert.ok(new Date(`${synced.replace(" ", "T")}Z`).getTime() >= before, `synchro du moment, pas ${synced}`);

  await inCourseOf(ALICE, "PROB-1", () => q.run(`DELETE FROM notes_syncs`));
  assert.equal(((await (await view(ALICE, COURSE)).json()) as FolderView).last_sync, "2026-12-01 08:00:00");
});

test("dossier : la première note est rendue en blocs, le HTML reste du texte", async () => {
  const v = (await (await view(ALICE, COURSE)).json()) as FolderView;
  assert.equal(v.file?.path, "notes/avancement.md");
  assert.equal(v.file?.rules, null);
  assert.equal(v.file?.blocks[0].t, "heading");
  const raw = JSON.stringify(v.file?.blocks);
  assert.ok(raw.includes("<script>alert(1)</script>"), "le HTML est gardé comme texte");
  assert.ok(!v.file?.blocks.some((b) => !["heading", "para", "list", "code", "math", "quote", "table", "hr"].includes(b.t)));
});

test("dossier : le journal arrive avec ses règles classées par coût ; la copie de Cortex est marquée", async () => {
  const j = (await (await view(ALICE, COURSE, "notes/journal-erreurs.md")).json()) as FolderView;
  assert.deepEqual(j.file?.rules?.map((r) => [r.count, r.where]), [[3, "Serie 4, ex. 1"], [1, "Serie 3, ex. 2"]]);
  assert.equal(j.file?.origin, "local");
  const a = (await (await view(ALICE, COURSE, "notes/a-revoir.md")).json()) as FolderView;
  assert.equal(a.file?.origin, "cortex", "écrite par Cortex : à rapatrier");
});

test("dossier : les noms que la fiche donne au journal d'erreurs et à « à revoir » de CE cours arrivent avec la vue, pour le dossier lu dans le navigateur", async () => {
  const { patchProfile } = await import("../lib/method/profile");
  const keyFiles = async (user: string, course: string) => ((await (await view(user, course)).json()) as { key_files: unknown }).key_files;
  assert.deepEqual(await keyFiles(ALICE, COURSE), { error_log: null, to_review: null }, "rien dans la fiche : la règle du nom décide");
  await patchProfile(ALICE, [{ key: "courses.prob-1.files.error_log", value: "faiblesses.md", provenance: "declared" }]);
  assert.deepEqual(await keyFiles(ALICE, COURSE), { error_log: "faiblesses.md", to_review: null });
  assert.deepEqual(await keyFiles(BOB, BOB_COURSE), { error_log: null, to_review: null }, "la fiche d'un autre compte ne compte pas");
});

test("dossier : un chemin hors du dossier (conflit, traversée, inconnu) ne rend aucune note", async () => {
  for (const p of ["notes/avancement.conflit-2026-12-01.md", "../../etc/passwd", "notes/absente.md", "x".repeat(400)]) {
    const v = (await (await view(ALICE, COURSE, p)).json()) as FolderView;
    if (p.length > 160) assert.equal(v.file?.path, "notes/avancement.md", "chemin trop long : ignoré");
    else assert.equal(v.file, null, p);
  }
});

async function localRead(user: string, course: string, body: unknown): Promise<Response> {
  const { POST } = await import("../app/api/notes/local/route");
  return POST(new NextRequest(`http://cortex.test/api/notes/local?course=${encodeURIComponent(course)}`, {
    method: "POST", headers: { "x-cortex-user": user, "content-type": "application/json" }, body: JSON.stringify(body),
  }));
}

test("dossier local : le drapeau CORTEX_LOCAL_FOLDER est dit à la page, coupé par défaut", async () => {
  assert.equal(((await (await view(ALICE, COURSE)).json()) as FolderView).method.local_folder, false);
  process.env.CORTEX_LOCAL_FOLDER = "1";
  try {
    assert.equal(((await (await view(ALICE, COURSE)).json()) as FolderView).method.local_folder, true);
  } finally {
    delete process.env.CORTEX_LOCAL_FOLDER;
  }
});

test("dossier local : l'app note la date de lecture du dossier, sans aucun contenu ; une par heure au plus", async () => {
  process.env.CORTEX_LOCAL_FOLDER = "1";
  try {
    assert.equal((await localRead(ALICE, COURSE, { files: 12, content: "# mes notes" })).status, 400, "un contenu de note n'est jamais accepté");
    assert.equal((await localRead(ALICE, COURSE, { files: -1 })).status, 400);
    assert.equal((await localRead(ALICE, BOB_COURSE, { files: 3 })).status, 404, "le cours d'un autre compte");
    const first = await localRead(ALICE, COURSE, { files: 12 });
    assert.equal(first.status, 200);
    const { read_at } = (await first.json()) as { read_at: string };
    assert.match(read_at, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
    assert.equal((await localRead(ALICE, COURSE, { files: 13 })).status, 200);
    const { inCourseOf } = await import("../lib/mcp/courses");
    const { q } = await import("../db/q");
    const rows = await inCourseOf(ALICE, "PROB-1", () => q.all<{ files: number }>(`SELECT files FROM notes_local_reads`));
    assert.deepEqual(rows.map((r) => r.files), [12], "relu dans l'heure : rien de plus en base");
  } finally {
    delete process.env.CORTEX_LOCAL_FOLDER;
  }
  assert.equal((await localRead(ALICE, COURSE, { files: 1 })).status, 404, "drapeau coupé : la route n'existe pas");
});

test("dossier : le cours d'un autre compte reste invisible", async () => {
  assert.equal((await view(BOB, COURSE)).status, 404);
  const empty = (await (await view(BOB, BOB_COURSE)).json()) as FolderView;
  assert.deepEqual([empty.notes, empty.last_sync, empty.file], [[], null, null]);
});

const course = (over: Partial<CourseOverview>): CourseOverview => ({
  course: { cortex_id: "c", profile_id: "c", name: "C", code: null },
  exam: { date: "2027-01-20", days_left: 30 },
  sheets: { total: 4, worked: 2, missed_exercises: 0, next_sheet: { id: 3, title: "Série 3", next_exercise: 1, exercises_done: 0, exercises_total: 4 } },
  last_exercise: null, weeks: { current: 10, covered: 9, behind: 1 }, hours_needed: 6,
  risk: "low", points_per_hour: null, credits: null, grade_goal: null,
  ...over,
} as CourseOverview);

test("prochaine action : l'ordre de B18, de l'examen imminent aux annales", () => {
  const sheets = (s: Partial<NonNullable<CourseOverview["sheets"]>>) => ({ total: 4, worked: 4, declared_done: 0, missed_exercises: 0, next_sheet: null, ...s });
  assert.deepEqual(nextAction(course({ exam: { date: "2026-12-05", days_left: 3 }, sheets: null })), { kind: "exam_soon", days: 3 });
  assert.deepEqual(nextAction(course({ exam: { date: "2026-12-06", days_left: 4 }, sheets: null })), { kind: "not_on_cortex" });
  assert.deepEqual(nextAction(course({ sheets: sheets({ total: 0, worked: 0 }) })), { kind: "no_sheets" });
  const serie3 = { id: 3, title: "Série 3", next_exercise: 1, exercises_done: 0, exercises_skipped: 0, exercises_total: 4 };
  assert.deepEqual(nextAction(course({ sheets: sheets({ missed_exercises: 2, next_sheet: serie3 }) })), { kind: "next_sheet", sheet: { id: 3, title: "Série 3" }, exercise: 1 });
  assert.deepEqual(nextAction(course({ sheets: sheets({ missed_exercises: 2 }) })), { kind: "redo_missed", missed: 2 });
  assert.deepEqual(nextAction(course({ exam: { date: null, days_left: null }, sheets: sheets({}) })), { kind: "past_exams" });
});

test("prochaine action : une feuille commencée se finit avant la suivante (décision de Ben du 15/12), et la page Semestre le dit dans les deux langues", async () => {
  const started = { id: 3, title: "Série 3", next_exercise: 2, exercises_done: 1, exercises_skipped: 1, exercises_total: 4 };
  const c = course({ sheets: { total: 4, worked: 2, declared_done: 0, missed_exercises: 1, next_sheet: started } });
  assert.deepEqual(nextAction(c), { kind: "continue_sheet", sheet: { id: 3, title: "Série 3" }, exercise: 2, done: 1, skipped: 1, total: 4 });
  // Sauté seulement (décision du 16/12) : la feuille n'est pas commencée, un saut n'est pas un exercice fait.
  const onlySkipped = { id: 3, title: "Série 3", next_exercise: 2, exercises_done: 0, exercises_skipped: 1, exercises_total: 4 };
  assert.equal(nextAction(course({ sheets: { total: 4, worked: 2, declared_done: 0, missed_exercises: 0, next_sheet: onlySkipped } })).kind, "next_sheet");
  // Numérotation continue : la feuille suivante commence à son premier exercice, pas forcément au 1.
  const serie4 = { id: 4, title: "Série 4", next_exercise: 6, exercises_done: 0, exercises_skipped: 0, exercises_total: 3 };
  assert.deepEqual(nextAction(course({ sheets: { total: 4, worked: 3, declared_done: 0, missed_exercises: 0, next_sheet: serie4 } })), { kind: "next_sheet", sheet: { id: 4, title: "Série 4" }, exercise: 6 });
  for (const locale of ["fr", "en"]) {
    const messages = JSON.parse(fs.readFileSync(path.join(process.cwd(), "messages", `${locale}.json`), "utf8"));
    const { continue_sheet: cont, next_sheet: next } = messages.semester.action as Record<string, string>;
    for (const v of ["title", "n", "done", "skipped", "total"]) assert.match(cont ?? "", new RegExp(`\\{${v}[,}]`), `${locale} : ${v} dans « ${cont} »`);
    for (const v of ["title", "n"]) assert.match(next ?? "", new RegExp(`\\{${v}[,}]`), `${locale} : ${v} dans « ${next} »`);
  }
});
