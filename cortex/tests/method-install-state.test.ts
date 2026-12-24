/**
 * L'ÉTAT D'INSTALLATION DE LA MÉTHODE (page Méthode, box « Installation ») — calculé depuis la fiche et
 * les copies de notes, sans nouvelle source de vérité.
 *
 * Verrouillé : fiche vide = rien d'installé ; une réponse « student. » ou « tech. » = commencée (même règle que
 * le premier contact, lib/method/first-contact) ;
 * `tech.onboarding_steps_done` vrai (booléen ou chaîne "true") = installée ; chemin du dossier local
 * rendu tel que la fiche le dit, ou null ; les matières sont celles de la fiche, reliées à leur cours
 * Cortex (par `cortex_course` ou par le même nom), avec la date de dernière synchro (null = jamais) ;
 * une matière de la fiche sans cours Cortex reste listée, sans cours ni synchro. Le chargeur lit la vraie
 * fiche et la vraie copie des notes (PGlite).
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { installState } from "../lib/method/install-state";
import type { FieldValue, Profile } from "../lib/method/profile";

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-install-"));
const ENV: Record<string, string> = {
  CORTEX_DATA_DIR: DATA_DIR, DB_DRIVER: "postgres", DATABASE_URL: "pglite://memory", AUTH_ENABLED: "1",
  LLM_BASE_URL: "http://127.0.0.1:9/v1", MAX_GLOBAL_ASSIST_JOBS: "0", MAX_GLOBAL_JOBS: "0",
};
Object.assign(process.env, ENV);

const profile = (fields: Record<string, FieldValue>): Profile => ({
  fields: Object.fromEntries(Object.entries(fields).map(([k, value]) => [k, { value, provenance: "declared" as const, at: "2026-12-01 08:00:00" }])),
  updated_at: "2026-12-01 08:00:00",
});

test("fiche vide : rien d'installé, ni dossier ni matière", () => {
  assert.deepEqual(installState(profile({}), []), { status: "none", localFolder: null, courses: [], toUpdate: 0 });
});

test("onboarding commencé mais pas fini : « started », même avec des réponses déjà enregistrées", () => {
  const s = installState(profile({ "student.first_name": "Léa", "tech.onboarding_started_at": "2026-12-10", "tech.onboarding_steps_done": false }), []);
  assert.equal(s.status, "started");
});

test("une première réponse de l'étudiant suffit à faire une installation commencée, comme pour le premier contact (test d'installation du 14/12 : rien n'écrit onboarding_started_at)", () => {
  assert.equal(installState(profile({ "student.first_name": "Léa" }), []).status, "started");
  assert.equal(installState(profile({ "tech.assistants": "Claude Code" }), []).status, "started");
  assert.equal(installState(profile({ "work.hint_level": "light" }), []).status, "none", "ni « student. » ni « tech. » : pas encore l'onboarding");
});

test("onboarding fini : booléen true ou chaîne \"true\", le chemin du dossier tel quel", () => {
  assert.deepEqual(installState(profile({ "tech.onboarding_steps_done": true, "tech.local_folder": "~/Cortex/" }), []),
    { status: "done", localFolder: "~/Cortex/", courses: [], toUpdate: 0 });
  assert.equal(installState(profile({ "tech.onboarding_steps_done": "true", "tech.onboarding_started_at": "2026-12-10" }), []).status, "done");
  assert.equal(installState(profile({ "tech.onboarding_steps_done": "yes" }), []).status, "started", "« yes » n'est pas fini, mais l'installation a commencé");
});

test("chemin absent ou vide : null (Cortex n'invente pas ~/Cortex/)", () => {
  assert.equal(installState(profile({ "tech.onboarding_steps_done": true }), []).localFolder, null);
  assert.equal(installState(profile({ "tech.onboarding_steps_done": true, "tech.local_folder": "  " }), []).localFolder, null);
});

test("matières de la fiche reliées à leur cours Cortex (cortex_course ou même identifiant), avec leur dernière synchro (null = jamais)", () => {
  const p = profile({
    "tech.onboarding_steps_done": true,
    "courses.proba.name": "Probabilités", "courses.proba.code": "MATH-232", "courses.proba.cortex_course": "math-232",
    "courses.math-203.name": "Analyse III", "courses.math-203.code": "MATH-203",
  });
  const s = installState(p, [
    { id: "math-232", name: "Probabilités et statistique", examCode: "MATH-232", lastSync: "2026-12-09 18:30:00" },
    { id: "math-203", name: "Analyse III", examCode: "MATH-203", lastSync: null },
    { id: "cs-202", name: "Systèmes", examCode: "CS-202", lastSync: "2026-12-01 10:00:00" },
  ]);
  assert.deepEqual(s.courses, [
    { profileId: "math-203", cortexId: "math-203", name: "Analyse III", code: "MATH-203", lastSync: null },
    { profileId: "proba", cortexId: "math-232", name: "Probabilités", code: "MATH-232", lastSync: "2026-12-09 18:30:00" },
  ], "cs-202 n'est pas dans la fiche : pas une matière de la méthode");
  assert.equal(s.toUpdate, 1, "Analyse III n'a jamais été synchronisée : l'installation est à mettre à jour");
});

test("matière de la fiche sans cours Cortex : listée, sans cours ni synchro", () => {
  const s = installState(profile({ "courses.algo.name": "Algorithmique", "tech.onboarding_steps_done": true }), [
    { id: "math-232", name: "Probabilités", examCode: "MATH-232", lastSync: "2026-12-09 18:30:00" },
  ]);
  assert.deepEqual(s.courses, [{ profileId: "algo", cortexId: null, name: "Algorithmique", code: null, lastSync: null }]);
  assert.equal(s.toUpdate, 1, "une matière pas encore sur Cortex est à mettre à jour");
});

// ── Chargeur : la vraie fiche et la vraie copie des notes ─────────────────────────────────────────

const ALICE = "usr_alice_install";
const BOB = "usr_bob_install";
let COURSE = "";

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
  await reloadCourses();
  COURSE = row.id;
});

after(async () => {
  const { closePostgres } = await import("../db/driver-postgres");
  await closePostgres();
  for (const k of Object.keys(ENV)) delete process.env[k];
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

test("chargeur : fiche + synchro réelle du cours relié ; un autre compte ne voit rien", async () => {
  const { loadInstallState } = await import("../lib/method/install-state");
  const { patchProfile } = await import("../lib/method/profile");
  await patchProfile(ALICE, [
    { key: "tech.onboarding_started_at", value: "2026-12-10", provenance: "declared" },
    { key: "tech.local_folder", value: "~/Cortex/", provenance: "declared" },
    { key: "courses.prob.name", value: "Probabilités", provenance: "declared" },
    { key: "courses.prob.cortex_course", value: "PROB-1", provenance: "declared" },
  ]);
  let s = await loadInstallState(ALICE);
  assert.equal(s.status, "started");
  assert.deepEqual(s.courses, [{ profileId: "prob", cortexId: COURSE, name: "Probabilités", code: "PROB-1", lastSync: null }]);

  const { inCourseOf } = await import("../lib/mcp/courses");
  const { syncNotes } = await import("../lib/method/notes");
  const { q } = await import("../db/q");
  await inCourseOf(ALICE, "PROB-1", async () => {
    const r = await syncNotes([{ path: "notes/avancement.md", content: "---\nmatiere: PROB-1\ntype: avancement\nsemaine: -\nmaj: 2026-12-10\n---\n\n# Avancement\n" }]);
    assert.equal(r.rejected.length, 0, JSON.stringify(r.rejected));
    await q.run(`UPDATE notes_syncs SET at = '2026-12-10 21:00:00'`);
  });
  await patchProfile(ALICE, [{ key: "tech.onboarding_steps_done", value: true, provenance: "declared" }]);
  s = await loadInstallState(ALICE);
  assert.deepEqual(s, {
    status: "done", localFolder: "~/Cortex/",
    courses: [{ profileId: "prob", cortexId: COURSE, name: "Probabilités", code: "PROB-1", lastSync: "2026-12-10 21:00:00" }],
    toUpdate: 0,
  });

  assert.deepEqual(await loadInstallState(BOB), { status: "none", localFolder: null, courses: [], toUpdate: 0 });
});
