/**
 * SCÉNARIO DE BOUT EN BOUT — la synchro du dossier CompArch (CS-200) de Ben, dans l'ordre d'un vrai agent, par un
 * vrai client MCP (jeton OAuth réel) : c'est ce parcours qui avait remonté les points 1 à 9 corrigés par #83-#88.
 *
 * Base : un vrai Postgres quand CORTEX_TEST_PG_URL est posée (base dédiée créée puis supprimée, comme
 * mcp-prepare-pg ; c'est le cas de `npm run ci:local`), PGlite en mémoire sinon. Aucun modèle n'est appelé.
 *
 * Verrouillé, étape par étape :
 *   1. fiche complète (dossier local, alias des fichiers de faiblesses, plan des parties) ⇒ plus de [first_contact] ;
 *      start_session en mode compact : l'état des fichiers seulement, le dossier local cité (#83) ;
 *   2. synchro en deux temps : un plan {chemin, hash} de 11 fichiers ⇒ tout à envoyer, puis l'envoi : sous-dossier
 *      hors liste accepté (`entrainement-asm/`), README partout sans avertissement, notes sans en-tête YAML typées par
 *      le chemin, partie déduite de `cours-2b.md` (#84, #86, #88), `faiblesses.md` en texte libre et
 *      `A-REVOIR-AVANT-EXAM.md` reliés par les alias de la fiche, rien de deviné (#87) ;
 *   3. second plan aux mêmes empreintes ⇒ rien à envoyer ; un fichier modifié ⇒ lui seul (#86) ;
 *   4. un PDF de 14 Mo par send_upload_chunk : un morceau perdu, retrouvé par l'état, renvoyé abîmé (refusé par le sha256) puis juste ;
 *      le fichier rangé est l'original, octet pour octet, et l'indexation du cours démarre (#85) ;
 *   5. get_semester_overview : retard compté en parties par le plan de la fiche (#88) ;
 *   6. ciblage : l'exercice ciblé et la page « journal d'erreurs » lisent `faiblesses.md` (#87).
 */
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import type { Client } from "@modelcontextprotocol/client";
import { callTool as call, mcpClient as mcp, toolOut as out, type ToolResult } from "./helpers/mcp-client";
import { textPdf } from "./helpers/pdf";

