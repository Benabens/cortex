/**
 * LES FICHIERS DE FAIBLESSES DE L'ÉTUDIANT SOUS LEUR VRAI NOM (chantier faiblesses-alias, point 5) — retour de la
 * synchro CompArch : Ben tient `faiblesses.md` (texte libre) et `A-REVOIR-AVANT-EXAM.md`, Cortex ne lisait que
 * `notes/journal-erreurs.md` (format strict) et `notes/a-revoir.md`. Vu d'un vrai client MCP (jeton OAuth réel,
 * PGlite), sans modèle : aucun appel ne part.
 *
 * Verrouillé :
 *   - texte libre : chaque puce / phrase sous un titre est une faiblesse (règle = la phrase, où = la section) ; le
 *     format strict garde la priorité ligne par ligne ; une entrée stricte ratée reste ignorée (avertissement intact) ;
 *   - le fichier lu : le nom de la fiche (`courses.<id>.files.error_log` / `files.to_review`), sinon le nom habituel,
 *     sinon un nom courant deviné (et dit, pour que l'assistant le note), sinon le nom habituel (rien ne change) ;
 *   - tous les lecteurs passent par ce choix : exercice ciblé, examen blanc, page de révision, synchro, tentative.
 */
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { ERROR_LOG_LINE, rankedRules, unreadableErrorLog } from "../lib/method/error-log";
import { pickKeyNote } from "../lib/method/key-notes";
import { typeForPath } from "../lib/method/note-format";

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-key-notes-"));
const ENV: Record<string, string> = {
  CORTEX_DATA_DIR: DATA_DIR, DB_DRIVER: "postgres", DATABASE_URL: "pglite://memory", MCP_ENABLED: "1", AUTH_URL: "https://cortex.test",
  LLM_BASE_URL: "http://127.0.0.1:9/v1", MAX_GLOBAL_ASSIST_JOBS: "0", MAX_GLOBAL_JOBS: "0", LLM_PROVIDER: "openai-compatible",
};
Object.assign(process.env, ENV);

const ISSUER = "https://cortex.test";
const MCP_URL = `${ISSUER}/mcp`;
const REDIRECT = "https://claude.ai/api/mcp/auth_callback";
const BEN = "usr_ben_key_notes";
let ben: Client;

/** Le fichier de Ben, tel qu'il l'écrit : titres, puces, phrases, sans en-tête ni format. */
const FAIBLESSES = [
  "# Faiblesses CompArch",
  "",
  "Ce que je rate encore :",
  "",
  "## Pipeline",
  "- Oublier les bulles de stall après un load-use",
  "- **Confondre** le forwarding EX/MEM et MEM/WB",
  "",
  "## Caches",
  "Je calcule mal l'index et le tag quand le bloc fait 32 octets.",
  "- [x] Write-back ou write-through (maîtrisé)",
  "",
  "```",
  "lw t0, 0(t1)",
  "```",
].join("\n");

const A_REVOIR = "# À revoir avant l'exam\n- Les exceptions RISC-V (mcause, mepc)\n- Le TLB et la mémoire virtuelle\n";

test("texte libre : chaque puce ou phrase sous un titre est une faiblesse, dans l'ordre du fichier, la section dit où", () => {
  const rules = rankedRules(FAIBLESSES);
  assert.deepEqual(rules.map((r) => [r.rule, r.count, r.where]), [
    ["Oublier les bulles de stall après un load-use", 1, "Pipeline"],
    ["Confondre le forwarding EX/MEM et MEM/WB", 1, "Pipeline"],
    ["Je calcule mal l'index et le tag quand le bloc fait 32 octets.", 1, "Caches"],
  ], "ni titre, ni phrase d'introduction, ni case cochée (maîtrisé), ni code");
  assert.equal(unreadableErrorLog(FAIBLESSES), false, "un texte libre exploitable n'appelle plus l'avertissement");
});

