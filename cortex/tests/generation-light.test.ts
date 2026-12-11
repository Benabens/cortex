/**
 * GÉNÉRATION SEULE (CORTEX_GEN_MODE=light, décisions de Ben du 05/12 et du 07/12/2026 : « Opus 5.5
 * est bon, pas besoin de vérifier »). Verrouillé : en mode light, un contenu produit = UN appel Opus
 * (l'exercice d'un lot, l'exercice seul conçu ET rédigé d'un coup, un lot de QCM, une question
 * ouverte), et plus aucun autre appel : ni vérification (re-résolution, comparaison, régénération,
 * audit adversarial, revue finale), ni passe légère (signalement Sonnet, reformulation Opus). Restent
 * les contrôles sans modèle (accolades LaTeX, égalités recalculées, sous-questions sans réponse,
 * figure, options répétées). Sans l'interrupteur, la vérification d'avant.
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

type Call = { kind: string; model: string; effort?: string; body: string };
const calls: Call[] = [];
/** Corrigé rendu par la génération (une égalité fausse : contrôle sans modèle). */
let solution = SOLUTION;
let designed = 0;
/** Les QCM conçus répètent un distracteur et réfutent une option absente (contrôles sans modèle). */
let flawedQcm = false;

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
  solution = SOLUTION;
  designed = 0;
  flawedQcm = false;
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

test("examen en mode light : un appel Opus par lot de rédaction, rien d'autre", async () => {
  const { r, rows, steps } = await writtenExam(4);
  assert.equal(r.produced, 4, steps.join("\n"));
  assert.deepEqual(labelled(steps), [], "aucune étape ne parle de vérification ni de relecture");
  // 4 exercices hors architecte : 2 lots de 2.
  assert.equal(of("batch").length, 2, summary());
  assert.ok(calls.every((c) => c.kind === "batch" && c.model === "claude-opus-5-5"), `ni vérification, ni passe légère, ni réécriture : ${summary()}`);
  assert.equal(calls.length, 2, summary());
  assert.ok(rows.every((x) => x.verified === 1 && x.verify_method === "light"), JSON.stringify(rows));
  // La consigne d'énoncés auto-suffisants reste dans la rédaction.
  assert.match(of("batch")[0].body, /ÉNONCÉ AUTO-SUFFISANT/);
});

test("contrôle sans modèle : une égalité fausse du corrigé est relevée sans aucun appel, l'exercice part tel quel, marqué", async () => {
  solution = SOLUTION.replace("soit 1,2 ms.", "soit $2 + 2 = 5$ ms.");
  const { lightCheckExercises } = await import("../lib/light-review");
  const { questions, report } = await lightCheckExercises([exercise(0), { ...exercise(1), solution_tex: SOLUTION }]);
  assert.equal(calls.length, 0, summary());
  assert.equal(questions[0].solution_tex, solution, "jamais réécrit ni retiré");
  assert.deepEqual(report.results.map((x) => [x.verified, x.method]), [[0, "light"], [1, "light"]]);
  assert.match(report.results[0].issue ?? "", /égalité du corrigé à recalculer/);
  assert.equal(report.removed, 0);
});

test("contrôle sans modèle : accolades LaTeX réparées et sous-question sans réponse relevée", async () => {
  const { lightCheckExercises } = await import("../lib/light-review");
  const lost = SOLUTION.split("\n\\subq{1.2}")[0];
  const { questions, report } = await lightCheckExercises([{ ...exercise(0), solution_tex: lost }]);
  assert.equal(calls.length, 0, summary());
  assert.equal(questions.length, 1);
  assert.equal(report.results[0].verified, 0);
  assert.match(report.results[0].issue ?? "", /sous-question\(s\) sans réponse/);
});

test("exercice seul en mode light : UN appel Opus qui conçoit et rédige (site writeFromDesign, effort par site)", async () => {
  process.env.LLM_EFFORT_BY_SITE = "writeFromDesign=medium,designTrap=low";
  try {
    const { runWithCourse } = await import("../db/client");
    const { generateTargetedExercise } = await import("../lib/exam");
    const out = await runWithCourse("ml", () => generateTargetedExercise("cache ARP"));
    assert.ok(out.id > 0);
    assert.equal(calls.length, 1, `un seul appel : ${summary()}`);
    assert.equal(calls[0].model, "claude-opus-5-5");
  } finally {
    delete process.env.LLM_EFFORT_BY_SITE;
  }
});

