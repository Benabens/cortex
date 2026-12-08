/**
 * GÉNÉRATION SEULE PARTOUT (décision de Ben du 07/12/2026 : « Opus only pour la gen, le reste on s'en
 * pète »). Avec CORTEX_GEN_MODE=light, chaque action qui appelle un modèle est comptée par modèle :
 *  - ce qui PRODUIT le contenu reçu par l'étudiant (drill, correction, exercice Labs, indice du tuteur,
 *    fiche de préparation d'une série) : UN appel Opus, aucune relecture, même si l'interrupteur de
 *    la relecture est posé ;
 *  - le MÉCANIQUE (plan du cours, classement d'une consigne, analyse d'un point faible, schéma) : un
 *    appel Sonnet à l'effort bas ;
 *  - une sortie illisible n'est redemandée qu'une fois ;
 *  - le parcours de révision ne repasse plus ses QCM à la vérification (aucun libellé « vérifié ») ;
 *  - plus aucune passe légère (signalement Sonnet, reformulation Opus) : un contenu = un appel Opus.
 * Faux /v1/messages Anthropic, cours fictifs : aucun appel réel, aucune donnée personnelle.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { NextRequest } from "next/server";
import { after, before, beforeEach, test } from "node:test";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-light-partout-"));
const ENV: Record<string, string> = {
  CORTEX_DATA_DIR: tmp, DB_DRIVER: "postgres", DATABASE_URL: "pglite://memory",
  LLM_PROVIDER: "anthropic", LLM_API_KEY: "sk-ant-test", LLM_ALLOW_OPUS: "1", LLM_MAX_RETRIES: "0",
  CORTEX_CLAUDE_BIN: "/usr/bin/false", CORTEX_LLM_TEST_AUTH: "1",
  MAX_COURSES_CREATED_PER_HOUR: "unlimited", MAX_COURSES_PER_USER: "unlimited",
};
Object.assign(process.env, ENV);
for (const k of ["LLM_MODEL_OPUS", "LLM_MODEL_SONNET", "LLM_MODEL_HAIKU", "CORTEX_KEYS_CONFIRMED", "CORTEX_VERIFY_V2", "CORTEX_SELF_CONTAINED", "CORTEX_CHECK_REVIEW", "CORTEX_DRILL_REVIEW", "LLM_EFFORT_BY_SITE", "LLM_HARD_EFFORT"]) delete process.env[k];

const OPUS = "claude-opus-5-5";
const SONNET = "claude-sonnet-5-5";

const DRILL = {
  concept: "Arbre couvrant minimal",
  statement_html: "<p>Graphe à 4 sommets : arbre couvrant minimal par Kruskal ?</p>",
  hints: ["Trie les arêtes.", "Union-Find.", "Commence par la plus légère.", "Rejette ce qui ferme un cycle.", "(a,b) 1 puis (b,c) 2."],
  solution_html: "<ol><li>(a,b) 1.</li><li>(b,c) 2.</li><li>(c,d) 4 : poids 7.</li></ol>",
  course_terms: [],
};
const CHECK = {
  verdict: "partial", feedback: "Il manque la dernière arête.", correct_solution: "(a,b), (b,c), (c,d) : poids 7.",
  criteria: [{ label: "Arêtes de l'arbre", points: 5, achieved: false, essential: true, justification: "(c,d) manque." }],
};
const EXERCISE = {
  category: "Labs", concept: "Pile d'appels", points: 15,
  statement_tex: String.raw`\subq{1}{Pile}{5} Que vaut la profondeur maximale de la pile pour \texttt{f(3)} ?`,
  solution_tex: String.raw`\subq{1}{Pile}{5} Quatre cadres : f(3), f(2), f(1), f(0).`,
};

type Call = { kind: string; model: string; effort?: string };
const calls: Call[] = [];
/** Réponses illisibles à rendre avant la bonne (sortie qui n'est pas du JSON). */
let garbage = 0;
/** Les QCM conçus ont une explication qui réfute une option absente (contrôle sans modèle). */
let rankedExplanation = false;