test("journal strict (rétrocompatibilité) : dès qu'une ligne tente le format, le fichier se lit exactement comme avant — ni copie du top 5, ni puce libre, ni phrase d'intro", () => {
  const mixed = [
    "# Journal",
    "## Top 5",
    "1. Vérifier l'indépendance avant de multiplier (×3)",
    "## Entrées",
    "- 2026-11-22 · Serie 4, ex. 1 — ✗ P(A∩B) = P(A)P(B) · ✓ dépendants · ⇒ Vérifier l'indépendance avant de multiplier (×3)",
    "- 2026-11-25 · Serie 5, ex. 3 — ✗ ? · ✓ ? · ⇒ ? (×9)",
    "- Penser au support de la loi",
  ].join("\n");
  assert.deepEqual(rankedRules(mixed).map((r) => [r.rule, r.count]), [["Vérifier l'indépendance avant de multiplier", 3]]);
  // (a) Une phrase d'intro sous le titre d'un journal strict n'est pas une faiblesse (règles et ordre de main).
  const intro = "# Journal d'erreurs\nUne ligne par erreur, la plus récente en bas.\n" +
    "- 2026-12-01 · S1, ex. 1 — ✗ a · ✓ b · ⇒ règle ancienne (×1)\n- 2026-12-02 · S1, ex. 2 — ✗ a · ✓ b · ⇒ règle récente (×1)";
  assert.deepEqual(rankedRules(intro).map((r) => [r.rule, r.count, r.where, r.line]), [["règle récente", 1, "S1, ex. 2", 3], ["règle ancienne", 1, "S1, ex. 1", 2]]);
  // (b) Que des « ⇒ ? » sous une intro : toujours rien à viser, et l'avertissement de sync_course part toujours.
  const unfilled = "# Journal d'erreurs\nUne ligne par erreur, la plus récente en bas.\n- 2026-12-01 · S1, ex. 1 — ✗ a · ✓ b · ⇒ ? (×1)";
  assert.deepEqual(rankedRules(unfilled), []);
  assert.equal(unreadableErrorLog(unfilled), true);
  // Ce qui suit le format sans règle reste une entrée stricte ratée : l'avertissement de sync_course part toujours.
  assert.equal(unreadableErrorLog(`<!-- ${ERROR_LOG_LINE} -->\n- 2026-12-15 · Série 1, ex. 1 — sans règle`), true);
  assert.equal(unreadableErrorLog("- ✗ a · ✓ b · ⇒ ?"), true);
});

test("texte libre : les blocs de code ne comptent pas", () => {
  // Un bloc de code se ferme par le même caractère : « ``` » ne ferme pas « ~~~ ».
  assert.deepEqual(rankedRules("## Asm\n~~~\n- pas une faiblesse\n```\n- toujours du code\n~~~\n- Le delay slot").map((r) => r.rule), ["Le delay slot"]);
});

test("le fichier lu : nom de la fiche, sinon nom habituel, sinon nom courant deviné, sinon nom habituel", () => {
  const copy = ["README.md", "faiblesses.md", "notes/avancement.md", "A-REVOIR-AVANT-EXAM.md", "series/faiblesses.md"];
  assert.deepEqual(pickKeyNote("error_log", { alias: "faiblesses.md", paths: [] }), { path: "faiblesses.md", source: "profile" });
  assert.deepEqual(pickKeyNote("error_log", { alias: "./notes/Mes erreurs.md", paths: [] }), { path: "notes/Mes erreurs.md", source: "profile" });
  assert.deepEqual(pickKeyNote("error_log", { alias: "../hors.md", paths: copy }), { path: "faiblesses.md", source: "guessed" }, "un nom invalide est ignoré");
  assert.deepEqual(pickKeyNote("error_log", { paths: [...copy, "notes/journal-erreurs.md"] }), { path: "notes/journal-erreurs.md", source: "usual" });
  assert.deepEqual(pickKeyNote("error_log", { paths: copy }), { path: "faiblesses.md", source: "guessed" });
  assert.deepEqual(pickKeyNote("error_log", { paths: ["notes/Weaknesses.md", "erreurs.md"] }), { path: "notes/Weaknesses.md", source: "guessed" }, "notes/ d'abord");
  assert.deepEqual(pickKeyNote("to_review", { paths: copy }), { path: "A-REVOIR-AVANT-EXAM.md", source: "guessed" });
  assert.deepEqual(pickKeyNote("to_review", { paths: ["notes/à-revoir.md"] }), { path: "notes/à-revoir.md", source: "guessed" }, "accents et casse ignorés");
  assert.deepEqual(pickKeyNote("error_log", { paths: ["series/faiblesses.md", "faiblesses.conflit-2026-12-01.md"] }), { path: "notes/journal-erreurs.md", source: "usual" }, "ni un sous-dossier de cours, ni une copie de conflit");
  assert.deepEqual(pickKeyNote("to_review", { paths: [] }), { path: "notes/a-revoir.md", source: "usual" });
});
const formPost = (p: string, fields: Record<string, string>, headers: Record<string, string> = {}) =>
  new Request(`${ISSUER}${p}`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", ...headers }, body: new URLSearchParams(fields).toString() });

async function tokenFor(user: string): Promise<string> {
  const { registerEndpoint, prepareConsent, consentDecisionEndpoint, tokenEndpoint } = await import("../lib/oauth/routes");
  const reg = await (await registerEndpoint(new Request(`${ISSUER}/oauth/register`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_name: "Claude (test)", redirect_uris: [REDIRECT] }),
  }))).json();
  const verifier = crypto.randomBytes(32).toString("base64url");
  const params = new URLSearchParams({
    response_type: "code", client_id: reg.client_id, redirect_uri: REDIRECT, scope: "cortex.read cortex.generate cortex.write",
    code_challenge: crypto.createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256", state: "s", resource: MCP_URL,
  });
  const view = await prepareConsent(new Request(`${ISSUER}/oauth/authorize`), params, user);
  if (view.kind !== "consent") throw new Error("consentement attendu");
  const decided = await consentDecisionEndpoint(formPost("/oauth/authorize/decision", { ticket: view.ticket, decision: "approve", generate: "on", write: "on" }, { origin: ISSUER }), user);
  const code = new URL(decided.headers.get("location")!).searchParams.get("code")!;
  const t = await (await tokenEndpoint(formPost("/oauth/token", {
    grant_type: "authorization_code", code, code_verifier: verifier, client_id: reg.client_id, redirect_uri: REDIRECT, resource: MCP_URL,
  }))).json();
  return t.access_token as string;
}

