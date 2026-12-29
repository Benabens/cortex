/**
 * MODÈLE PAR SITE (décisions de Ben des 23 et 24/11/2026) : Opus 5.5 à l'effort haut pour le
 * difficile (rédiger un énoncé ou un corrigé, corriger une réponse, vérifier), Sonnet 5.5 pour le
 * mécanique (extraction, classement, OCR, plan, analyse d'un point faible). Étape 1 (24/11) :
 * LLM_ALLOW_OPUS=assist, Opus pour le drill et la correction seulement ; étape 2 (01/12, prix
 * 30 / 18 / 8 / 0,5) : LLM_ALLOW_OPUS=1, Opus sur tous les sites difficiles. Verrouillé :
 *  - LLM_ALLOW_OPUS=assist : « opus » → claude-opus-5-6 pour une aide, claude-sonnet-5-6 pour un job ;
 *    LLM_ALLOW_OPUS=1 : claude-opus-5-6 partout ; absent : claude-sonnet-5-6 ; « sonnet » → claude-sonnet-5-6 ;
 *  - un drill et une correction partent sur claude-opus-5-6 à l'effort haut — l'ancienne règle
 *    « une aide ne part jamais sur Opus » a coûté deux corrigés faux le 22/11 ;
 *  - les sites mécaniques demandent « sonnet », les sites difficiles « opus » ;
 *  - la grille de prix connaît Opus 5.5 et Sonnet 5.5 (sinon : tarif le plus cher, surcompté).
 *  - génération seule (CORTEX_GEN_MODE=light, 07/12) : ce que l'étudiant reçoit (indice du tuteur, fiche
 *    de préparation d'une série) passe sur Opus ; un appel « sonnet » sans effort part à l'effort bas ;
 *    l'architecte conçoit et rédige en UN appel Opus, compté et réglé (LLM_EFFORT_BY_SITE) sous le site
 *    writeFromDesign ; designTrap n'est plus appelé.
 *
 * Seam : lib/llm complete() sur le provider anthropic, faux /v1/messages en SSE. Aucun appel réel.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, test } from "node:test";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-modeles-"));
const ENV: Record<string, string> = {
  CORTEX_DATA_DIR: tmp, DB_DRIVER: "postgres", DATABASE_URL: "pglite://memory",
  LLM_PROVIDER: "anthropic", LLM_API_KEY: "sk-ant-test", LLM_ALLOW_OPUS: "assist", LLM_MAX_RETRIES: "0",
  CORTEX_LLM_TEST_AUTH: "1",
};
Object.assign(process.env, ENV);
// Les ids viennent des défauts du code, pas d'une variable posée.
for (const k of ["LLM_MODEL_OPUS", "LLM_MODEL_SONNET", "LLM_MODEL_HAIKU"]) delete process.env[k];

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

let server: http.Server;
let reply = JSON.stringify(DRILL);
const bodies: Array<{ model: string; max_tokens: number; output_config?: { effort?: string }; messages?: { content: unknown }[] }> = [];
/** Appel de correction (hors relecture, lib/assist-review) parmi les appels reçus. */
const grading = () => bodies.filter((b) => /VOICI LA QUESTION D'EXAMEN/.test(JSON.stringify(b.messages ?? [])) && !/CONTRÔLE D'UNE PREMIÈRE CORRECTION/.test(JSON.stringify(b.messages ?? [])));

function sse(res: http.ServerResponse, text: string) {
  res.writeHead(200, { "content-type": "text/event-stream" });
  const send = (event: string, data: object) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  send("message_start", { type: "message_start", message: { id: "msg_t", type: "message", role: "assistant", model: "claude-opus-5-5", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } } });
  send("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
  send("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } });
  send("content_block_stop", { type: "content_block_stop", index: 0 });
  send("message_delta", { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 20 } });
  send("message_stop", { type: "message_stop" });
  res.end();
}