const PG_BASE = process.env.CORTEX_TEST_PG_URL ?? "";
const pgBaseDb = (() => { try { return new URL(PG_BASE).pathname.replace(/^\//, ""); } catch { return ""; } })();
const REAL_PG = !!PG_BASE && /test/i.test(pgBaseDb);
const DB = `cortextest_comparch_${process.pid}`;
const DB_URL = REAL_PG ? (() => { const u = new URL(PG_BASE); u.pathname = `/${DB}`; return u.toString(); })() : "pglite://memory";

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-comparch-e2e-"));
const ENV: Record<string, string> = {
  CORTEX_DATA_DIR: DATA_DIR, DB_DRIVER: "postgres", DATABASE_URL: DB_URL, MCP_ENABLED: "1", AUTH_URL: "https://cortex.test",
  LLM_BASE_URL: "http://127.0.0.1:9/v1", MAX_GLOBAL_ASSIST_JOBS: "0", MAX_GLOBAL_JOBS: "0", LLM_PROVIDER: "openai-compatible",
  // Des centaines d'appels send_upload_chunk en quelques secondes : le débit par compte n'est pas le sujet ici.
  MCP_RATE_LIMIT_PER_MIN: "unlimited",
};
Object.assign(process.env, ENV);

const BEN = "usr_ben_comparch_e2e";
const LOCAL = "~/EPFL/Cortex/CompArch";
const ingests: string[] = [];
let ben: Client;
let courseId = "";

async function admin<T>(fn: (sql: import("postgres").Sql) => Promise<T>): Promise<T> {
  const postgres = (await import("postgres")).default;
  const sql = postgres(PG_BASE, { max: 1, onnotice: () => {} });
  try { return await fn(sql); } finally { await sql.end(); }
}

before(async () => {
  delete process.env.CORTEX_USER;
  if (REAL_PG) await admin((sql) => sql.unsafe(`CREATE DATABASE "${DB}"`));
  const { setStatfsForTests } = await import("../lib/storage-quota");
  setStatfsForTests(() => ({ free: 100 * 1024 ** 3, total: 200 * 1024 ** 3 }));
  const { setIngestStarterForTests } = await import("../lib/method/upload");
  setIngestStarterForTests(async (course) => { ingests.push(course); return "started"; });
  const { ensureCoursesLoaded } = await import("../lib/courses");
  await ensureCoursesLoaded();
  const { authRun } = await import("../db/auth-store");
  await authRun(`INSERT INTO users (id, email, name) VALUES (?,?,?)`, BEN, "ben@example.com", "Ben");
  ben = await mcp(BEN);
  courseId = out<{ course: { id: string } }>(await call(ben, "create_course", { name: "Computer Architecture", code: "CS-200" })).course.id;
});

after(async () => {
  await ben?.close();
  const { setStatfsForTests } = await import("../lib/storage-quota");
  setStatfsForTests(null);
  const { setIngestStarterForTests } = await import("../lib/method/upload");
  setIngestStarterForTests(null);
  const { closePostgres } = await import("../db/driver-postgres");
  await closePostgres();
  if (REAL_PG) await admin((sql) => sql.unsafe(`DROP DATABASE IF EXISTS "${DB}" WITH (FORCE)`));
  for (const k of [...Object.keys(ENV), "MCP_CONVERSATION_IDLE_MIN"]) delete process.env[k];
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

const textOf = (r: ToolResult) => (r.content ?? []).map((c) => c.text ?? "").join("\n");
const sha = (s: string | Buffer) => crypto.createHash("sha256").update(s).digest("hex");
const d = (key: string, value: string) => ({ key, value, provenance: "declared" });

/** Le dossier CompArch tel que Ben le tient : peu d'en-têtes, ses propres noms de fichiers, un sous-dossier à lui. */
const FAIBLESSES = [
  "# Faiblesses CompArch",
  "",
  "## Pipeline",
  "- Oublier les bulles de stall après un load-use",
  "- Confondre le forwarding EX/MEM et MEM/WB",
  "",
  "## Caches",
  "Je calcule mal l'index et le tag quand le bloc fait 32 octets.",
].join("\n");
const FOLDER: Record<string, string> = {
  "README.md": "# CS-200 Computer Architecture\nProf, horaires, plan de bataille.\n",
  "entrainement-asm/README.md": "# Entraînement assembleur RISC-V\nMes exercices en plus des séries.\n",
  "entrainement-asm/boucles.md": "# Boucles en RISC-V\n```\nloop: addi t0, t0, -1\n```\n",
  "annales/README.md": "---\nmatiere: CS-200\ntype: readme\nsemaine: -\nmaj: 2026-10-01\n---\n\n# Annales\nFinal 2024, 2025.\n",
  "series/README.md": "# Séries\nUne par semaine, corrigé le lundi suivant.\n",
  "cours/cours-1a.md": "# 1a — Représentation des nombres\nComplément à deux.\n",
  "cours/cours-2b.md": "# 2b — Pipeline\nAléas de données, forwarding, stalls.\n",
  "fiches/pipeline.md": "# Fiche pipeline\nIF ID EX MEM WB.\n",
  "notes/avancement.md": "# Avancement\n## 2026-10-04 — lecture\n**Done**: partie 2b\n**Next**: série 4\n**Blockers**: none\n",
  "faiblesses.md": FAIBLESSES,
  "A-REVOIR-AVANT-EXAM.md": "# À revoir avant l'exam\n- Les exceptions RISC-V (mcause, mepc)\n- Le TLB\n",
};
const MTIME = "2026-10-04T18:00:00Z";
const plan = (files: Record<string, string>) => Object.entries(files).map(([p, c]) => ({ path: p, hash: sha(c), mtime: MTIME }));
const payload = (files: Record<string, string>, only: string[]) => only.map((p) => ({ path: p, content: files[p], hash: sha(files[p]), mtime: MTIME }));

type Synced = {
  stored: string[]; unchanged: string[]; to_send?: string[]; to_pull: unknown[];
  rejected: Array<{ path: string; code: string }>; warnings: Array<{ path: string; code: string; message: string }>;
};
type Note = { path: string; type: string; semaine: number | null; partie: string | null; maj: string };
type Session = {
  role: string | null; instructions: string; profile_summary: string; local_folder: string | null; key_files: string | null;
  files_total: number; courses: Array<{ course: { id: string } }>;
};
type ChunkOut = { status: string; received: number; parts: number; missing: string; missing_count: number; stored: { folder: string; file: string; bytes: number } | null };

test("1. fiche complète ⇒ plus de [first_contact] ; start_session compact : l'état des fichiers et le dossier local, sans la méthode", async () => {
  process.env.MCP_CONVERSATION_IDLE_MIN = "0"; // chaque appel ouvre une « nouvelle conversation »
  try {
    assert.ok(textOf(await call(ben, "list_courses")).startsWith("[first_contact]"), "fiche vide : le premier contact s'affiche");
  } finally {
    delete process.env.MCP_CONVERSATION_IDLE_MIN;
  }
  const profile = out<{ rejected: unknown[]; missing: string[] }>(await call(ben, "update_student_profile", { changes: [
    d("student.first_name", "Ben"), d("student.semester_start", "2026-09-07"), d("student.semester_end", "2026-12-18"),
    d("student.exam_session_start", "2027-01-18"), d("student.timezone", "Europe/Zurich"), d("work.weekly_availability", "20"),
    d("work.hint_level", "unknown"), d("tech.night_task", "unknown"), d("tech.local_folder", LOCAL),
    d("courses.comparch.name", "Computer Architecture"), d("courses.comparch.cortex_course", "CS-200"), d("courses.comparch.credits", "6"),
    d("courses.comparch.exam.date", "2027-01-25"), d("courses.comparch.exam.weight", "100"),
    d("courses.comparch.parts_plan", "1a:1, 1b:1, 2a:2, 2b:3, 3a:4, 3b:5"),
    d("courses.comparch.files.error_log", "faiblesses.md"), d("courses.comparch.files.to_review", "A-REVOIR-AVANT-EXAM.md"),
  ] }));
  assert.deepEqual(profile.rejected, []);

  process.env.MCP_CONVERSATION_IDLE_MIN = "0"; // nouvelle conversation : le prochain appel est « le premier »
  try {
    const first = await call(ben, "list_courses");
    assert.equal(first.isError, undefined);
    assert.ok(!textOf(first).startsWith("[first_contact]"), "fiche complète : pas de bloc de premier contact");
    assert.equal(first.structuredContent?.first_contact, undefined);
  } finally {
    delete process.env.MCP_CONVERSATION_IDLE_MIN;
  }

  const all = await call(ben, "start_session", { compact: true });
  const s = out<Session>(all);
  assert.equal(s.role, null);
  assert.equal(s.instructions, "", "pas de méthode en synchro simple");
  assert.equal(s.profile_summary, "");
  assert.equal(s.local_folder, LOCAL);
  assert.match(textOf(all), new RegExp(`Local folder: ${LOCAL.replace(/[~/]/g, "\\$&")}`), "le texte cite le dossier local connu");
  assert.deepEqual(s.courses.map((c) => c.course.id), [courseId]);
  const one = out<Session>(await call(ben, "start_session", { compact: true, course: "CS-200" }));
  assert.equal(one.files_total, 0);
  assert.match(one.key_files ?? "", /faiblesses\.md \(student profile\)/);
});

test("2. synchro en deux temps : plan {chemin, hash} ⇒ to_send, puis l'envoi — sous-dossier libre, README partout, sans en-tête, parties, alias", async () => {
  const p = out<Synced>(await call(ben, "sync_course", { course: "CS-200", files: plan(FOLDER) }));
  assert.deepEqual([...(p.to_send ?? [])].sort(), Object.keys(FOLDER).sort(), "Cortex n'a rien : tout est à envoyer");
  assert.deepEqual(p.stored, [], "un plan ne copie rien");

  const s = out<Synced>(await call(ben, "sync_course", { course: "CS-200", files: payload(FOLDER, p.to_send ?? []) }));
  assert.deepEqual(s.rejected, []);
  assert.deepEqual([...s.stored].sort(), Object.keys(FOLDER).sort());
  assert.deepEqual(s.warnings, [], "ni en-tête manquant, ni README contradictoire, ni nom deviné, ni journal illisible");

  const list = out<{ files: Note[] }>(await call(ben, "get_course_file", { course: "CS-200" }));
  const by = Object.fromEntries(list.files.map((f) => [f.path, f]));
  assert.equal(by["entrainement-asm/README.md"].type, "readme");
  assert.equal(by["entrainement-asm/boucles.md"].type, "autre");
  assert.equal(by["annales/README.md"].type, "readme");
  assert.equal(by["series/README.md"].type, "readme");
  assert.equal(by["README.md"].type, "readme");
  assert.deepEqual([by["cours/cours-2b.md"].type, by["cours/cours-2b.md"].partie], ["cours", "2b"], "partie déduite du nom");
  assert.equal(by["cours/cours-2b.md"].maj, "2026-10-04", "maj = mtime envoyé");
  assert.equal(by["fiches/pipeline.md"].type, "fiche");
  assert.equal(by["notes/avancement.md"].type, "avancement");
});

test("3. second passage : mêmes empreintes ⇒ rien à envoyer ; un fichier modifié ⇒ lui seul", async () => {
  const same = out<Synced>(await call(ben, "sync_course", { course: "CS-200", files: plan(FOLDER) }));
  assert.deepEqual(same.to_send, []);
  assert.deepEqual([...same.unchanged].sort(), Object.keys(FOLDER).sort());

  const edited = { ...FOLDER, "fiches/pipeline.md": `${FOLDER["fiches/pipeline.md"]}Aléa de contrôle : flush.\n` };
  const p = out<Synced>(await call(ben, "sync_course", { course: "CS-200", files: plan(edited) }));
  assert.deepEqual(p.to_send, ["fiches/pipeline.md"]);
  const s = out<Synced>(await call(ben, "sync_course", { course: "CS-200", files: payload(edited, p.to_send ?? []) }));
  assert.deepEqual(s.stored, ["fiches/pipeline.md"]);
  assert.deepEqual(out<Synced>(await call(ben, "sync_course", { course: "CS-200", files: plan(edited) })).to_send, []);
});

test("4. PDF de 14 Mo par send_upload_chunk : un morceau perdu, retrouvé par l'état, renvoyé abîmé (refusé par le sha256) puis juste ; rangé dans les sources", async () => {
  const pdf = Buffer.concat([textPdf("Exercise Book CS-200"), crypto.randomBytes(14 * 1024 * 1024)]);
  const r = out<{ upload_url: string }>(await call(ben, "request_upload", { course: "CS-200", filename: "exercise-book.pdf", category: "exercises" }));
  const b64 = pdf.toString("base64");
  const size = 32_000;
  const parts = Math.ceil(b64.length / size);
  assert.ok(parts > 500, `${parts} morceaux`);
  const lost = 137;
  const send = async (i: number, extra: Record<string, unknown> = {}) =>
    out<ChunkOut>(await call(ben, "send_upload_chunk", { upload_url: r.upload_url, part: i, parts, data_base64: b64.slice(i * size, (i + 1) * size), ...extra }));
  for (let i = 0; i < parts; i++) {
    if (i === lost) continue;
    const o = await send(i, i === 0 ? { sha256: sha(pdf) } : {});
    assert.equal(o.status, "part_received", `morceau ${i}`);
  }
  // L'agent a perdu le fil : l'état sans envoi dit ce qui manque.
  const st = out<ChunkOut>(await call(ben, "send_upload_chunk", { upload_url: r.upload_url }));
  assert.deepEqual([st.status, st.received, st.parts, st.missing, st.missing_count], ["pending", parts - 1, parts, String(lost), 1]);
  // Le morceau perdu revient abîmé : le sha256 donné au premier morceau le refuse à l'assemblage, les morceaux restent.
  const bad = await call(ben, "send_upload_chunk", { upload_url: r.upload_url, part: lost, parts, data_base64: "A".repeat(size) });
  assert.equal(bad.isError, true, "sha256 faux : rien n'est rangé");
  assert.match(textOf(bad), /sha256|SHA-256/i);
  assert.deepEqual(ingests, []);
  const done = await send(lost);
  assert.equal(done.status, "stored");
  assert.equal(done.stored?.folder, "series");
  assert.equal(done.stored?.bytes, pdf.length);
  assert.deepEqual(ingests, [courseId], "l'indexation du cours démarre comme après un dépôt");

  // Le même contenu redéposé sous ce nom revient tel quel (dédoublonnage par empreinte) : les octets rangés sont l'original.
  const { runWithUser } = await import("../db/context");
  const { runWithCourse } = await import("../db/client");
  const { addFileSource } = await import("../lib/course-source");
  const again = await runWithUser(BEN, () => runWithCourse(courseId, () =>
    addFileSource(courseId, { name: done.stored!.file, data: pdf, category: "exercises", contentType: "application/pdf" })));
  assert.equal(again.name, done.stored!.file);
});

test("5. point du semestre : retard compté en parties par le plan de la fiche", async () => {
  type Row = { course: { cortex_id: string | null }; weeks: { current: number | null; covered: number | null; behind: number | null };
    parts: { covered: string; expected: string | null; behind: number | null } | null };
  const o = out<{ courses: Row[] }>(await call(ben, "get_semester_overview", { day: "2026-10-05" }));
  const row = o.courses.find((c) => c.course.cortex_id === courseId);
  assert.ok(row, JSON.stringify(o.courses));
  assert.deepEqual(row.weeks, { current: 5, covered: 3, behind: 2 }, "2b = semaine 3 d'après le plan, semaine 5 du semestre");
  assert.deepEqual(row.parts, { covered: "2b", expected: "3b", behind: 2 });
  // Faiblesses du fichier clé (faiblesses.md de la fiche, texte libre) : un compteur par cours, lu dans la copie en base.
  assert.equal((row as Row & { weak_points: number | null }).weak_points, 3);
});

test("6. ciblage : l'exercice ciblé et la page « journal d'erreurs » lisent faiblesses.md (texte libre, nom de la fiche)", async () => {
  type Drill = { concept: string };
  assert.equal(out<Drill>(await call(ben, "generate_drill", { course: "CS-200" })).concept, "Oublier les bulles de stall après un load-use");
  assert.equal(out<Drill>(await call(ben, "generate_drill", { course: "CS-200", target: "error_log" })).concept, "Oublier les bulles de stall après un load-use");
  const kit = out<{ path: string; error_log: Array<{ rule: string; where: string | null }>; to_review: { path: string; text: string } | null }>(
    await call(ben, "build_revision_page", { course: "CS-200", format: "error_log" }));
  assert.equal(kit.path, "faiblesses.md");
  assert.deepEqual(kit.error_log.map((e) => e.where), ["Pipeline", "Pipeline", "Caches"]);
  assert.equal(kit.to_review?.path, "A-REVOIR-AVANT-EXAM.md");
  // get_weak_points : les points faibles suivis par le moteur (table du cours, 0 ici) INCHANGÉS, et en plus ceux du fichier clé.
  const weak = out<{ total: number; weak_points: unknown[]; from_notes?: { path: string; source: string; total: number; items: Array<{ rule: string; section: string | null }> } | null }>(
    await call(ben, "get_weak_points", { course: "CS-200" }));
  assert.equal(weak.total, 0);
  assert.deepEqual(weak.weak_points, []);
  assert.equal(weak.from_notes?.path, "faiblesses.md");
  assert.equal(weak.from_notes?.source, "profile");
  assert.equal(weak.from_notes?.total, 3);
  assert.deepEqual(weak.from_notes?.items, [
    { rule: "Oublier les bulles de stall après un load-use", section: "Pipeline" },
    { rule: "Confondre le forwarding EX/MEM et MEM/WB", section: "Pipeline" },
    { rule: "Je calcule mal l'index et le tag quand le bloc fait 32 octets.", section: "Caches" },
  ]);
  const limited = out<{ from_notes?: { total: number; items: unknown[] } | null }>(await call(ben, "get_weak_points", { course: "CS-200", limit: 1 }));
  assert.equal(limited.from_notes?.total, 3, "le total ne dépend pas de la limite");
  assert.equal(limited.from_notes?.items.length, 1);
});
