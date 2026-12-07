/**
 * CLÉS CONFIRMÉES OU RETIRÉES (CORTEX_KEYS_CONFIRMED=1, chantier du 29/11/2026). Banc du 24/11
 * (CS-202, Opus 5.5) : les 4 clés fausses d'un passage étaient des réparations d'énoncé trop faibles
 * (« recv rend au moins un octet ») que la revérification avait acceptées ; « gardé (faible) » et
 * « non vérifié » partaient aussi à l'étudiant. Ici : une réparation n'est gardée que si une 2e
 * résolution à l'aveugle la confirme, sinon régénération puis retrait ; consigne d'énoncés
 * auto-suffisants ; faits du cours relus avant d'être des clés de QCM.
 * Faux /v1/messages Anthropic (aucune dépense) ; la régénération est injectée.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, test } from "node:test";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-verif-corriges-"));
process.env.CORTEX_DATA_DIR = tmp;
process.env.LLM_PROVIDER = "anthropic";
process.env.LLM_API_KEY = "sk-ant-test";
process.env.LLM_MAX_RETRIES = "0";

const STATEMENT = String.raw`\textbf{Contexte.} Un hôte envoie une trame à une machine du même sous-réseau.
\subq{1.1}{Trames émises}{3} Combien de trames l'hôte émet-il avant la première trame de données ?
\subq{1.2}{Délai}{3} Calculez le délai total si chaque trame prend 0,4 ms.`;

const SOLUTION = String.raw`\subq{1.1}{Trames émises}{3} Une requête ARP : 1 trame.
\subq{1.2}{Délai}{3} Requête, réponse et données : $3 \times 0{,}4 = 1{,}3$ ms.`;

const FIXED = String.raw`\subq{1.1}{Trames émises}{3} Une requête ARP : 1 trame.
\subq{1.2}{Délai}{3} Requête, réponse et données : $3 \times 0{,}4 = 1{,}2$ ms.`;

const STATEMENT_FIXED = STATEMENT.replace("même sous-réseau.", "même sous-réseau ; son cache ARP est vide.");

/** Réponse du faux modèle selon l'appel : re-résolution, comparaison ou régénération. */
type Reply = { solve?: string | null; compare?: (prompt: string, n: number) => object | null; regen?: string; facts?: (prompt: string) => object };
let reply: Reply = {};
let prompts: string[] = [];
let compares = 0;
let llm: http.Server;

function sse(res: http.ServerResponse, text: string) {
  res.writeHead(200, { "content-type": "text/event-stream" });
  const send = (event: string, data: object) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  send("message_start", { type: "message_start", message: { id: "msg_t", type: "message", role: "assistant", model: "claude-sonnet-5-5", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } } });
  send("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
  send("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } });
  send("content_block_stop", { type: "content_block_stop", index: 0 });
  send("message_delta", { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 10 } });
  send("message_stop", { type: "message_stop" });
  res.end();
}

before(async () => {
  delete process.env.CORTEX_USER;
  llm = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => { raw += c; });
    req.on("end", () => {
      const prompt = (JSON.parse(raw).messages ?? []).map((m: { content: unknown }) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content))).join("\n");
      prompts.push(prompt);
      if (/RÉSOLUTION INDÉPENDANTE d'un exercice/.test(prompt)) {
        const s = reply.solve === undefined ? "RÉPONSE 1.1 : 1 trame. RÉPONSE 1.2 : 1,2 ms.\nHYPOTHÈSES : aucune" : reply.solve;
        if (s === null) { res.writeHead(500); res.end("{}"); return; }
        sse(res, s);
        return;
      }
      if (/deviendra la bonne réponse d'une question à choix/.test(prompt)) {
        sse(res, JSON.stringify(reply.facts ? reply.facts(prompt) : { checks: [] }));
        return;
      }
      if (/CORRIGÉ PROPOSÉ/.test(prompt)) {
        const r = reply.compare ? reply.compare(prompt, compares++) : (compares++, { verdict: "ok", too_easy: false, violates_exclusion: false });
        sse(res, JSON.stringify(r ?? {}));
        return;
      }
      sse(res, "{}");
    });
  });
  await new Promise<void>((r) => llm.listen(0, "127.0.0.1", r));
  process.env.LLM_BASE_URL = `http://127.0.0.1:${(llm.address() as AddressInfo).port}`;
  const { ensureCoursesLoaded } = await import("../lib/courses");
  await ensureCoursesLoaded();
});