before(async () => {
  delete process.env.CORTEX_USER;
  server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (d) => (raw += d));
    req.on("end", () => { bodies.push(JSON.parse(raw || "{}")); sse(res, reply); });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  process.env.LLM_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const { ensureCoursesLoaded } = await import("../lib/courses");
  await ensureCoursesLoaded();
});
beforeEach(() => { bodies.length = 0; });
after(async () => {
  await new Promise((r) => server.close(r));
  for (const k of [...Object.keys(ENV), "LLM_BASE_URL"]) delete process.env[k];
  fs.rmSync(tmp, { recursive: true, force: true });
});

const asAssist = async <T,>(fn: () => Promise<T>) => {
  const { runWithLlmAuthorization } = await import("../lib/llm/authorization");
  const { runWithCourse } = await import("../db/client");
  return runWithCourse("cs-202", () => runWithLlmAuthorization({ kind: "assist", ref: "assist:test:1" }, fn));
};

test("alias : LLM_ALLOW_OPUS=assist n'ouvre Opus qu'aux aides ; =1 partout ; absent : Sonnet 5 ; sonnet → Sonnet 5.5", async () => {
  const { mapModel } = await import("../lib/llm/config");
  assert.equal(mapModel("sonnet", "anthropic"), "claude-sonnet-5-6");
  assert.equal(mapModel("opus", "anthropic", true), "claude-opus-5-6", "aide : Opus 5.6");
  assert.equal(mapModel("opus", "anthropic"), "claude-sonnet-5-6", "job : modèle actuel des examens");
  try {
    process.env.LLM_ALLOW_OPUS = "1";
    assert.equal(mapModel("opus", "anthropic"), "claude-opus-5-6");
    assert.equal(mapModel("opus", "anthropic", true), "claude-opus-5-6");
    delete process.env.LLM_ALLOW_OPUS;
    assert.equal(mapModel("opus", "anthropic", true), "claude-sonnet-5-6");
    assert.equal(mapModel("opus", "anthropic"), "claude-sonnet-5-6");
  } finally { process.env.LLM_ALLOW_OPUS = "assist"; }
});

test("un job (examen, QCM, exercice) qui demande « opus » reste sur claude-sonnet-5-6 avec LLM_ALLOW_OPUS=assist", async () => {
  reply = "ok";
  const { complete } = await import("../lib/llm");
  const { runWithCourse } = await import("../db/client");
  await runWithCourse("cs-202", () => complete({ prompt: "Énoncé", model: "opus" }));
  assert.equal(bodies.length, 1);
  assert.equal(bodies[0].model, "claude-sonnet-5-6");
});

test("un drill (aide) part sur claude-opus-5-6 à l'effort haut quand LLM_ALLOW_OPUS=assist", async () => {
  reply = JSON.stringify(DRILL);
  const { generateDrill } = await import("../lib/drill");
  const d = await asAssist(() => generateDrill("Arbre couvrant minimal"));
  assert.equal(d.hints.length, 5);
  assert.ok(bodies.length >= 1);
  assert.equal(bodies[0].model, "claude-opus-5-6", "le drill rédige un corrigé : Opus");
  assert.equal(bodies[0].output_config?.effort, "high");
  const { ASSIST_MAX_TOKENS_CAP } = await import("../lib/llm");
  assert.ok(bodies[0].max_tokens <= ASSIST_MAX_TOKENS_CAP, `réponse bornée (${bodies[0].max_tokens})`);
});

