/**
 * LA SÉRIE DANS L'APP (décision de Ben du 16/12) — par les routes réelles, PGlite, sans modèle.
 *
 * Verrouillé : la page série lit la série demandée (sinon la première pas finie) avec l'état de chaque exercice
 * (à faire, tenté, sauté) et la liste des séries du cours ; l'étudiant saute un exercice ou le remet à faire, et
 * la série sautée jusqu'au bout est finie ; sauter est réservé à Pro avec la facturation active (lire reste
 * permis) ; un numéro absent de la série est refusé ; le cours d'un autre compte reste invisible.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { NextRequest } from "next/server";

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-serie-"));
const ENV: Record<string, string> = {
  CORTEX_DATA_DIR: DATA_DIR, DB_DRIVER: "postgres", DATABASE_URL: "pglite://memory", AUTH_ENABLED: "1",
  LLM_BASE_URL: "http://127.0.0.1:9/v1", MAX_GLOBAL_ASSIST_JOBS: "0", MAX_GLOBAL_JOBS: "0",
};
Object.assign(process.env, ENV);

const ALICE = "usr_alice_serie";
const BOB = "usr_bob_serie";
let COURSE = "";
const SHEETS: number[] = [];

type Status = "todo" | "attempted" | "skipped";
type SheetPage = {
  method: { allowed: boolean };
  sheets: Array<{ id: number; title: string; finished: boolean }>;
  sheet: { id: number; title: string } | null;
  exercises: Array<{ n: number; label: string; status: Status }>;
};

before(async () => {
  delete process.env.CORTEX_USER;
  const { ensureCoursesLoaded, reloadCourses } = await import("../lib/courses");
  await ensureCoursesLoaded();
  const { authRun } = await import("../db/auth-store");
  await authRun(`INSERT INTO users (id, email, name) VALUES (?,?,?)`, ALICE, "alice@example.com", "Alice");
  await authRun(`INSERT INTO users (id, email, name) VALUES (?,?,?)`, BOB, "bob@example.com", "Bob");
  const { buildCourseRow } = await import("../lib/course-create");
  const { insertCourse } = await import("../db/courses-store");
  const row = buildCourseRow({ name: "Thermodynamique", code: "THE-2", language: "fr" }, ALICE);
  await insertCourse(row);
  await reloadCourses();
  COURSE = row.id;
  const { inCourseOf } = await import("../lib/mcp/courses");
  const { q } = await import("../db/q");
  const { recordAttempt } = await import("../lib/method/exercises");
  await inCourseOf(ALICE, "THE-2", async () => {
    await q.ensureTable("sources");
    await q.ensureTable("items");
    for (const [title, text] of [
      ["serie-01.md", "Exercice 1 : Gaz parfait.\nExercice 2 : Détente isotherme.\nExercice 3 (bonus) : Cycle de Stirling."],
      ["serie-02.md", "Exercice 4 : Machine de Carnot.\nExercice 5 : Entropie d'un mélange."],
    ]) {
      const sid = Number(await q.insert(`INSERT INTO sources (type, title, path, year, recency_weight) VALUES (?,?,?,?,1)`, "serie", title, `series/${title}`, null));
      await q.insert(`INSERT INTO items (source_id, type, title, text) VALUES (?,?,?,?)`, sid, "page", title, text);
      SHEETS.push(sid);
    }
    await recordAttempt(SHEETS[0], 1, { kind: "self", verdict: "correct" });
  });
});

after(async () => {
  const { closePostgres } = await import("../db/driver-postgres");
  await closePostgres();
  for (const k of Object.keys(ENV)) delete process.env[k];
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

async function page(user: string, sheet?: number): Promise<Response> {
  const { GET } = await import("../app/api/exercises/sheet/route");
  const qs = new URLSearchParams({ course: COURSE, ...(sheet ? { sheet: String(sheet) } : {}) });
  return GET(new NextRequest(`http://cortex.test/api/exercises/sheet?${qs}`, { headers: { "x-cortex-user": user } }));
}

async function skip(user: string, body: unknown, lang = "fr"): Promise<Response> {
  const { POST } = await import("../app/api/exercises/skip/route");
  return POST(new NextRequest(`http://cortex.test/api/exercises/skip?course=${encodeURIComponent(COURSE)}`, {
    method: "POST", body: JSON.stringify(body),
    headers: { "x-cortex-user": user, "content-type": "application/json", "accept-language": lang },
  }));
}

const statuses = (p: SheetPage) => p.exercises.map((e) => [e.n, e.status]);

test("page série : sans série demandée, la première pas finie, l'état de chaque exercice et la liste des séries", async () => {
  const r = await page(ALICE);
  assert.equal(r.status, 200);
  assert.match(r.headers.get("cache-control") ?? "", /no-store/);
  const p = (await r.json()) as SheetPage;
  assert.equal(p.method.allowed, true);
  assert.deepEqual(p.sheet, { id: SHEETS[0], title: "serie-01" });
  assert.deepEqual(statuses(p), [[1, "attempted"], [2, "todo"], [3, "todo"]]);
  assert.match(p.exercises[2].label, /Exercice 3/);
  assert.deepEqual(p.sheets.map((s) => [s.title, s.finished]), [["serie-01", false], ["serie-02", false]]);
});

test("page série : sauter puis remettre à faire ; la série sautée jusqu'au bout est finie, sans rien compter comme fait", async () => {
  for (const n of [2, 3]) {
    const r = await skip(ALICE, { sheet: SHEETS[0], exercise: n });
    assert.equal(r.status, 200);
    assert.equal(((await r.json()) as { status: Status }).status, "skipped");
  }
  let p = (await (await page(ALICE, SHEETS[0])).json()) as SheetPage;
  assert.deepEqual(statuses(p), [[1, "attempted"], [2, "skipped"], [3, "skipped"]]);
  assert.deepEqual(p.sheets.map((s) => s.finished), [true, false]);
  // Plus rien à faire dans la série 1 : la page sans série demandée ouvre la suivante.
  assert.equal(((await (await page(ALICE)).json()) as SheetPage).sheet?.title, "serie-02");

  const back = await skip(ALICE, { sheet: SHEETS[0], exercise: 3, skip: false });
  assert.equal(((await back.json()) as { status: Status }).status, "todo");
  p = (await (await page(ALICE, SHEETS[0])).json()) as SheetPage;
  assert.deepEqual(statuses(p), [[1, "attempted"], [2, "skipped"], [3, "todo"]]);
  assert.deepEqual(p.sheets.map((s) => s.finished), [false, false]);
});

test("page série : un numéro absent de la série ou une demande mal formée est refusé, dans la langue de l'écran", async () => {
  const missing = await skip(ALICE, { sheet: SHEETS[0], exercise: 9 }, "en");
  assert.equal(missing.status, 404);
  assert.equal(((await missing.json()) as { code: string }).code, "sheet_exercise_not_found");
  for (const body of [{ sheet: SHEETS[0] }, { sheet: "x", exercise: 1 }, { sheet: SHEETS[0], exercise: 1, skip: "oui" }]) {
    const bad = await skip(ALICE, body);
    assert.equal(bad.status, 400, JSON.stringify(body));
    assert.equal(((await bad.json()) as { code: string }).code, "exercise_skip_invalid");
  }
});

test("page série : D9 — sauter est réservé à Pro avec la facturation active ; lire la série reste permis", async () => {
  process.env.BILLING_ENABLED = "1";
  try {
    const r = await skip(ALICE, { sheet: SHEETS[0], exercise: 3 });
    assert.equal(r.status, 403);
    assert.equal(((await r.json()) as { code: string }).code, "method_pro_required");
    const p = (await (await page(ALICE, SHEETS[0])).json()) as SheetPage;
    assert.equal(p.method.allowed, false);
    assert.deepEqual(statuses(p), [[1, "attempted"], [2, "skipped"], [3, "todo"]], "rien n'a été marqué");
  } finally {
    delete process.env.BILLING_ENABLED;
  }
});

test("page série : le cours d'un autre compte reste invisible", async () => {
  assert.equal((await page(BOB)).status, 404);
  assert.equal((await skip(BOB, { sheet: SHEETS[0], exercise: 2, skip: false })).status, 404);
});

test("page série : chaque texte de la page existe en français et en anglais", () => {
  const keys = (o: Record<string, unknown>, pre = ""): string[] => Object.entries(o).flatMap(([k, v]) => (v && typeof v === "object" ? keys(v as Record<string, unknown>, `${pre}${k}.`) : [`${pre}${k}`]));
  const load = (l: string) => JSON.parse(fs.readFileSync(path.join(process.cwd(), "messages", `${l}.json`), "utf8"));
  const [fr, en] = [load("fr"), load("en")];
  assert.ok(fr.sheet && en.sheet, "espace de noms « sheet »");
  assert.deepEqual(keys(fr.sheet).sort(), keys(en.sheet).sort());
  for (const k of ["status.todo", "status.attempted", "status.skipped", "skip", "unskip"]) assert.ok(keys(fr.sheet).includes(k), k);
  for (const l of [fr, en]) for (const code of ["method_pro_required", "exercise_skip_invalid"]) assert.ok(l.errors[code], code);
});