test("architecte en mode light : conception et rédaction en UN appel Opus, même format de sortie", async () => {
  process.env.LLM_EFFORT_BY_SITE = "writeFromDesign=medium,designTrap=low";
  try {
    const { runWithCourse } = await import("../db/client");
    const { architectQuestion } = await import("../lib/architect");
    const { getProfile } = await import("../lib/course-profile");
    const r = await runWithCourse("cs-202", () => architectQuestion(getProfile("cs-202").archetypes[0], "arbres binaires de recherche", 20, { maxRounds: 0 }));
    assert.equal(calls.length, 1, `ni conception à part, ni audit : ${summary()}`);
    assert.equal(calls[0].kind, "write", summary());
    assert.equal(calls[0].model, "claude-opus-5-5");
    assert.equal(calls[0].effort, "medium", "LLM_EFFORT_BY_SITE s'applique au site writeFromDesign");
    // La consigne de conception est dans le prompt de rédaction, sans fiche à remplir à part.
    assert.match(calls[0].body, /CONÇOIS/);
    assert.doesNotMatch(calls[0].body, /FICHE DE CONCEPTION À RESPECTER/);
    assert.equal(r.q.statement_tex, STATEMENT);
    assert.equal(r.q.points, 20);
    assert.deepEqual(r.auditLog, []);
  } finally {
    delete process.env.LLM_EFFORT_BY_SITE;
  }
});

test("architecte hors mode light : conception puis rédaction, deux appels comme avant", async () => {
  delete process.env.CORTEX_GEN_MODE;
  const { runWithCourse } = await import("../db/client");
  const { architectQuestion } = await import("../lib/architect");
  const { getProfile } = await import("../lib/course-profile");
  await runWithCourse("cs-202", () => architectQuestion(getProfile("cs-202").archetypes[0], "arbres binaires de recherche", 20, { maxRounds: 0 }));
  assert.deepEqual(calls.map((c) => c.kind), ["design", "write"], summary());
  assert.match(calls[1].body, /FICHE DE CONCEPTION À RESPECTER/);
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

test("QCM en mode light : un appel Opus par lot de QCM, aucune revue (ni Sonnet ni réécriture)", async () => {
  const { r, items, steps } = await qcmExam(8);
  assert.equal(r.count, 8, `${summary()}\n${steps.join("\n")}`);
  assert.deepEqual(labelled(steps), [], "aucune étape ne parle de vérification ni de relecture");
  assert.ok(calls.length >= 1 && calls.every((c) => c.kind === "qcm-design" && c.model === "claude-opus-5-5"), summary());
  assert.equal(items.length, 8);
});

test("QCM en mode light : options répétées et explication hors options → contrôles sans modèle, aucun autre appel", async () => {
  flawedQcm = true;
  const { r } = await qcmExam(8);
  assert.ok(r.count >= 1, summary());
  assert.deepEqual([...new Set(calls.map((c) => `${c.kind}:${c.model}`))], ["qcm-design:claude-opus-5-5"], `Opus ne fait que rédiger : ${summary()}`);
});

test("QCM en mode light avec questions ouvertes : chaque ouverte = UN appel Opus", async () => {
  const id = await qcmCourse();
  const { runWithCourse } = await import("../db/client");
  const { generateQcmExam } = await import("../lib/qcm");
  const steps: string[] = [];
  const r = await runWithCourse(id, () => generateQcmExam({ count: 8, openCount: 2, onStep: (s) => { steps.push(s); } }));
  assert.equal(r.count, 8, `${summary()}\n${steps.join("\n")}`);
  assert.equal(of("write").length, 2, `une rédaction par ouverte : ${summary()}`);
  assert.equal(of("design").length, 0, summary());
  assert.ok(calls.every((c) => c.model === "claude-opus-5-5" && ["qcm-design", "write"].includes(c.kind)), summary());
  // Les deux ouvertes sont rédigées en \subq{1.x} : la seconde sort en 2.x (11/12/2026), corrigé compris.
  const { q } = await import("../db/q");
  const open = await runWithCourse(id, () => q.all<{ statement_html: string; solution_html: string }>(
    `SELECT statement_html, solution_html FROM exam_questions WHERE exam_id = ? AND source_inspiration = 'qcm-open' ORDER BY id`, r.id,
  ));
  assert.equal(open.length, 2);
  open.forEach((o, i) => {
    for (const t of [o.statement_html, o.solution_html]) {
      assert.deepEqual([...t.matchAll(/\\subq\{([^}]+)\}/g)].map((m) => m[1]), [`${i + 1}.1`, `${i + 1}.2`], `ouverte ${i + 1}`);
    }
  });
});