beforeEach(() => { reply = {}; prompts = []; compares = 0; process.env.CORTEX_KEYS_CONFIRMED = "1"; delete process.env.CORTEX_VERIFY_V2; delete process.env.CORTEX_SELF_CONTAINED; });

after(async () => {
  await new Promise((r) => llm.close(r));
  for (const k of ["CORTEX_DATA_DIR", "LLM_PROVIDER", "LLM_API_KEY", "LLM_MAX_RETRIES", "LLM_BASE_URL", "CORTEX_VERIFY_V2", "CORTEX_KEYS_CONFIRMED", "CORTEX_SELF_CONTAINED"]) delete process.env[k];
  fs.rmSync(tmp, { recursive: true, force: true });
});

const exercise = () => ({ category: "Réseaux", concept: "ARP", statement_tex: STATEMENT, solution_tex: SOLUTION, points: 6 });
const REGEN_STATEMENT = STATEMENT.replace("Un hôte envoie", "Un hôte, dont le cache ARP contient déjà la passerelle, envoie");
let regenerations = 0;
const regenerate = async () => { regenerations++; return { ...exercise(), statement_tex: REGEN_STATEMENT, solution_tex: FIXED }; };
beforeEach(() => { regenerations = 0; });

async function harden(maxAttempts = 2, opts?: { dropUnfixed?: boolean }) {
  const { runWithCourse } = await import("../db/client");
  const { verifyAndHarden } = await import("../lib/verify");
  return runWithCourse("ml", () => verifyAndHarden({ title: "", questions: [exercise()] }, regenerate, maxAttempts, undefined, opts));
}

