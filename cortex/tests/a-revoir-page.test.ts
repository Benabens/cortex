/**
 * LA PAGE DE RÉVISION MONTRE LA LISTE « À REVOIR » (21/12/2026) — par la route réelle `/api/revision` (PGlite, sans
 * modèle) et le rendu statique du panneau.
 *
 * Verrouillé : la route rend `to_review` sous le vrai nom du fichier (fiche > habituel > deviné), avec la date de la copie
 * et la liste en blocs md-blocks (jamais de HTML brut), même quand la banque de questions est vide ; null sans fichier ;
 * un autre compte reçoit 404 ; le panneau est replié quand la liste est longue, ouvert quand elle est courte, dit le nom
 * et la date, en français comme en anglais, et ne contient aucun HTML brut venu du fichier.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { NextRequest } from "next/server";
import { createElement } from "react";
import type { ToReviewView } from "../lib/method/folder-view";
import { renderIntl } from "./helpers/intl";

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-a-revoir-page-"));
const ENV: Record<string, string> = {
  CORTEX_DATA_DIR: DATA_DIR, DB_DRIVER: "postgres", DATABASE_URL: "pglite://memory", AUTH_ENABLED: "1",
  LLM_BASE_URL: "http://127.0.0.1:9/v1", MAX_GLOBAL_ASSIST_JOBS: "0", MAX_GLOBAL_JOBS: "0",
};
Object.assign(process.env, ENV);

const ALICE = "usr_alice_a_revoir_page";
const BOB = "usr_bob_a_revoir_page";
let COURSE = "";
let EMPTY_COURSE = "";

const note = (p: string, body: string) => `---\nmatiere: ARCH-1\ntype: a-revoir\nsemaine: -\nmaj: 2026-12-01\n---\n\n${body}\n`;
const LIST = "# À revoir avant l'exam\n- Les exceptions RISC-V : $mcause$\n\n<script>alert(1)</script>\n\n## Caches\n- Le TLB";

before(async () => {
  delete process.env.CORTEX_USER;
  const { ensureCoursesLoaded, reloadCourses } = await import("../lib/courses");
  await ensureCoursesLoaded();
  const { authRun } = await import("../db/auth-store");
  await authRun(`INSERT INTO users (id, email, name) VALUES (?,?,?)`, ALICE, "alice@example.com", "Alice");
  await authRun(`INSERT INTO users (id, email, name) VALUES (?,?,?)`, BOB, "bob@example.com", "Bob");
  const { buildCourseRow } = await import("../lib/course-create");
  const { insertCourse } = await import("../db/courses-store");
  const a = buildCourseRow({ name: "Architecture fictive", code: "ARCH-1", language: "fr" }, ALICE);
  const b = buildCourseRow({ name: "Réseaux fictifs", code: "NET-1", language: "fr" }, ALICE);
  await insertCourse(a);
  await insertCourse(b);
  await reloadCourses();
  COURSE = a.id;
  EMPTY_COURSE = b.id;
  const { inCourseOf } = await import("../lib/mcp/courses");
  const { syncNotes } = await import("../lib/method/notes");
  const { q } = await import("../db/q");
  await inCourseOf(ALICE, "ARCH-1", async () => {
    // Le nom de Ben, jamais noté dans la fiche : deviné à la première synchro.
    const r = await syncNotes([{ path: "notes/A-REVOIR-AVANT-EXAM.md", content: note("x", LIST) }]);
    assert.equal(r.rejected.length, 0, JSON.stringify(r.rejected));
    await q.run(`UPDATE course_notes SET updated_at = '2026-12-20 08:30:00' WHERE path = 'notes/A-REVOIR-AVANT-EXAM.md'`);
  });
});

after(async () => {
  const { closePostgres } = await import("../db/driver-postgres");
  await closePostgres();
  for (const k of Object.keys(ENV)) delete process.env[k];
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

type Rev = { source: string; to_review: ToReviewView | null; bank: { stats: { qcm: number; open: number } } };
async function revision(user: string, course: string): Promise<Response> {
  const { GET } = await import("../app/api/revision/route");
  return GET(new NextRequest(`http://cortex.test/api/revision?course=${course}`, { headers: { "x-cortex-user": user } }));
}

test("/api/revision : la liste « à revoir » sous son vrai nom, datée, en blocs, banque de questions vide comprise", async () => {
  const r = await revision(ALICE, COURSE);
  assert.equal(r.status, 200);
  const v = (await r.json()) as Rev;
  assert.equal(v.source, "empty", "aucune banque : la liste est quand même là");
  assert.equal(v.to_review?.path, "notes/A-REVOIR-AVANT-EXAM.md");
  assert.equal(v.to_review?.updated_at, "2026-12-20 08:30:00");
  assert.ok((v.to_review?.chars ?? 0) > 20);
  assert.ok(v.to_review?.blocks.some((b) => b.t === "heading"));
  assert.ok(v.to_review?.blocks.every((b) => ["heading", "para", "list", "code", "math", "quote", "table", "hr"].includes(b.t)), "uniquement des blocs md-blocks");
});

test("/api/revision : null sans fichier ; un autre compte reçoit 404", async () => {
  const none = (await (await revision(ALICE, EMPTY_COURSE)).json()) as Rev;
  assert.equal(none.to_review, null);
  assert.equal((await revision(BOB, COURSE)).status, 404);
});

test("panneau : court = ouvert, long = replié ; nom du fichier et date de la copie ; fr et en ; pas de HTML brut", async () => {
  const { ToReviewPanel } = await import("../components/method/ToReviewPanel");
  const { toReviewView } = await import("../lib/method/folder-view");
  const { inCourseOf } = await import("../lib/mcp/courses");
  const view = (await inCourseOf(ALICE, "ARCH-1", toReviewView))!;
  const fr = renderIntl(createElement(ToReviewPanel, { toReview: view }));
  assert.match(fr, /<details[^>]* open=""/, "liste courte : ouverte");
  assert.match(fr, /À revoir avant l’examen/);
  assert.match(fr, /notes\/A-REVOIR-AVANT-EXAM\.md · copie du /);
  assert.match(fr, /Caches/);
  assert.doesNotMatch(fr, /<script/);
  assert.match(fr, /&lt;script&gt;/, "le HTML du fichier est du texte échappé, jamais un élément");
  const en = renderIntl(createElement(ToReviewPanel, { toReview: view }), "en");
  assert.match(en, /To review before the exam/);
  assert.match(en, /copy of /);
  const long = renderIntl(createElement(ToReviewPanel, { toReview: { ...view, chars: 13_000 } }));
  assert.doesNotMatch(long, /<details[^>]* open=""/, "liste longue : repliée");
  assert.match(long, /<summary/, "dépliable");
});
