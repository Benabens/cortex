/**
 * LA LISTE « À REVOIR » PART AUSSI DANS LA SYNCHRO LÉGÈRE (décision de Ben, 21/12/2026, remplace celle du 16/12 :
 * « deux fichiers seulement »). Vu d'un vrai client MCP (jeton OAuth réel, PGlite), sans modèle.
 *
 * Verrouillé :
 *   - `sync_only` (start_session) rend avancement, le journal ET la liste « à revoir » sous leur vrai nom
 *     (fiche > habituel) ; sync_course la reçoit (envoi direct comme plan {chemin, hash}), les autres notes restent
 *     refusées `local_only` ;
 *   - un cours sans AUCUNE copie ni nom dans la fiche : `notes/A-REVOIR-AVANT-EXAM.md` (nom courant) est reconnu à
 *     la première synchro (c'est le cas de Ben) ;
 *   - le kit de révision rend la vraie liste (≈ 13 000 caractères) sans la perdre, et dit quand il coupe, sans jamais
 *     dépasser le plafond de résultat des outils (cheat sheet comprise).
 */
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import type { Client } from "@modelcontextprotocol/client";
import { callTool as call, mcpClient as mcp, toolOut as out, type ToolResult } from "./helpers/mcp-client";

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-a-revoir-"));
const ENV: Record<string, string> = {
  CORTEX_DATA_DIR: DATA_DIR, DB_DRIVER: "postgres", DATABASE_URL: "pglite://memory", MCP_ENABLED: "1", AUTH_URL: "https://cortex.test",
  LLM_BASE_URL: "http://127.0.0.1:9/v1", MAX_GLOBAL_ASSIST_JOBS: "0", MAX_GLOBAL_JOBS: "0", LLM_PROVIDER: "openai-compatible",
  CORTEX_LOCAL_FOLDER: "1",
};
Object.assign(process.env, ENV);

const BEN = "usr_ben_a_revoir";
let ben: Client;

const errorCode = (r: ToolResult) => (r._meta?.["com.cortexexam/error"] as { code?: string } | undefined)?.code;
const sha = (s: string) => crypto.createHash("sha256").update(s, "utf8").digest("hex");
const d = (key: string, value: string) => ({ key, value, provenance: "declared" });
const note = (type: string, body: string) => `---\nmatiere: CS-200\ntype: ${type}\nsemaine: -\nmaj: 2026-12-01\n---\n\n${body}\n`;
const sync = (course: string, files: Array<{ path: string; content?: string; hash?: string }>) => call(ben, "sync_course", { course, files });
const reads = async (course: string) => {
  const { inCourseOf } = await import("../lib/mcp/courses");
  const { recordLocalRead } = await import("../lib/method/local-reads");
  await inCourseOf(BEN, course, () => recordLocalRead(5));
};

before(async () => {
  delete process.env.CORTEX_USER;
  const { ensureCoursesLoaded } = await import("../lib/courses");
  await ensureCoursesLoaded();
  const { authRun } = await import("../db/auth-store");
  await authRun(`INSERT INTO users (id, email, name) VALUES (?,?,?)`, BEN, "ben@example.com", "Ben");
  ben = await mcp(BEN);
  for (const [name, code] of [["Computer Architecture", "CS-200"], ["Systèmes", "CS-201"], ["Probabilités", "PROB-1"], ["Réseaux", "NET-1"]]) {
    out(await call(ben, "create_course", { name, code }));
    await reads(code);
  }
});