const isConfirm = (p: string) => /CONFIRMATION D'UNE RÉPARATION/.test(p);
const solves = () => prompts.filter((p) => /RÉSOLUTION INDÉPENDANTE d'un exercice/.test(p));
/** Énoncé ambigu : réparation complète (hypothèse écrite + corrigé), proposée au premier contrôle. */
const AMBIGUOUS = { verdict: "ambiguous", issue: "1.1 : état du cache ARP non dit", corrected_statement_tex: STATEMENT_FIXED, corrected_solution_tex: FIXED };

test("réparation confirmée par une 2e résolution à l'aveugle : gardée, sans régénération", async () => {
  reply.compare = (p) => (isConfirm(p) ? { verdict: "ok" } : AMBIGUOUS);
  const { spec, report } = await harden(2, { dropUnfixed: true });
  assert.equal(spec.questions.length, 1);
  assert.equal(spec.questions[0].statement_tex, STATEMENT_FIXED, "l'énoncé réparé part");
  assert.equal(report.results[0].verified, 1);
  assert.equal(report.fixed, 1);
  assert.equal(regenerations, 0);
  // La 2e résolution voit l'énoncé RÉPARÉ, jamais la réparation du corrigé.
  const second = solves()[1] ?? "";
  assert.match(second, /cache ARP est vide/);
  assert.doesNotMatch(second, /1\{,\}2\$ ms/, "la 2e résolution ne voit pas le corrigé réparé");
});

test("réparation NON confirmée : jamais livrée, l'exercice est régénéré puis revérifié", async () => {
  reply.compare = (p) => {
    if (/dont le cache ARP contient déjà/.test(p.split("CORRIGÉ PROPOSÉ")[0])) return { verdict: "ok" }; // l'exercice régénéré
    return isConfirm(p) ? { verdict: "ambiguous", issue: "1.2 : deux délais défendables" } : AMBIGUOUS;
  };
  const { spec, report } = await harden(2, { dropUnfixed: true });
  assert.equal(regenerations, 1);
  assert.equal(spec.questions.length, 1);
  assert.equal(spec.questions[0].statement_tex, REGEN_STATEMENT, "l'exercice régénéré part, pas la réparation");
  assert.notEqual(spec.questions[0].statement_tex, STATEMENT_FIXED);
  assert.equal(report.results[0].verified, 1);
  assert.equal(report.fixed, 0);
});

test("rien de confirmé au bout des tours : retiré dans un examen en lots (jamais « gardé (faible) »)", async () => {
  reply.compare = (p) => (isConfirm(p) ? { verdict: "wrong", issue: "1.2 encore faux" } : AMBIGUOUS);
  const msgs: string[] = [];
  const { runWithCourse } = await import("../db/client");
  const { verifyAndHarden } = await import("../lib/verify");
  const { spec, report } = await runWithCourse("ml", () => verifyAndHarden({ title: "", questions: [exercise()] }, regenerate, 2, (m) => msgs.push(m), { dropUnfixed: true }));
  assert.equal(spec.questions.length, 0);
  assert.equal(report.removed, 1);
  assert.match(msgs.join("\n"), /retiré \(réparation non confirmée\)/);
  // Une suite par tour (réparation contrôlée, puis régénération), plus la réparation du dernier contrôle.
  assert.equal(regenerations, 1);
  assert.equal(prompts.filter(isConfirm).length, 2);
});

test("la réparation proposée au dernier tour est contrôlée, jamais acceptée telle quelle", async () => {
  let n = 0;
  reply.compare = (p) => {
    if (isConfirm(p)) return n++ === 0 ? { verdict: "wrong", issue: "non confirmée" } : { verdict: "ok" };
    return { verdict: "wrong", issue: "1.2 : 3 × 0,4 = 1,2", corrected_solution_tex: FIXED };
  };
  // Tour 1 : réparation non confirmée ; tour 2 : régénération ; puis réparation du dernier contrôle.
  const { spec, report } = await harden(2, { dropUnfixed: true });
  assert.equal(regenerations, 1);
  assert.equal(spec.questions.length, 1);
  assert.equal(spec.questions[0].solution_tex, FIXED);
  assert.equal(report.results[0].verified, 1);
  assert.equal(prompts.filter(isConfirm).length, 2, "la réparation finale est passée par une 2e résolution");
});

test("une seule suite par tour : sans tour restant, une réparation non confirmée n'est pas suivie d'une régénération", async () => {
  reply.compare = (p) => (isConfirm(p) ? { verdict: "wrong", issue: "non confirmée" } : AMBIGUOUS);
  const { spec, report } = await harden(1, { dropUnfixed: true });
  assert.equal(regenerations, 0);
  assert.equal(spec.questions.length, 0);
  assert.equal(report.removed, 1);
});

test("contrôle sans réponse (deux fois) : retiré dans un examen en lots, jamais « ok » par défaut", async () => {
  reply.solve = null;
  const batch = await harden(2, { dropUnfixed: true });
  assert.equal(batch.spec.questions.length, 0);
  assert.equal(batch.report.removed, 1);
  const single = await harden(2);
  assert.equal(single.spec.questions.length, 1);
  assert.equal(single.report.results[0].verified, null);
});

test("juste mais trop facile : la clé est confirmée, l'exercice reste (non compté validé)", async () => {
  reply.compare = () => ({ verdict: "ok", too_easy: true, issue: "nombres ronds" });
  const { spec, report } = await harden(1, { dropUnfixed: true });
  assert.equal(spec.questions.length, 1);
  assert.equal(report.removed, 0);
  assert.equal(report.results[0].verified, 0);
});

test("une clé confirmée ne se perd pas si la régénération qui suit échoue à la vérification", async () => {
  reply.compare = (p) => (/dont le cache ARP contient déjà/.test(p.split("CORRIGÉ PROPOSÉ")[0]) ? { verdict: "wrong", issue: "faux" } : { verdict: "ok", too_easy: true });
  const { spec, report } = await harden(1, { dropUnfixed: true });
  assert.equal(regenerations, 1);
  assert.equal(spec.questions.length, 1);
  assert.equal(spec.questions[0].statement_tex, STATEMENT, "l'exercice juste d'avant la régénération");
  assert.equal(report.removed, 0);
});

test("interrupteur : CORTEX_KEYS_CONFIRMED ne s'active qu'avec « 1 » ; sinon la chaîne de main (un seul appel, gardé faible)", async () => {
  for (const v of [undefined, "0", "true", ""]) {
    if (v === undefined) delete process.env.CORTEX_KEYS_CONFIRMED; else process.env.CORTEX_KEYS_CONFIRMED = v;
    prompts = [];
    reply.compare = () => ({ verdict: "wrong", issue: "faux" });
    const { spec } = await harden(1, { dropUnfixed: true });
    assert.ok(!prompts.some((p) => /RÉSOLUTION INDÉPENDANTE d'un exercice/.test(p)), `CORTEX_KEYS_CONFIRMED=${JSON.stringify(v)}`);
    assert.equal(spec.questions.length, 1, "chaîne historique : gardé (faible)");
  }
});

test("consigne d'énoncés auto-suffisants : présente avec l'interrupteur, prompts identiques à l'octet sans lui", async () => {
  const { selfContainedLines, SELF_CONTAINED_EXERCISE_RULE, SELF_CONTAINED_QCM_RULE } = await import("../lib/self-contained");
  const { buildBatchPrompt } = await import("../lib/exam");
  const { runWithCourse } = await import("../db/client");
  const ctx = { style: [], exercises: [], reviews: [], cheats: [], course: [], weaknesses: [], due: [] } as unknown as Parameters<typeof buildBatchPrompt>[0];
  const slots = [{ category: "Réseaux", points: 6, brief: "ARP" }];
  const on = await runWithCourse("ml", () => buildBatchPrompt(ctx, slots));
  assert.ok(on.includes(SELF_CONTAINED_EXERCISE_RULE));
  assert.deepEqual(selfContainedLines("qcm"), [SELF_CONTAINED_QCM_RULE]);
  process.env.CORTEX_SELF_CONTAINED = "0"; // mesure à part au banc
  const off = await runWithCourse("ml", () => buildBatchPrompt(ctx, slots));
  assert.equal(off, on.replace(`${SELF_CONTAINED_EXERCISE_RULE}\n`, ""));
  delete process.env.CORTEX_SELF_CONTAINED;
  delete process.env.CORTEX_KEYS_CONFIRMED;
  assert.equal(await runWithCourse("ml", () => buildBatchPrompt(ctx, slots)), off);
  assert.deepEqual(selfContainedLines("exercise"), []);
  process.env.CORTEX_SELF_CONTAINED = "1";
  assert.deepEqual(selfContainedLines("exercise"), [SELF_CONTAINED_EXERCISE_RULE]);
});

test("faits du cours relus avant d'être des clés : réécrit exact, écarté, ou chiffre absent du passage écarté sans modèle", async () => {
  const { checkFacts } = await import("../lib/fact-check");
  const fact = (statement: string, passage: string) => ({ id: statement.slice(0, 8), notion: "SVM", statement, passage });
  const svm = fact("Le terme ‖w‖²/(2C) est l'inverse de la marge du SVM.", "The term corresponds to the inverse of the margin. Margin 2/‖w‖.");
  const hinge = fact("La perte charnière est nulle pour un point bien classé hors de la marge.", "The hinge loss is zero for samples correctly classified outside the margin.");
  const kernel = fact("Tout noyau donne une frontière de décision linéaire dans l'espace d'origine.", "The kernel trick maps data to a feature space.");
  const lda = fact("La LDA atteint 87 % de précision sur le jeu de test.", "LDA reaches 78% accuracy on the test set.");
  reply.facts = (p) => {
    assert.doesNotMatch(p, /87 %/, "le chiffre absent du passage est écarté avant l'appel");
    return { checks: [
      { index: 1, verdict: "fix", statement: "Minimiser ‖w‖² maximise la marge 2/‖w‖ : le terme varie comme l'inverse du carré de la marge.", why: "carré perdu" },
      { index: 2, verdict: "keep", statement: "", why: "" },
      { index: 3, verdict: "drop", statement: "", why: "faux pour un noyau non linéaire" },
    ] };
  };
  const { runWithCourse } = await import("../db/client");
  const out = await runWithCourse("ml", () => checkFacts([svm, hinge, kernel, lda], new Map([["SVM", ""]]), "français"));
  assert.equal(out.length, 4, "une réponse par fait, dans l'ordre");
  assert.match(out[0]?.statement ?? "", /inverse du carré de la marge/);
  assert.deepEqual(out[1], { statement: hinge.statement });
  assert.equal(out[2], null, "écarté par le contrôle");
  assert.equal(out[3], null, "chiffre absent du passage : écarté sans modèle");
  assert.equal(prompts.filter((p) => /deviendra la bonne réponse/.test(p)).length, 1, "un seul appel pour le groupe");
});