test("une correction (check_answer) part sur claude-opus-5-6 à l'effort haut, avec LLM_ALLOW_OPUS=assist comme =1", async () => {
  reply = JSON.stringify(CHECK);
  const { checkSolution } = await import("../lib/check-solution");
  const r = await asAssist(() => checkSolution({ statement: "<p>Kruskal sur 4 sommets.</p>", answer: "(a,b) puis (b,c)." }));
  assert.equal(r.verdict, "partial");
  assert.equal(grading().length, 1);
  assert.equal(grading()[0].model, "claude-opus-5-6", "corriger une réponse : Opus");
  assert.equal(grading()[0].output_config?.effort, "high");
  // Relecture (re-résolution sans la réponse, comparaison) : Opus aussi, à l'effort moyen.
  assert.ok(bodies.length > 1 && bodies.every((b) => b.model === "claude-opus-5-6"), JSON.stringify(bodies.map((b) => b.model)));
  bodies.length = 0;
  process.env.LLM_ALLOW_OPUS = "1";
  try {
    await asAssist(() => checkSolution({ statement: "<p>Kruskal sur 4 sommets.</p>", answer: "(a,b) puis (b,c)." }));
    assert.equal(grading()[0].model, "claude-opus-5-6");
  } finally { process.env.LLM_ALLOW_OPUS = "assist"; }
});

test("une aide mécanique (analyse d'un point faible) reste sur Sonnet, même si l'appelant demande Opus", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "app/api/weaknesses/process/route.ts"), "utf8");
  assert.match(src, /const chosenModel = model === "haiku" \? "haiku" : "sonnet";/);
});

/** Sites MÉCANIQUES : jamais « opus ». Un nouveau site mécanique s'ajoute ici. */
const MECHANICAL = [
  "lib/qcm-facts.ts", "lib/intake.ts", "lib/course-plan.ts", "lib/exam-dna.ts", "lib/exam-index.ts",
  "lib/program.ts", "lib/conversation-mining.ts", "app/api/weaknesses/analyze/route.ts",
  "lib/format.ts", "lib/revision.ts", "lib/method/figure.ts", "lib/method/format-note.ts",
];
/** Sites DIFFICILES : rédaction, correction, vérification. */
const HARD = ["lib/drill.ts", "lib/check-solution.ts", "lib/qcm.ts", "lib/verify.ts", "lib/blocks.ts", "lib/labs.ts", "lib/exam.ts"];