after(async () => {
  await ben?.close();
  const { closePostgres } = await import("../db/driver-postgres");
  await closePostgres();
  for (const k of Object.keys(ENV)) delete process.env[k];
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

type Session = { sync_only: string[] | null; courses: Array<{ course: { id: string; label: string }; sync_only: string[] | null }> };
type Sync = { stored: string[]; unchanged: string[]; rejected: Array<{ path: string; code: string }>; warnings: Array<{ path: string; code: string }>; to_send?: string[] };
type Kit = { to_review: { path: string; text: string; clipped: boolean } | null };

/** La liste de Ben a la forme du vrai fichier : ≈ 13 000 caractères, des accents, des titres, des puces. */
const bigList = (chars: number) => {
  let s = "# À revoir avant l'exam\n";
  for (let i = 1; s.length < chars; i++) s += `\n## Chapitre ${i}\n- Les exceptions RISC-V : mcause, mepc, mtvec (révision ${i}) — à refaire à la main\n- Le TLB et la mémoire virtuelle, cas ${i} : défaut de page\n`;
  return s.slice(0, chars);
};

test("start_session : sync_only liste la liste « à revoir » sous son nom habituel, et sous celui de la fiche", async () => {
  const s = out<Session>(await call(ben, "start_session", { role: "exercises", course: "CS-200" }));
  assert.deepEqual(s.sync_only, ["notes/avancement.md", "notes/journal-erreurs.md", "notes/a-revoir.md"]);
  out(await call(ben, "update_student_profile", { changes: [d("courses.net-1.cortex_course", "NET-1"), d("courses.net-1.files.to_review", "A-REVOIR-AVANT-EXAM.md")] }));
  const named = out<Session>(await call(ben, "start_session", { role: "exercises", course: "NET-1" }));
  assert.deepEqual(named.sync_only, ["notes/avancement.md", "notes/journal-erreurs.md", "A-REVOIR-AVANT-EXAM.md"]);
  const all = out<Session>(await call(ben, "start_session", { role: "orchestrator" }));
  assert.deepEqual(all.courses.find((c) => c.course.label.includes("NET-1"))?.sync_only, named.sync_only, "dit aussi cours par cours");
});

test("cas de Ben : aucune copie, aucun nom dans la fiche, notes/A-REVOIR-AVANT-EXAM.md part à la première synchro (envoi direct)", async () => {
  const list = note("a-revoir", "- Les exceptions RISC-V\n- Le TLB");
  const r = out<Sync>(await sync("CS-200", [
    { path: "notes/A-REVOIR-AVANT-EXAM.md", content: list },
    { path: "notes/cours-s01.md", content: note("cours", "Semaine 1") },
  ]));
  assert.deepEqual(r.stored, ["notes/A-REVOIR-AVANT-EXAM.md"]);
  assert.deepEqual(r.rejected.map((p) => [p.path, p.code]), [["notes/cours-s01.md", "local_only"]], "les autres notes restent refusées");
  assert.ok(r.warnings.some((w) => w.code === "key_note_guessed" && w.path === "notes/A-REVOIR-AVANT-EXAM.md"), "nom deviné, dit pour la fiche");
  // Les fois suivantes : la copie existe, le nom est reconnu sans rien d'autre dans le lot.
  const again = out<Sync>(await sync("CS-200", [{ path: "notes/A-REVOIR-AVANT-EXAM.md", content: `${list}- Les caches\n` }]));
  assert.deepEqual(again.stored, ["notes/A-REVOIR-AVANT-EXAM.md"]);
  const st = out<Session>(await call(ben, "start_session", { role: "exercises", course: "CS-200" }));
  assert.deepEqual(st.sync_only, ["notes/avancement.md", "notes/journal-erreurs.md", "notes/A-REVOIR-AVANT-EXAM.md"]);
});

test("cas de Ben en plan {chemin, hash} : la liste est demandée (to_send), les autres notes refusées", async () => {
  const list = note("a-revoir", "- Les interruptions");
  const plan = out<Sync>(await sync("CS-201", [
    { path: "notes/A-REVOIR-AVANT-EXAM.md", hash: sha(list) },
    { path: "notes/cours-s01.md", hash: sha("autre") },
  ]));
  assert.deepEqual(plan.to_send, ["notes/A-REVOIR-AVANT-EXAM.md"]);
  assert.deepEqual(plan.rejected.map((p) => [p.path, p.code]), [["notes/cours-s01.md", "local_only"]]);
  const sent = out<Sync>(await sync("CS-201", [{ path: "notes/A-REVOIR-AVANT-EXAM.md", content: list }]));
  assert.deepEqual(sent.stored, ["notes/A-REVOIR-AVANT-EXAM.md"]);
});

test("nom noté dans la fiche : seul ce fichier-là passe, notes/a-revoir.md redevient une note locale comme les autres", async () => {
  const list = note("a-revoir", "- Les sémaphores");
  const r = out<Sync>(await sync("NET-1", [
    { path: "A-REVOIR-AVANT-EXAM.md", content: list },
    { path: "notes/a-revoir.md", content: list },
  ]));
  assert.deepEqual(r.stored, ["A-REVOIR-AVANT-EXAM.md"]);
  assert.deepEqual(r.rejected.map((p) => [p.path, p.code]), [["notes/a-revoir.md", "local_only"]]);
});

test("sans lecture du dossier par l'app, rien ne change : toutes les notes partent", async () => {
  process.env.CORTEX_LOCAL_FOLDER = "0";
  try {
    const r = out<Sync>(await sync("PROB-1", [{ path: "notes/cours-s01.md", content: note("cours", "Semaine 1") }, { path: "notes/a-revoir.md", content: note("a-revoir", "- x") }]));
    assert.deepEqual(r.stored.sort(), ["notes/a-revoir.md", "notes/cours-s01.md"]);
  } finally { process.env.CORTEX_LOCAL_FOLDER = "1"; }
});

test("kit de révision : la vraie liste (≈ 13 000 caractères) arrive entière, sans drapeau de coupe", async () => {
  const text = bigList(13_000);
  out(await sync("CS-200", [{ path: "notes/A-REVOIR-AVANT-EXAM.md", content: note("a-revoir", text) }]));
  const kit = out<Kit>(await call(ben, "build_revision_page", { course: "CS-200", format: "box", topic: "pipeline" }));
  assert.equal(kit.to_review?.path, "notes/A-REVOIR-AVANT-EXAM.md");
  assert.equal(kit.to_review?.clipped, false);
  assert.ok((kit.to_review?.text.length ?? 0) >= 12_900, "la fin de la liste n'est plus perdue");
  assert.match(kit.to_review?.text ?? "", /Chapitre 40\b/);
});

test("kit de révision : une liste démesurée est coupée, le dit (clipped), et la cheat sheet passe sous le plafond de résultat", async () => {
  out(await call(ben, "write_course_file", { course: "CS-200", path: "fiches/fiche-a.md", content: note("fiche", "Formule $E=mc^2$ — é à ö.\n".repeat(900)) }));
  out(await sync("CS-200", [{ path: "notes/A-REVOIR-AVANT-EXAM.md", content: note("a-revoir", bigList(60_000)) }]));
  const kit = out<Kit>(await call(ben, "build_revision_page", { course: "CS-200", format: "box", topic: "pipeline" }));
  assert.equal(kit.to_review?.clipped, true);
  assert.ok((kit.to_review?.text.length ?? 0) <= 20_000);
  const sheet = await call(ben, "build_revision_page", { course: "CS-200", format: "cheat_sheet" });
  assert.equal(sheet.isError, undefined, sheet.content?.[0]?.text?.slice(0, 200));
  assert.equal(out<Kit>(sheet).to_review?.clipped, true);
});