async function mcp(user: string): Promise<Client> {
  const token = await tokenFor(user);
  const { POST, GET, DELETE } = await import("../app/mcp/route");
  const client = new Client({ name: "cortex-test", version: "1.0.0" }, { capabilities: {} });
  await client.connect(new StreamableHTTPClientTransport(new URL(MCP_URL), {
    fetch: (url, init) => { const req = new Request(url, init); return (req.method === "POST" ? POST : req.method === "GET" ? GET : DELETE)(req); },
    authProvider: { token: async () => token },
  }));
  return client;
}

type ToolResult = { isError?: boolean; content?: Array<{ type: string; text?: string }>; structuredContent?: Record<string, unknown>; _meta?: Record<string, unknown> };
const call = async (client: Client, name: string, args: Record<string, unknown> = {}) => (await client.callTool({ name, arguments: args })) as ToolResult;
const errorCode = (r: ToolResult) => (r._meta?.["com.cortexexam/error"] as { code?: string } | undefined)?.code;
const out = <T>(r: ToolResult) => { assert.equal(r.isError, undefined, r.content?.[0]?.text); return r.structuredContent as T; };
const note = (p: string, body: string) => `---\nmatiere: PROB-1\ntype: ${typeForPath(p)}\nsemaine: -\nmaj: 2026-12-01\n---\n\n${body}\n`;
const sync = (client: Client, course: string, files: Record<string, string>) =>
  call(client, "sync_course", { course, files: Object.entries(files).map(([p, body]) => ({ path: p, content: note(p, body) })) });

/** Feuilles du cours telles que l'ingestion réelle les laisse : type « serie », une page = un item indexé. */
async function seedSources(user: string, course: string, docs: Array<{ title: string; text: string }>): Promise<void> {
  const { inCourseOf } = await import("../lib/mcp/courses");
  const { q } = await import("../db/q");
  const { indexItemForSearch } = await import("../lib/search");
  await inCourseOf(user, course, async () => {
    await q.ensureTable("sources");
    await q.ensureTable("items");
    for (const d of docs) {
      const type = d.title.startsWith("Cours") ? "lecture" : d.title.startsWith("Final") ? "final" : "serie";
      const sid = Number(await q.insert(`INSERT INTO sources (type, title, path, year, recency_weight) VALUES (?,?,?,?,1)`, type, d.title, `series/${d.title}.pdf`, null));
      const iid = await q.insert(`INSERT INTO items (source_id, type, title, text) VALUES (?,?,?,?)`, sid, "page", d.title, d.text);
      await indexItemForSearch(iid, sid, d.title, d.text);
    }
  });
}


const raw = (client: Client, course: string, files: Record<string, string>) =>
  call(client, "sync_course", { course, files: Object.entries(files).map(([p, content]) => ({ path: p, content })) });
