/**
 * GÉNÉRATION SEULE (CORTEX_GEN_MODE=light, décision de Ben du 05/12/2026). Relecture des 13 clés
 * « fausses » des bancs du 29-30/11 : aucune erreur de calcul d'Opus 5.5, des énoncés qui laissaient
 * une 2e réponse défendable. Verrouillé : en mode light, examen, exercice seul et QCM ne font AUCUN
 * appel de vérification (re-résolution, comparaison, régénération, audit adversarial, revue finale) ;
 * UN appel léger (Sonnet 5.5, effort low) par lot ; UN appel Opus (effort medium) seulement si ce lot
 * a un signalement ; sans l'interrupteur, aucune passe légère et la vérification d'avant.
 * Faux /v1/messages Anthropic (aucune dépense).
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, test } from "node:test";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-gen-light-"));
Object.assign(process.env, {
  CORTEX_DATA_DIR: tmp, LLM_PROVIDER: "anthropic", LLM_API_KEY: "sk-ant-test", LLM_ALLOW_OPUS: "1", LLM_MAX_RETRIES: "0",
  MAX_COURSES_CREATED_PER_HOUR: "unlimited", MAX_COURSES_PER_USER: "unlimited",
});
for (const k of ["LLM_MODEL_OPUS", "LLM_MODEL_SONNET", "CORTEX_TEST_STUB_BATCH", "CORTEX_KEYS_CONFIRMED", "CORTEX_VERIFY_V2", "CORTEX_SELF_CONTAINED"]) delete process.env[k];

const STATEMENT = String.raw`\textbf{Contexte.} Un hôte envoie une trame à une machine du même sous-réseau.
\subq{1.1}{Trames émises}{3} Combien de trames l'hôte émet-il avant la première trame de données ?
\subq{1.2}{Délai}{3} Quel est le délai total si chaque trame prend 0,4 ms ?`;
const SOLUTION = String.raw`\subq{1.1}{Trames émises}{3} Une requête ARP : une trame.
\subq{1.2}{Délai}{3} Requête, réponse et données : trois trames, soit 1,2 ms.`;
const HYPOTHESIS = "Le cache ARP de l'hôte est vide au départ.";
const FIXED_STATEMENT = STATEMENT.replace("même sous-réseau.", "même sous-réseau ; son cache ARP est vide au départ.");

type Call = { kind: string; model: string; effort?: string; body: string };
const calls: Call[] = [];
/** Index (dans le lot) des exercices que la passe légère signale ambigus. */
let flagExercises: (body: string) => number[] = () => [];
/** Corrigé rendu par la génération (une égalité fausse : contrôle sans modèle). */
let solution = SOLUTION;
/** Index (dans la liste) des QCM signalés : option défendable (1) ou énoncé ambigu. */
let flagQcm: (n: number) => { index: number; ambiguous: boolean; defensible_options: number[]; hint: string }[] = () => [];
let designed = 0;
/** Les QCM conçus répètent un distracteur et réfutent une option absente (contrôles sans modèle). */
let flawedQcm = false;
/** La passe légère répond en erreur (fournisseur indisponible). */
let lightDown = false;