function kindOf(raw: string): string {
  if (/Relecture RAPIDE d'énoncés|Relecture RAPIDE des QCM/.test(raw)) return "light";
  if (/Tu es l'auteur de ces (exercices|QCM)/.test(raw)) return "fix";
  if (/RÉSOLUTION INDÉPENDANTE|CONTRÔLE D'UNE PREMIÈRE CORRECTION|Tu contrôles un exercice|CORRIGÉ PROPOSÉ|RÉSOUS-LE toi-même|examinateur exigeant|RELECTEUR|my_solution|second_look|"verdicts"/.test(raw)) return "verify";
  if (/Génère UNE seule question d'entraînement/.test(raw)) return "drill";
  if (/VOICI LA QUESTION D'EXAMEN|QUESTION D'EXAMEN/.test(raw)) return "check";
  if (/Tu es le tuteur/.test(raw)) return "hint";
  if (/Tu prépares un étudiant/.test(raw)) return "series";
  if (/Tu dessines UN schéma/.test(raw)) return "figure";
  if (/PAGES DE GARDE des lectures/.test(raw)) return "plan";
  if (/structurer une faiblesse/.test(raw)) return "weakness";
  if (/\(\d+ QCM\)/.test(raw) && /"items"/.test(raw)) return "qcm-design";
  if (/"edge_case"/.test(raw)) return "design";
  if (/statement_tex/.test(raw)) return "lab";
  return "other";
}

function answer(kind: string, raw: string): unknown {
  switch (kind) {
    case "drill": return DRILL;
    case "check": return CHECK;
    case "hint": return { hint: "Regarde la définition de la loi binomiale.", answer: "E[X] = 4.8" };
    case "series": return { exercises: [{ n: 1, notions: ["Loi binomiale"], method: "Appliquer la définition.", traps: ["Confondre p et 1 - p."], figure: "" }] };
    case "figure": return { spec: { kind: "plot", title: "Loi binomiale", xlabel: "k", ylabel: "P", elements: [{ type: "bars", labels: ["0", "1"], values: [0.4, 0.6] }] } };
    case "plan": return { chapters: [{ lecture_no: 1, title: "Graphes" }, { lecture_no: 2, title: "Arbres" }, { lecture_no: 3, title: "Flots" }] };
    case "weakness": return { topic: "Arbres couvrants", concepts: ["Kruskal", "Union-Find", "Coupe"], explanation: "Revoir la propriété de coupe." };
    case "lab": return EXERCISE;
    case "light": {
      const n = Math.max((raw.match(/EXERCICE \d+ —/g) ?? []).length, (raw.match(/Q\d+\. \(/g) ?? []).length);
      return /QCM/.test(raw) ? { flags: [], notions: [], duplicates: [], repeats: [] } : { results: Array.from({ length: n }, (_, i) => ({ index: i, ambiguous: false, hypothesis: "" })) };
    }
    case "qcm-design": {
      const n = Number(/\((\d+) QCM\)/.exec(raw)?.[1] ?? 1);
      return { items: Array.from({ length: n }, (_, i) => ({
        topic: "Graphes", type: "scq", stem: `Question ${i} : que dit le cours sur les arbres couvrants ${i} ?`,
        options: [`Affirmation juste ${i}.`, `Affirmation inversée ${i}.`, `Affirmation à une condition près ${i}.`, `Affirmation mal attribuée ${i}.`],
        correct: [0], misconceptions: ["", "[inversion] x", "[condition] x", "[attribution] x"],
        explanation: rankedExplanation ? "Il est faux de penser que le chiffrement homomorphe protège toujours les données biométriques sensibles." : "La bonne réponse reprend le cours ; les autres le déforment.", source_fact: "Arbres couvrants, Kruskal.",
      })) };
    }
    case "verify": return { my_solution: "ok", verdict: "ok", agree: true, issue: "", verdicts: [], results: [], second_look: [] };
    default: return {};
  }
}

function sse(res: http.ServerResponse, text: string) {
  res.writeHead(200, { "content-type": "text/event-stream" });
  const send = (event: string, data: object) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  send("message_start", { type: "message_start", message: { id: "msg_t", type: "message", role: "assistant", model: OPUS, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } } });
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
      calls.push({ kind, model: body.model, effort: body.output_config?.effort });
      if (garbage > 0) { garbage--; sse(res, "pas du JSON"); return; }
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
  garbage = 0;
  rankedExplanation = false;
  process.env.CORTEX_GEN_MODE = "light";
});
after(async () => {
  await new Promise((r) => llm.close(r));
  for (const k of [...Object.keys(ENV), "LLM_BASE_URL", "CORTEX_GEN_MODE", "CORTEX_CHECK_REVIEW", "CORTEX_DRILL_REVIEW"]) delete process.env[k];
  fs.rmSync(tmp, { recursive: true, force: true });
});

const summary = () => calls.map((c) => `${c.kind}:${c.model}${c.effort ? `/${c.effort}` : ""}`).join(", ");
const of = (kind: string) => calls.filter((c) => c.kind === kind);
/** Le contrat d'une action qui produit du contenu : un seul appel, Opus, et rien d'autre. */
function oneOpus(kind: string) {
  assert.equal(of("verify").length, 0, `aucune relecture : ${summary()}`);
  assert.equal(calls.length, 1, `un seul appel : ${summary()}`);
  assert.equal(calls[0].kind, kind, summary());
  assert.equal(calls[0].model, OPUS, summary());
}
/** Le contrat d'une action mécanique : un seul appel, Sonnet à l'effort bas. */
function oneSonnetLow(kind: string) {
  assert.equal(calls.length, 1, `un seul appel : ${summary()}`);
  assert.equal(calls[0].kind, kind, summary());
  assert.equal(calls[0].model, SONNET, summary());
  assert.equal(calls[0].effort, "low", summary());
}

const asAssist = async <T,>(course: string, fn: () => Promise<T>) => {
  const { runWithLlmAuthorization } = await import("../lib/llm/authorization");
  const { runWithCourse } = await import("../db/client");
  return runWithCourse(course, () => runWithLlmAuthorization({ kind: "assist", ref: "assist:test:1" }, fn));
};

let courseN = 0;
/** Un cours fictif : une feuille d'exercices et son corrigé, trois supports de cours. */
async function fictiveCourse(): Promise<string> {
  const { buildCourseRow } = await import("../lib/course-create");
  const { insertCourse } = await import("../db/courses-store");
  const { reloadCourses } = await import("../lib/courses");
  const { runWithCourse, ensureFts } = await import("../db/client");
  const { q } = await import("../db/q");
  const { indexItemForSearch } = await import("../lib/search");
  const row = buildCourseRow({ name: `Cours fictif partout ${++courseN}`, code: "FIC-307", language: "fr", examFormat: { kind: "qcm" } }, "owner");
  await insertCourse(row);
  await reloadCourses();
  await runWithCourse(row.id, async () => {
    ensureFts();
    for (const t of ["sources", "items", "topics"]) await q.ensureTable(t);
    const docs: [string, string, string][] = [
      ["serie", "Serie 1 2026", "Exercice 1 : Soit X de loi binomiale B(12, 0.4). Calculer E[X]."],
      ["serie", "Serie 1 2026 corrige", "Exercice 1 : E[X] = n p = 4.8."],
      ["course_pdf", "Lecture 1", "FIC-307 Lecture 1: Graphes 1"],
      ["course_pdf", "Lecture 2", "FIC-307 Lecture 2: Arbres 1"],
      ["course_pdf", "Lecture 3", "FIC-307 Lecture 3: Flots 1"],
    ];
    for (const [type, title, text] of docs) {
      const sid = await q.insert(`INSERT INTO sources (type, title, path, year, recency_weight) VALUES (?,?,?,?,?)`, type, title, `${type}/${title.replace(/ /g, "_")}.pdf`, null, 1);
      const iid = await q.insert(`INSERT INTO items (source_id, type, title, text) VALUES (?,?,?,?)`, sid, type === "serie" ? "page" : type, title, text);
      await indexItemForSearch(iid, sid, title, text);
    }
    await q.run(`INSERT INTO topics (label, method, exam_weight, exam_count) VALUES (?,?,?,?)`, "Graphes", null, 3, 1);
  });
  return row.id;
}

test("drill : UN appel Opus, aucune relecture même avec CORTEX_DRILL_REVIEW=1", async () => {
  process.env.CORTEX_DRILL_REVIEW = "1";
  try {
    const { generateDrill } = await import("../lib/drill");
    const d = await asAssist("cs-202", () => generateDrill("Arbre couvrant minimal"));
    assert.equal(d.hints.length, 5);
    oneOpus("drill");
  } finally { delete process.env.CORTEX_DRILL_REVIEW; }
});

test("check_answer : UN appel Opus, aucune re-résolution ni contrôle (CORTEX_CHECK_REVIEW actif par défaut)", async () => {
  const { checkSolution } = await import("../lib/check-solution");
  const r = await asAssist("cs-202", () => checkSolution({ statement: "<p>Kruskal sur 4 sommets.</p>", answer: "(a,b) puis (b,c)." }));
  assert.equal(r.verdict, "partial");
  oneOpus("check");
});

test("sortie illisible : redemandée UNE fois, pas deux", async () => {
  garbage = 2;
  const { checkSolution } = await import("../lib/check-solution");
  await assert.rejects(asAssist("cs-202", () => checkSolution({ statement: "<p>Kruskal.</p>", answer: "rien" })));
  assert.equal(calls.length, 2, `un essai et une nouvelle tentative : ${summary()}`);
});

test("indice du tuteur : UN appel Opus", async () => {
  const id = await fictiveCourse();
  const { hintFor } = await import("../lib/method/tutor");
  const h = await asAssist(id, () => hintFor("Serie 1 2026", 1, 1));
  assert.ok(h.hint);
  oneOpus("hint");
});

test("fiche de préparation d'une série : UN appel Opus", async () => {
  const id = await fictiveCourse();
  const { runWithCourse } = await import("../db/client");
  const { prepareSeries } = await import("../lib/method/series-prep");
  const { sheetForServer } = await import("../lib/method/exercises");
  await runWithCourse(id, async () => {
    const { sheet } = await sheetForServer("Serie 1 2026");
    await prepareSeries(id, sheet.id);
  });
  oneOpus("series");
});

test("schéma : UN appel Sonnet à l'effort bas", async () => {
  const id = await fictiveCourse();
  const { figureFor } = await import("../lib/method/figure");
  await asAssist(id, () => figureFor({ notion: "Loi binomiale" }));
  oneSonnetLow("figure");
});

test("plan du cours (préparation) : UN appel Sonnet à l'effort bas", async () => {
  const id = await fictiveCourse();
  const { runWithCourse } = await import("../db/client");
  const { deriveCoursePlan } = await import("../lib/course-plan");
  await runWithCourse(id, () => deriveCoursePlan());
  oneSonnetLow("plan");
});

test("analyse d'un point faible : UN appel Sonnet à l'effort bas", async () => {
  const { runWithCourse } = await import("../db/client");
  const { q } = await import("../db/q");
  const wid = await runWithCourse("cs-202", async () => {
    await q.ensureTable("weaknesses");
    return q.insert(`INSERT INTO weaknesses (topic, description) VALUES (?,?)`, "Arbres couvrants", "Je confonds Kruskal et Prim.");
  });
  const { POST } = await import("../app/api/weaknesses/process/route");
  const r = await POST(new NextRequest("http://cortex.test/api/weaknesses/process?course=cs-202", {
    method: "POST", headers: { "content-type": "application/json", "accept-language": "fr" }, body: JSON.stringify({ id: wid }),
  }));
  assert.equal(r.status, 200, await r.clone().text());
  oneSonnetLow("weakness");
});

test("exercice Labs : UN appel Opus, rien d'autre (ni vérification, ni régénération, ni passe légère)", async () => {
  const { runWithCourse } = await import("../db/client");
  const { generateLabExercise } = await import("../lib/labs");
  const steps: string[] = [];
  const out = await runWithCourse("cs-202", () => generateLabExercise("", { onStep: (s) => { steps.push(s); } })).catch((e) => { throw new Error(`${e.message} — ${summary()}`); });
  assert.ok(out.id > 0);
  assert.equal(of("verify").length, 0, `aucune vérification : ${summary()}`);
  assert.equal(of("lab").length, 1, summary());
  assert.equal(of("lab")[0].model, OPUS);
  assert.equal(calls.length, 1, `un seul appel : ${summary()}`);
  assert.deepEqual(steps.filter((s) => /vérifi|aveugle|relecture/i.test(s)), [], "aucun libellé de vérification");
});

test("parcours de révision : QCM générés sans vérification à l'aveugle, aucun libellé « vérifié »", async () => {
  const id = await fictiveCourse();
  const { runWithCourse } = await import("../db/client");
  const { q } = await import("../db/q");
  const { buildParcours, ensureRevisionSchema } = await import("../lib/revision");
  const rows = await runWithCourse(id, async () => {
    await ensureRevisionSchema();
    await q.run(`INSERT INTO bank_questions (kind, topic, statement, lecture_rank) VALUES (?,?,?,?)`, "qcm", "Graphes", "Question d'annale fictive.", 1);
    await buildParcours({ budgetQcm: 1, budgetOpen: 0 });
    return q.all<{ verified: number | null; verify_method: string | null }>(`SELECT verified, verify_method FROM revision_plan`);
  });
  assert.equal(of("verify").length, 0, `aucune vérification : ${summary()}`);
  assert.ok(of("qcm-design").length >= 1, summary());
  assert.ok(of("qcm-design").every((c) => c.model === OPUS), summary());
  assert.ok(rows.length >= 1, summary());
  assert.ok(rows.every((r) => r.verified == null && r.verify_method === "light"), JSON.stringify(rows));
});

test("parcours de révision : une question ouverte = UN appel Opus (conception et rédaction ensemble)", async () => {
  const id = await fictiveCourse();
  const { runWithCourse } = await import("../db/client");
  const { q } = await import("../db/q");
  const { buildParcours, ensureRevisionSchema } = await import("../lib/revision");
  const r = await runWithCourse(id, async () => {
    await ensureRevisionSchema();
    await q.run(`INSERT INTO bank_questions (kind, topic, statement, lecture_rank) VALUES (?,?,?,?)`, "open", "Graphes", "Question ouverte d'annale fictive.", 1);
    return buildParcours({ budgetQcm: 0, budgetOpen: 1 });
  });
  assert.equal(r.open, 1, summary());
  // Les QCM du parcours (un appel par lot) à part, l'ouverte n'a qu'un appel.
  const open = calls.filter((c) => c.kind !== "qcm-design");
  assert.deepEqual(open.map((c) => `${c.kind}:${c.model}`), [`lab:${OPUS}`], `ni conception à part, ni audit, ni passe légère : ${summary()}`);
});

test("parcours de révision : les contrôles sans modèle restent (explication qui réfute une option absente → écartée)", async () => {
  rankedExplanation = true;
  const id = await fictiveCourse();
  const { runWithCourse } = await import("../db/client");
  const { q } = await import("../db/q");
  const { buildParcours, ensureRevisionSchema } = await import("../lib/revision");
  const r = await runWithCourse(id, async () => {
    await ensureRevisionSchema();
    await q.run(`INSERT INTO bank_questions (kind, topic, statement, lecture_rank) VALUES (?,?,?,?)`, "qcm", "Graphes", "Question d'annale fictive.", 1);
    const out = await buildParcours({ budgetQcm: 1, budgetOpen: 0 });
    return { ...out, rows: await q.all(`SELECT explanation FROM revision_plan`) };
  });
  assert.equal(of("verify").length, 0, summary());
  assert.equal(r.qcm, 0, JSON.stringify(r.rows) + "la question au défaut relevé sans modèle n'entre pas dans le parcours");
});

test("interrupteur absent : la relecture de check_answer d'avant tourne encore", async () => {
  delete process.env.CORTEX_GEN_MODE;
  const { checkSolution } = await import("../lib/check-solution");
  await asAssist("cs-202", () => checkSolution({ statement: "<p>Kruskal sur 4 sommets.</p>", answer: "(a,b) puis (b,c)." }));
  assert.ok(of("verify").length >= 1, `relecture historique : ${summary()}`);
});