const d = (key: string, value: string) => ({ key, value, provenance: "declared" });

before(async () => {
  delete process.env.CORTEX_USER;
  const { ensureCoursesLoaded } = await import("../lib/courses");
  await ensureCoursesLoaded();
  const { authRun } = await import("../db/auth-store");
  await authRun(`INSERT INTO users (id, email, name) VALUES (?,?,?)`, BEN, "ben@example.com", "Ben");
  ben = await mcp(BEN);
  for (const [name, code] of [["Computer Architecture", "CS-200"], ["Systèmes", "CS-201"], ["Probabilités", "PROB-1"]]) {
    out(await call(ben, "create_course", { name, code }));
  }
  await seedSources(BEN, "CS-200", [{ title: "Serie 6 2026", text: "Exercice 1 : Calculer 6 × 7.\nExercice 2 : Calculer 9 + 8." }]);
});

after(async () => {
  await ben?.close();
  const { closePostgres } = await import("../db/driver-postgres");
  await closePostgres();
  for (const k of Object.keys(ENV)) delete process.env[k];
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

type Drill = { concept: string };
type Mock = { focus: string | null };
type Kit = { path: string; next_step: string; error_log: Array<{ rule: string; where: string | null }>; to_review: { path: string; text: string } | null };
type Weak = { total: number; from_notes: { path: string; source: string; total: number; items: Array<{ rule: string; section: string | null }> } | null };
type OverviewRow = { course: { cortex_id: string | null; code: string | null }; weak_points: number | null };
/** Le compteur `weak_points` de la vue du semestre pour un cours (par son code). */
async function overviewWeak(code: string): Promise<number | null | undefined> {
  const o = out<{ courses: OverviewRow[] }>(await call(ben, "get_semester_overview", { day: "2026-10-05" }));
  const row = o.courses.find((c) => c.course.code === code);
  assert.ok(row, JSON.stringify(o.courses.map((c) => c.course)));
  return row.weak_points;
}
type Synced = { stored: string[]; warnings: Array<{ path: string; code: string; message: string }> };

test("sans nom dans la fiche ni fichier : rien ne change (cible vide → sync_course, page au chemin habituel)", async () => {
  const r = await call(ben, "generate_drill", { course: "PROB-1", target: "error_log" });
  assert.equal(errorCode(r), "invalid_input");
  assert.match(r.content?.[0]?.text ?? "", /sync_course/);
  const kit = out<Kit>(await call(ben, "build_revision_page", { course: "PROB-1", format: "error_log" }));
  assert.equal(kit.path, "notes/journal-erreurs.md");
  assert.equal(kit.to_review, null);
  assert.match(kit.next_step, /^Write the page at notes\/journal-erreurs\.md/);
  const st = out<{ key_files: string | null }>(await call(ben, "start_session", { role: "exercises", course: "PROB-1" }));
  assert.equal(st.key_files, null, "rien à dire quand les noms habituels servent");
  // Aucun fichier clé copié : pas de faiblesses lues (null, pas 0), le compteur du semestre non plus ; le reste est inchangé.
  const weak = out<Weak & { weak_points: unknown[] }>(await call(ben, "get_weak_points", { course: "PROB-1" }));
  assert.equal(weak.from_notes, null);
  assert.equal(weak.total, 0);
  assert.deepEqual(weak.weak_points, []);
  assert.equal(await overviewWeak("PROB-1"), null);
});

test("faiblesses.md nommé dans la fiche, en texte libre : exercice ciblé, examen blanc, page de révision et tentative le lisent", async () => {
  out(await call(ben, "update_student_profile", { changes: [
    d("courses.comparch.cortex_course", "CS-200"), d("courses.comparch.files.error_log", "faiblesses.md"),
    d("courses.comparch.files.to_review", "A-REVOIR-AVANT-EXAM.md"), d("tech.local_folder", "~/EPFL/Cortex"),
  ] }));
  const s = out<Synced>(await raw(ben, "CS-200", { "faiblesses.md": FAIBLESSES, "A-REVOIR-AVANT-EXAM.md": A_REVOIR }));
  assert.deepEqual(s.stored.sort(), ["A-REVOIR-AVANT-EXAM.md", "faiblesses.md"]);
  assert.deepEqual(s.warnings.filter((w) => w.code === "error_log_unreadable" || w.code === "key_note_guessed"), []);

  assert.equal(out<Drill>(await call(ben, "generate_drill", { course: "CS-200" })).concept, "Oublier les bulles de stall après un load-use");
  assert.equal(out<Drill>(await call(ben, "generate_drill", { course: "CS-200", target: "error_log" })).concept, "Oublier les bulles de stall après un load-use");
  const mock = out<Mock>(await call(ben, "generate_mock_exam", { course: "CS-200", format: "mcq", exercise_count: 5, target: "error_log" }));
  assert.match(mock.focus ?? "", /^Oublier les bulles de stall après un load-use; Confondre le forwarding/);

  const kit = out<Kit>(await call(ben, "build_revision_page", { course: "CS-200", format: "error_log" }));
  assert.equal(kit.path, "faiblesses.md", "la page du journal se met à jour dans le fichier de l'étudiant");
  assert.match(kit.next_step, /already exists/);
  assert.equal(kit.error_log[0].where, "Pipeline");
  assert.equal(kit.to_review?.path, "A-REVOIR-AVANT-EXAM.md");
  assert.match(kit.to_review?.text ?? "", /Les exceptions RISC-V/);
  const box = out<Kit>(await call(ben, "build_revision_page", { course: "CS-200", format: "box", topic: "pipeline" }));
  assert.match(box.to_review?.text ?? "", /TLB/, "la liste à revoir accompagne toute page");

  const wrong = out<{ journal_path: string | null }>(await call(ben, "record_attempt", {
    course: "CS-200", sheet: "Serie 6 2026", exercise: 2, verdict: "wrong", mistake: "9 + 8 = 18", rule: "Poser l'addition en colonnes",
  }));
  assert.equal(wrong.journal_path, "faiblesses.md", "l'entrée va dans le fichier de l'étudiant");
  const st = out<{ key_files: string | null }>(await call(ben, "start_session", { role: "exercises", course: "CS-200" }));
  assert.match(st.key_files ?? "", /error log: faiblesses\.md \(student profile\)/);
  assert.match(st.key_files ?? "", /~\/EPFL\/Cortex/, "où le lire sur l'ordinateur");
});

test("sans nom dans la fiche, un nom courant est deviné et dit, pour que l'assistant le note dans la fiche", async () => {
  const s = out<Synced>(await raw(ben, "CS-201", { "notes/Faiblesses.md": "- Les sémaphores : oublier le V en sortie de section critique\n" }));
  const guessed = s.warnings.find((w) => w.code === "key_note_guessed");
  assert.ok(guessed, JSON.stringify(s.warnings));
  assert.equal(guessed.path, "notes/Faiblesses.md");
  assert.match(guessed.message, /update_student_profile[\s\S]*courses\.cs-201\.files\.error_log[\s\S]*notes\/Faiblesses\.md/);
  assert.equal(out<Drill>(await call(ben, "generate_drill", { course: "CS-201" })).concept, "Les sémaphores : oublier le V en sortie de section critique");
  const st = out<{ key_files: string | null }>(await call(ben, "start_session", { role: "exercises", course: "CS-201" }));
  assert.match(st.key_files ?? "", /error log: notes\/Faiblesses\.md \(guessed[\s\S]*update_student_profile/);
});

test("faiblesses lues dans le fichier deviné : get_weak_points.from_notes et le compteur du semestre, même règle de lecture", async () => {
  const w = out<Weak>(await call(ben, "get_weak_points", { course: "CS-201" }));
  assert.equal(w.from_notes?.path, "notes/Faiblesses.md");
  assert.equal(w.from_notes?.source, "guessed");
  assert.equal(w.from_notes?.total, 1);
  assert.equal(await overviewWeak("CS-201"), 1);
  // Aligné sur l'exercice ciblé : la première faiblesse rendue est le concept que l'exercice ciblé vise.
  assert.equal(w.from_notes?.items[0].rule, out<Drill>(await call(ben, "generate_drill", { course: "CS-201", target: "error_log" })).concept);
});

test("un fichier clé présent mais sans faiblesse : 0 (≠ null, qui veut dire « aucun fichier »)", async () => {
  out<Synced>(await raw(ben, "PROB-1", { "notes/journal-erreurs.md": "# Journal d'erreurs\n\n" }));
  const w = out<Weak>(await call(ben, "get_weak_points", { course: "PROB-1" }));
  assert.deepEqual(w.from_notes, { path: "notes/journal-erreurs.md", source: "usual", total: 0, items: [] });
  assert.equal(await overviewWeak("PROB-1"), 0);
});