function kindOf(raw: string): string {
  if (/Relecture RAPIDE d'énoncés/.test(raw)) return "light";
  if (/Relecture RAPIDE des QCM/.test(raw)) return "light-qcm";
  if (/Tu es l'auteur de ces exercices/.test(raw)) return "fix";
  if (/Tu es l'auteur de ces QCM/.test(raw)) return "fix-qcm";
  if (/RÉSOLUTION INDÉPENDANTE|my_solution|CORRIGÉ PROPOSÉ|RÉSOUS-LE toi-même|examinateur exigeant/.test(raw)) return "verify";
  if (/RELECTEUR d'examen IMPITOYABLE/.test(raw)) return "audit";
  if (/EXERCICES À PRODUIRE/.test(raw)) return "batch";
  if (/"edge_case"/.test(raw)) return "design";
  if (/\(\d+ QCM\)/.test(raw) && /"items"/.test(raw)) return "qcm-design";
  if (/"statement_tex"/.test(raw)) return "write";
  return "other";
}

function exercise(i: number) {
  return { category: "General", concept: `ARP ${i}`, statement_tex: STATEMENT, solution_tex: solution, points: 6 };
}

function answer(kind: string, raw: string): unknown {
  switch (kind) {
    case "batch": {
      const n = Number(/LES (\d+) EXERCICES À PRODUIRE/.exec(raw)?.[1] ?? 1);
      return { questions: Array.from({ length: n }, (_, i) => exercise(i)) };
    }
    case "light": {
      const n = (raw.match(/EXERCICE \d+ —/g) ?? []).length;
      const flagged = flagExercises(raw);
      return { results: Array.from({ length: n }, (_, i) => ({ index: i, ambiguous: flagged.includes(i), hypothesis: flagged.includes(i) ? HYPOTHESIS : "" })) };
    }
    case "fix": {
      // Comme Opus au banc du 05/12 : une entrée par exercice reçu, numérotée 0..k-1 dans l'ordre
      // reçu, quel que soit le numéro affiché (l'index du lot s'y perdait).
      const idx = [...raw.matchAll(/EXERCICE (\d+) —/g)].map((_, j) => j);
      return { fixes: idx.map((index) => ({ index, statement_tex: FIXED_STATEMENT, answer_changed: false, solution_tex: /égalité du corrigé/.test(raw) ? SOLUTION : "" })) };
    }
    case "design":
      return { misconception: "cache", edge_case: "cache vide", reasoning_chain: ["a", "b"], bookkeeping: "table", discriminator: "0 trame", awkward_numbers: "0,4", subquestion_plan: ["1.1", "1.2"] };
    case "write":
      return exercise(0);
    case "qcm-design": {
      const n = Number(/\((\d+) QCM\)/.exec(raw)?.[1] ?? 1);
      const subjects = [...raw.matchAll(/ {2}(\d+)\) (.+?)(?: \[|\\n)/g)].map((m) => m[2].trim());
      return { items: Array.from({ length: n }, (_, i) => {
        const g = ++designed;
        return {
          topic: subjects[i] ?? `Notion ${g}`, type: "scq", stem: `Question ${g} : que dit le cours sur la notion ${g} ?`,
          options: [`Affirmation juste ${g}.`, `Affirmation inversée ${g}.`, flawedQcm ? `Affirmation inversée ${g}.` : `Affirmation à une condition près ${g}.`, `Affirmation mal attribuée ${g}.`],
          correct: [0], misconceptions: ["", "[inversion] x", "[condition] x", "[attribution] x"],
          explanation: flawedQcm
            ? "La bonne réponse reprend le cours. L'option qui affirme que le chiffrement homomorphe protège les données biométriques est fausse."
            : "La bonne réponse reprend le cours ; les autres le déforment.",
          source_fact: "Équité des modèles, faux positifs.",
        };
      }) };
    }
    case "light-qcm": {
      const n = (raw.match(/Q\d+\. \(/g) ?? []).length;
      return { flags: flagQcm(n), notions: [], duplicates: [], repeats: [] };
    }
    case "fix-qcm": {
      const idx = [...raw.matchAll(/Q(\d+)\. Question/g)].map((_, j) => j);
      return { fixes: idx.map((index) => ({ index, stem: "", options: [{ option_index: 1, text: `Affirmation nettement fausse reformulée ${index}.`, why_wrong: "Le cours dit l'inverse." }] })) };
    }
    case "verify":
      return /RÉSOUS-LE toi-même/.test(raw) ? { results: [] } : { my_solution: "RÉPONSE 1.1 : une trame.", verdict: "ok", too_easy: false, violates_exclusion: false };
    default:
      return {};
  }
}

function sse(res: http.ServerResponse, text: string) {
  res.writeHead(200, { "content-type": "text/event-stream" });
  const send = (event: string, data: object) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  send("message_start", { type: "message_start", message: { id: "msg_t", type: "message", role: "assistant", model: "claude-opus-5-5", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } } });
  send("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
  send("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } });
  send("content_block_stop", { type: "content_block_stop", index: 0 });
  send("message_delta", { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 10 } });
  send("message_stop", { type: "message_stop" });
  res.end();
}

let llm: http.Server;
before(async () => {
  delete process.env.CORTEX_USER;
  llm = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => { raw += c; });
    req.on("end", () => {
      const body = JSON.parse(raw) as { model: string; output_config?: { effort?: string } };
      const kind = kindOf(raw);
      calls.push({ kind, model: body.model, effort: body.output_config?.effort, body: raw });
      if (lightDown && kind === "light") { res.writeHead(500); res.end("{}"); return; }
      sse(res, JSON.stringify(answer(kind, raw)));
    });
  });
  await new Promise<void>((r) => llm.listen(0, "127.0.0.1", r));
  process.env.LLM_BASE_URL = `http://127.0.0.1:${(llm.address() as AddressInfo).port}`;
  const { ensureCoursesLoaded } = await import("../lib/courses");
  await ensureCoursesLoaded();
});

beforeEach(() => {
  calls.length = 0;
  flagExercises = () => [];
  flagQcm = () => [];
  solution = SOLUTION;
  designed = 0;
  flawedQcm = false;
  lightDown = false;
  process.env.CORTEX_GEN_MODE = "light";
});

after(async () => {
  await new Promise((r) => llm.close(r));
  for (const k of ["CORTEX_DATA_DIR", "LLM_PROVIDER", "LLM_API_KEY", "LLM_ALLOW_OPUS", "LLM_MAX_RETRIES", "LLM_BASE_URL", "MAX_COURSES_CREATED_PER_HOUR", "MAX_COURSES_PER_USER", "CORTEX_GEN_MODE"]) delete process.env[k];
  fs.rmSync(tmp, { recursive: true, force: true });
});

const of = (kind: string) => calls.filter((c) => c.kind === kind);
/** Aucun libellé de vérification en mode light, même dans les étapes (décision de Ben du 06/12/2026). */
const LABEL = /vérifi|\brelue?s?\b|relecture|aveugle|prouvé/i;
const labelled = (steps: string[]) => steps.filter((x) => LABEL.test(x));
const summary = () => calls.map((c) => c.kind).join(",");

async function writtenExam(count: number) {
  const { runWithCourse } = await import("../db/client");
  const { generateExamViaClaudeCode } = await import("../lib/exam");
  const { q } = await import("../db/q");
  const steps: string[] = [];
  return runWithCourse("ml", async () => {
    const r = await generateExamViaClaudeCode({ count, onStep: (s) => { steps.push(s); } });
    const rows = await q.all<{ statement_html: string; verified: number | null; verify_method: string | null }>(`SELECT statement_html, verified, verify_method FROM exam_questions WHERE exam_id = ? ORDER BY id`, r.id);
    return { r, rows, steps };
  });
}

test("examen en mode light : 0 vérification, 1 appel léger (Sonnet, low) par lot, aucun appel Opus sans signalement", async () => {
  const { r, rows, steps } = await writtenExam(4);
  assert.equal(r.produced, 4, steps.join("\n"));
  assert.deepEqual(labelled(steps), [], "aucune étape ne parle de vérification ni de relecture");
  // 4 exercices hors architecte : 2 lots de 2.
  assert.equal(of("batch").length, 2, summary());
  assert.equal(of("verify").length, 0, `aucune re-résolution ni comparaison : ${summary()}`);
  assert.equal(of("light").length, 2, `une passe légère par lot : ${summary()}`);
  for (const c of of("light")) {
    assert.equal(c.model, "claude-sonnet-5-5");
    assert.equal(c.effort, "low");
  }
  assert.equal(of("fix").length, 0, "rien de signalé : aucun appel Opus de réécriture");
  assert.equal(calls.length, 4, summary());
  assert.ok(rows.every((x) => x.verified === 1 && x.verify_method === "light"), JSON.stringify(rows));
  // La consigne d'énoncés auto-suffisants reste dans la rédaction.
  assert.match(of("batch")[0].body, /ÉNONCÉ AUTO-SUFFISANT/);
});

test("examen en mode light : un lot signalé → UN appel Opus (medium) qui écrit l'hypothèse, sans 2e passe", async () => {
  // Seul le premier lot appelé a un exercice ambigu.
  let lots = 0;
  flagExercises = () => (lots++ === 0 ? [1] : []);
  const { r, rows } = await writtenExam(4);
  assert.equal(r.produced, 4);
  assert.equal(of("light").length, 2, summary());
  assert.equal(of("fix").length, 1, `réécriture seulement pour le lot signalé : ${summary()}`);
  assert.equal(of("fix")[0].model, "claude-opus-5-5");
  assert.equal(of("fix")[0].effort, "medium");
  assert.match(of("fix")[0].body, /HYPOTHÈSE MANQUANTE SIGNALÉE : Le cache ARP/);
  assert.equal(of("verify").length, 0, summary());
  // L'énoncé réécrit part, une seule fois ; pas de nouvelle passe légère après la réécriture.
  assert.equal(rows.filter((x) => x.statement_html === FIXED_STATEMENT).length, 1, JSON.stringify(rows.map((x) => x.statement_html.slice(0, 80))));
  assert.equal(calls.length, 5, summary());
});

test("lot de 3, seul le 3e signalé : la réécriture revient sur le 3e (numérotation 0..k-1 du prompt)", async () => {
  flagExercises = () => [2];
  const { lightReviewExercises } = await import("../lib/light-review");
  const { questions, stats } = await lightReviewExercises([exercise(0), exercise(1), exercise(2)]);
  assert.equal(of("fix").length, 1, summary());
  assert.match(of("fix")[0].body, /EXERCICE 0 — ARP 2/);
  assert.equal(stats.fixed, 1);
  assert.deepEqual(questions.map((q) => q.statement_tex === FIXED_STATEMENT), [false, false, true]);
});

test("contrôle sans modèle : une égalité fausse du corrigé déclenche la réécriture même sans signalement léger", async () => {
  solution = SOLUTION.replace("soit 1,2 ms.", "soit $2 + 2 = 5$ ms.");
  const { lightReviewExercises } = await import("../lib/light-review");
  const { questions, report, stats } = await lightReviewExercises([exercise(0)]);
  assert.equal(stats.flagged, 1);
  assert.equal(of("light").length, 1);
  assert.equal(of("fix").length, 1, summary());
  assert.match(of("fix")[0].body, /égalité du corrigé à recalculer/);
  assert.equal(questions[0].solution_tex, SOLUTION);
  assert.equal(report.results[0].verified, 1);
  assert.equal(report.fixed, 1);
});

test("réécriture inutilisable (sous-question perdue) : l'original part, marqué, jamais retiré", async () => {
  const { acceptFix } = await import("../lib/light-review");
  const q = exercise(0);
  const lost = FIXED_STATEMENT.split("\n\\subq{1.2}")[0];
  assert.equal(acceptFix(q, { statement_tex: lost, solution_tex: "", answer_changed: false }), null);
  assert.equal(acceptFix(q, { statement_tex: FIXED_STATEMENT, solution_tex: "", answer_changed: true }), null, "réponse changée sans corrigé : refusé");
  assert.equal(acceptFix(q, { statement_tex: FIXED_STATEMENT, solution_tex: "", answer_changed: false })?.statement_tex, FIXED_STATEMENT);
});

test("passe légère indisponible : les exercices partent tels quels, non relus, sans réécriture", async () => {
  const { lightReviewExercises } = await import("../lib/light-review");
  lightDown = true;
  const { questions, report } = await lightReviewExercises([exercise(0), exercise(1)]);
  assert.equal(questions.length, 2);
  assert.ok(report.results.every((x) => x.verified === null), JSON.stringify(report.results));
  assert.equal(of("fix").length, 0, summary());
});

test("exercice seul en mode light : architecte sans audit adversarial ni vérification, 1 appel léger", async () => {
  const { runWithCourse } = await import("../db/client");
  const { generateTargetedExercise } = await import("../lib/exam");
  const out = await runWithCourse("ml", () => generateTargetedExercise("cache ARP"));
  assert.ok(out.id > 0);
  assert.equal(of("audit").length, 0, `aucun audit adversarial : ${summary()}`);
  assert.equal(of("verify").length, 0, summary());
  assert.equal(of("light").length, 1, summary());
  assert.equal(of("fix").length, 0, summary());
});

test("interrupteur absent : aucune passe légère, la vérification d'avant tourne", async () => {
  delete process.env.CORTEX_GEN_MODE;
  const { r } = await writtenExam(2);
  assert.equal(r.produced, 2);
  assert.equal(of("light").length, 0, summary());
  assert.equal(of("fix").length, 0, summary());
  assert.ok(of("verify").length >= 1, `vérification historique : ${summary()}`);
  assert.doesNotMatch(of("batch")[0].body, /ÉNONCÉ AUTO-SUFFISANT/, "sans interrupteur, prompt de rédaction inchangé");
});

const NOTIONS = Array.from({ length: 12 }, (_, i) => `Notion fictive ${String.fromCharCode(65 + i)}`);
let courseN = 0;
async function qcmCourse(): Promise<string> {
  const { buildCourseRow } = await import("../lib/course-create");
  const { insertCourse } = await import("../db/courses-store");
  const { reloadCourses } = await import("../lib/courses");
  const { runWithCourse, ensureFts } = await import("../db/client");
  const { q } = await import("../db/q");
  const { indexItemForSearch } = await import("../lib/search");
  const row = buildCourseRow({ name: `Cours fictif light ${++courseN}`, code: "FIC-202", language: "fr", examFormat: { kind: "qcm" } }, "owner");
  await insertCourse(row);
  await reloadCourses();
  await runWithCourse(row.id, async () => {
    ensureFts();
    for (const t of ["sources", "items", "topics"]) await q.ensureTable(t);
    const text = "Équité des modèles, taux de faux positifs, impact disparate, modération de contenus.";
    const sid = await q.insert(`INSERT INTO sources (type, title, path, year, recency_weight) VALUES (?,?,?,?,?)`, "course_pdf", "Séances", "course_pdf/s1", null, 1);
    const iid = await q.insert(`INSERT INTO items (source_id, type, title, text) VALUES (?,?,?,?)`, sid, "course_pdf", "Séances", text);
    await indexItemForSearch(iid, sid, "Séances", text);
    for (const label of NOTIONS) await q.run(`INSERT INTO topics (label, method, exam_weight, exam_count) VALUES (?,?,?,?)`, label, null, 3, 1);
  });
  return row.id;
}

async function qcmExam(count: number) {
  const id = await qcmCourse();
  const { runWithCourse } = await import("../db/client");
  const { generateQcmExam, getQcmExam } = await import("../lib/qcm");
  const steps: string[] = [];
  return runWithCourse(id, async () => {
    const r = await generateQcmExam({ count, openCount: 0, onStep: (s) => { steps.push(s); } });
    return { r, steps, items: (await getQcmExam(r.id, true))!.items };
  });
}

test("QCM en mode light : 0 vérification à l'aveugle, 0 revue finale, 1 appel léger, Opus seulement si signalé", async () => {
  const { r, items, steps } = await qcmExam(8);
  assert.equal(r.count, 8, `${summary()}\n${steps.join("\n")}`);
  assert.deepEqual(labelled(steps), [], "aucune étape ne parle de vérification ni de relecture");
  assert.equal(of("verify").length, 0, `ni vérification ni revue finale : ${summary()}`);
  assert.equal(of("light-qcm").length, 1, summary());
  assert.equal(of("light-qcm")[0].model, "claude-sonnet-5-5");
  assert.equal(of("light-qcm")[0].effort, "low");
  assert.equal(of("fix-qcm").length, 0, summary());
  assert.equal(items.length, 8);
});

test("QCM en mode light : une option défendable est reformulée par UN appel Opus (medium), clé gardée", async () => {
  flagQcm = () => [{ index: 2, ambiguous: false, defensible_options: [1], hint: "L'option 1 se défend si l'on lit « taux » au sens large." }];
  const { r, items } = await qcmExam(8);
  assert.equal(r.count, 8, summary());
  assert.equal(of("light-qcm").length, 1, summary());
  assert.equal(of("fix-qcm").length, 1, summary());
  assert.equal(of("fix-qcm")[0].model, "claude-opus-5-5");
  assert.equal(of("fix-qcm")[0].effort, "medium");
  assert.equal(of("verify").length, 0, `la réécriture n'est pas revérifiée : ${summary()}`);
  const rewritten = items.filter((it) => it.options.some((o) => /reformulée/.test(o)));
  assert.equal(rewritten.length, 1, JSON.stringify(items.map((it) => it.options)));
});

test("QCM en mode light : options répétées et explication hors options → aucun appel de réparation ni de réécriture", async () => {
  flawedQcm = true;
  const { r } = await qcmExam(8);
  assert.ok(r.count >= 1, summary());
  const opus = calls.filter((c) => c.model === "claude-opus-5-5").map((c) => c.kind);
  assert.deepEqual([...new Set(opus)], ["qcm-design"], `Opus ne fait que rédiger : ${summary()}`);
  assert.equal(of("light-qcm").length, 1, summary());
});