test("classement des sites : le mécanique demande sonnet, le difficile opus", () => {
  const root = path.join(__dirname, "..");
  for (const f of MECHANICAL) {
    const src = fs.readFileSync(path.join(root, f), "utf8");
    assert.doesNotMatch(src, /model: "opus"|\?\? "opus"/, `${f} est mécanique : « sonnet »`);
    assert.match(src, /model: "sonnet"|\?\? "sonnet"/, `${f} appelle le modèle en « sonnet »`);
  }
  for (const f of HARD) assert.match(fs.readFileSync(path.join(root, f), "utf8"), /model: "opus"/, `${f} est difficile : « opus »`);
  // architect : P1-P3 difficiles, l'identification d'une image mécanique ; qcm-evidence : le second
  // regard hors cours est un classement, la réécriture des explications une rédaction.
  // Génération seule : l'indice et la fiche de préparation sont du contenu rendu, écrits par Opus ;
  // sans l'interrupteur, Sonnet comme avant.
  for (const f of ["lib/method/tutor.ts", "lib/method/series-prep.ts"]) {
    const src = fs.readFileSync(path.join(root, f), "utf8");
    assert.match(src, /genLightEnabled\(\)/, `${f} suit CORTEX_GEN_MODE`);
    assert.match(src, /"opus"/, `${f} : Opus en génération seule`);
    assert.match(src, /"sonnet"/, `${f} : Sonnet sans l'interrupteur`);
  }
  for (const f of ["lib/architect.ts", "lib/qcm-evidence.ts"]) {
    const src = fs.readFileSync(path.join(root, f), "utf8");
    assert.match(src, /model: "opus"/);
    assert.match(src, /model: "sonnet"/);
  }
  // Génération seule (07/12) : les contrôles d'un exercice rédigé se font sans modèle.
  assert.doesNotMatch(fs.readFileSync(path.join(root, "lib/light-review.ts"), "utf8"), /@\/lib\/llm|model: "/, "lib/light-review n'appelle aucun modèle");
});

test("grille de prix : Opus 5.5 4/20 $ (cache 0,20/5), Sonnet 5.5 2/10 $ (cache 0,10/2,5), Opus 4.x inchangé", async () => {
  const { rateFor, estimateCostUsd } = await import("../lib/billing/usage");
  assert.deepEqual(rateFor("claude-opus-5-5"), { inPerM: 4, outPerM: 20, cacheReadPerM: 0.2, cacheWritePerM: 5 });
  assert.deepEqual(rateFor("claude-sonnet-5-5"), { inPerM: 2, outPerM: 10, cacheReadPerM: 0.1, cacheWritePerM: 2.5 });
  assert.equal(rateFor("claude-opus-4-8").outPerM, 25);
  assert.equal(rateFor("claude-sonnet-5").cacheReadPerM, 0.2, "Sonnet 5 : lignes anciennes de llm_usage");
  // 10 k tokens de sortie Opus 5.5 = 0,20 $.
  assert.equal(Math.round(estimateCostUsd("claude-opus-5-5", 0, 10_000) * 100) / 100, 0.2);
});

test("effort des sites difficiles : défaut du code, LLM_HARD_EFFORT le règle, une valeur inconnue garde le défaut", async () => {
  const { hardTaskEffort, HARD_TASK_EFFORT_DEFAULT } = await import("../lib/llm/types");
  const prev = process.env.LLM_HARD_EFFORT;
  try {
    delete process.env.LLM_HARD_EFFORT;
    assert.equal(hardTaskEffort(), HARD_TASK_EFFORT_DEFAULT);
    process.env.LLM_HARD_EFFORT = " High ";
    assert.equal(hardTaskEffort(), "high");
    process.env.LLM_HARD_EFFORT = "max";
    assert.equal(hardTaskEffort(), HARD_TASK_EFFORT_DEFAULT, "max n'existe pas dans LlmEffort");
  } finally {
    if (prev === undefined) delete process.env.LLM_HARD_EFFORT; else process.env.LLM_HARD_EFFORT = prev;
  }
});

test("effort par étape : LLM_EFFORT_BY_SITE règle un seul site et passe avant LLM_HARD_EFFORT", async () => {
  const { hardTaskEffort, HARD_TASK_EFFORT_DEFAULT } = await import("../lib/llm/types");
  const prev = { by: process.env.LLM_EFFORT_BY_SITE, hard: process.env.LLM_HARD_EFFORT };
  try {
    delete process.env.LLM_HARD_EFFORT;
    delete process.env.LLM_EFFORT_BY_SITE;
    assert.equal(hardTaskEffort("reviseFromAudit"), HARD_TASK_EFFORT_DEFAULT, "sans la variable, rien ne change");
    process.env.LLM_EFFORT_BY_SITE = " reviseFromAudit = Medium , designTrap=low,generateBatch=max";
    assert.equal(hardTaskEffort("reviseFromAudit"), "medium");
    assert.equal(hardTaskEffort("designTrap"), "low");
    assert.equal(hardTaskEffort("generateBatch"), HARD_TASK_EFFORT_DEFAULT, "valeur inconnue : effort commun");
    assert.equal(hardTaskEffort("writeFromDesign"), HARD_TASK_EFFORT_DEFAULT, "site absent : effort commun");
    assert.equal(hardTaskEffort(), HARD_TASK_EFFORT_DEFAULT);
    process.env.LLM_HARD_EFFORT = "low";
    assert.equal(hardTaskEffort("writeFromDesign"), "low");
    assert.equal(hardTaskEffort("reviseFromAudit"), "medium", "le réglage par site passe avant le réglage commun");
  } finally {
    if (prev.by === undefined) delete process.env.LLM_EFFORT_BY_SITE; else process.env.LLM_EFFORT_BY_SITE = prev.by;
    if (prev.hard === undefined) delete process.env.LLM_HARD_EFFORT; else process.env.LLM_HARD_EFFORT = prev.hard;
  }
});

test("génération seule : un appel « sonnet » sans effort part à l'effort bas ; un effort demandé est gardé ; Opus n'est pas touché", async () => {
  reply = "ok";
  const { complete } = await import("../lib/llm");
  const { runWithCourse } = await import("../db/client");
  process.env.CORTEX_GEN_MODE = "light";
  try {
    await runWithCourse("cs-202", async () => {
      await complete({ prompt: "Classe ce document", model: "sonnet" });
      await complete({ prompt: "Classe ce document", model: "sonnet", effort: "medium" });
      await complete({ prompt: "Énoncé", model: "opus" });
    });
  } finally { delete process.env.CORTEX_GEN_MODE; }
  assert.deepEqual(bodies.map((b) => [b.model, b.output_config?.effort]), [["claude-sonnet-5-6", "low"], ["claude-sonnet-5-6", "medium"], ["claude-sonnet-5-6", "high"]], "Opus non autorisé → Sonnet 5.6, à l'effort de Sonnet 5.5 (high) et non au défaut de Sonnet 5.6 (medium)");
  bodies.length = 0;
  await runWithCourse("cs-202", () => complete({ prompt: "Classe ce document", model: "sonnet" }));
  assert.equal(bodies[0].output_config?.effort, "high", "sans l'interrupteur : l'effort qu'avait Sonnet 5.5 par défaut, épinglé (Sonnet 5.6 descend à medium)");
});

test("génération seule : l'architecte fait UN appel Opus, site writeFromDesign (effort et compteur par site)", async () => {
  reply = JSON.stringify({ category: "General", concept: "Arbres", statement_tex: String.raw`\subq{1.1}{Hauteur}{5} Hauteur de l'arbre ?`, solution_tex: String.raw`\subq{1.1}{Hauteur}{5} 3.`, points: 15 });
  const { runWithCourse } = await import("../db/client");
  const { authAll } = await import("../db/auth-store");
  const { architectQuestion } = await import("../lib/architect");
  const { getProfile } = await import("../lib/course-profile");
  Object.assign(process.env, { CORTEX_GEN_MODE: "light", LLM_ALLOW_OPUS: "1", LLM_EFFORT_BY_SITE: "writeFromDesign=medium,designTrap=low" });
  try {
    await runWithCourse("cs-202", () => architectQuestion(getProfile("cs-202").archetypes[0], "arbres binaires de recherche", 15, { maxRounds: 1 }));
  } finally {
    for (const k of ["CORTEX_GEN_MODE", "LLM_EFFORT_BY_SITE"]) delete process.env[k];
    process.env.LLM_ALLOW_OPUS = "assist";
  }
  assert.deepEqual(bodies.map((b) => [b.model, b.output_config?.effort]), [["claude-opus-5-6", "medium"]], "un appel, réglé par writeFromDesign, même si l'appelant demande une passe d'audit");
  const sites = await authAll<{ call_site: string | null }>(`SELECT call_site FROM llm_usage ORDER BY id DESC LIMIT 1`);
  assert.equal(sites[0]?.call_site, "writeFromDesign");
});

test("Sonnet 5.6 (défaut medium à l'API) reste à l'effort haut de Sonnet 5.5, instantané daté compris ; les autres ids gardent leur défaut", async () => {
  const { pinnedEffort, effortWhenUnset } = await import("../lib/llm/config");
  for (const id of ["claude-sonnet-5-6", "claude-sonnet-5-6-20261221"]) {
    assert.equal(pinnedEffort(id), "high", id);
    assert.equal(effortWhenUnset(id), "high", id);
  }
  for (const id of ["claude-sonnet-5-5", "claude-opus-5-6", "claude-sonnet-5-6-beta"]) assert.equal(pinnedEffort(id), undefined, id);
  assert.equal(effortWhenUnset("claude-opus-5-6"), "medium");
});
