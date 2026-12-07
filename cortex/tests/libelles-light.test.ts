/**
 * GÉNÉRATION SEULE : AUCUN LIBELLÉ DE VÉRIFICATION (décision de Ben du 06/12/2026). En mode light
 * (CORTEX_GEN_MODE=light), ni « vérifié », ni « relu », ni « non vérifié », ni « prouvé », nulle
 * part : résumé d'examen (app, connecteur), étapes de génération, page de révision, connecteur MCP
 * (get_job_status, get_results). Un examen généré en light (verify_method « light ») reste sans
 * libellé si l'interrupteur est retiré ensuite ; sans le mode, les libellés d'avant restent.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, afterEach, before, test } from "node:test";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-libelles-light-"));
process.env.CORTEX_DATA_DIR = tmp;
delete process.env.CORTEX_GEN_MODE;

/** Ce qu'aucun texte montré en mode light ne doit contenir. */
const LABEL = /vérifi|verified|\brelue?s?\b|relecture|aveugle|prouvé|proven|reviewed/i;

before(async () => {
  delete process.env.CORTEX_USER;
  const { ensureCoursesLoaded } = await import("../lib/courses");
  await ensureCoursesLoaded();
});

afterEach(() => { delete process.env.CORTEX_GEN_MODE; });

after(() => {
  delete process.env.CORTEX_DATA_DIR;
  fs.rmSync(tmp, { recursive: true, force: true });
});

const light = () => { process.env.CORTEX_GEN_MODE = "light"; };

test("verifyLabelsHidden : mode light, ou contenu généré en light ; sinon les libellés restent", async () => {
  const { verifyLabelsHidden } = await import("../lib/verif-switches");
  assert.equal(verifyLabelsHidden(), false);
  assert.equal(verifyLabelsHidden("deterministic"), false);
  assert.equal(verifyLabelsHidden("light"), true, "généré en light : sans libellé même interrupteur retiré");
  light();
  assert.equal(verifyLabelsHidden(), true);
  assert.equal(verifyLabelsHidden("deterministic"), true);
});

test("résumés : le compte reste, chaque mot de vérification part (QCM, questions composées, écrit, ancien format)", async () => {
  const { examSummaryLabel, qcmSummaryText, withoutVerification } = await import("../lib/exam-summary");
  const { blocksSummary } = await import("../lib/blocks");
  const cases: [string, string][] = [
    [qcmSummaryText({ count: 20, requested: 20, verified: 20, open: 3, openRequested: 3 }), "20 QCM · 3 questions ouvertes"],
    [qcmSummaryText({ count: 20, requested: 20, verified: 17, open: 0, openRequested: 0 }), "20 QCM"],
    [qcmSummaryText({ count: 20, requested: 20, verified: 0, open: 0, openRequested: 0 }), "20 QCM"],
    [qcmSummaryText({ count: 1, requested: 1, verified: 1, open: 0, openRequested: 0 }), "1 QCM"],
    [qcmSummaryText({ count: 18, requested: 20, verified: 15, open: 2, openRequested: 3 }), "QCM : 18 sur 20 demandés · 2 questions ouvertes sur 3"],
    [qcmSummaryText({ count: 18, requested: 20, verified: 0, open: 0, openRequested: 0 }), "QCM : 18 sur 20 demandés"],
    [blocksSummary(4, 4, 4), "4 questions composées"],
    [blocksSummary(4, 5, 3), "4 questions composées sur 5 demandées"],
    [blocksSummary(1, 2, 1), "1 question composée sur 2 demandées"],
  ];
  for (const [raw, want] of cases) {
    assert.equal(withoutVerification(raw), want, raw);
    assert.equal(examSummaryLabel(raw, "fr", undefined, true), want, raw);
    // Sans le mode : inchangé.
    assert.equal(examSummaryLabel(raw, "fr", undefined, false), raw);
  }
  assert.equal(examSummaryLabel(`${qcmSummaryText({ count: 20, requested: 20, verified: 20, open: 0, openRequested: 0 })}, questions ouvertes en cours`, "fr", undefined, true), "20 QCM, questions ouvertes en cours");
  // Ancien format abrégé, réécrit puis nettoyé.
  assert.equal(examSummaryLabel("QCM 16 (16 vér.) + 2 ouverte(s)", "fr", undefined, true), "16 QCM · 2 questions ouvertes");
  // Examen écrit : le compte des exercices, sans dire s'ils sont vérifiés.
  assert.equal(examSummaryLabel("ok=4 corrigés=0 durcis=0 retirés=0", "fr", { verified: 4, total: 4 }, true), "4 exercices");
  assert.equal(examSummaryLabel("ok=4 corrigés=0 durcis=0 retirés=0", "en", { verified: 1, total: 4 }, true), "4 exercises");
  assert.equal(examSummaryLabel("ok=4 corrigés=0 durcis=0 retirés=0 non-vérifiés=0", "fr", { verified: 4, total: 4 }, false), "4 exercices vérifiés");
  // Par défaut : suit l'interrupteur.
  light();
  assert.equal(examSummaryLabel("16/16 questions composées vérifiées à l'aveugle", "fr"), "16 questions composées");
});

test("QCM en mode light : le résumé rangé ne parle pas de vérification", async () => {
  const { qcmExamSummary } = await import("../lib/qcm");
  const r = { count: 20, requested: 20, verified: 20, open: 3, openRequested: 3 };
  assert.match(qcmExamSummary(r), /vérifiés/);
  light();
  assert.equal(qcmExamSummary(r), "20 QCM · 3 questions ouvertes");
});

test("étapes de génération en mode light : jamais « Vérification des questions » ni « Relecture finale »", async () => {
  const { stageTracker } = await import("../lib/job-stage");
  const steps = [
    "Génération de 4 QCM (architecte · moules + idées fausses)…",
    "QCM rejeté : options en double",
    "Dernière vérification de l'examen (doublons, clés, distracteurs) : au plus 6 min de plus",
    "Doublons : 1 QCM retiré",
  ];
  const full = stageTracker("qcm");
  assert.deepEqual(steps.map((s) => full(s)?.stage), ["write", "check", "review", "review"], "sans le mode : inchangé");
  const lite = stageTracker("qcm", true);
  assert.deepEqual(steps.map((s) => lite(s)?.stage), ["write", "write", "write", "write"]);
  // Phrases du mode light : le compteur reste lu.
  const t = stageTracker("qcm", true);
  assert.deepEqual(t("20 QCM construits pour 20 places → dernière étape…"), { key: "stage", stage: "write", done: 20, total: 20, unit: "qcm" });
  const w = stageTracker("exam", true);
  assert.deepEqual(w("6/8 exercices prêts ✓ (lot 3/4, 300s)"), { key: "stage", stage: "write", done: 6, total: 8, unit: "exercise" });
});

async function writtenExam(method: string | null, verified: number | null): Promise<number> {
  const { q } = await import("../db/q");
  await q.ensureTable("exams");
  await q.ensureTable("exam_questions");
  await q.ensureColumns("exams", ["verify_summary"]);
  await q.ensureColumns("exam_questions", ["verify_method"]);
  const id = await q.insert(`INSERT INTO exams (status, verify_summary) VALUES ('ready', ?)`, "ok=2 corrigés=0 durcis=0 retirés=0");
  for (const k of [1, 2]) {
    await q.run(`INSERT INTO exam_questions (exam_id, concept, statement_html, solution_html, verified, verify_method) VALUES (?,?,?,?,?,?)`, id, `Notion ${k}`, "Énoncé", "Corrigé", verified, method);
  }
  return id;
}

test("connecteur MCP et carte d'examen : un écrit généré en light n'a aucun libellé, même interrupteur retiré", async () => {
  const { runWithCourse } = await import("../db/client");
  const { examQuestions, listExams } = await import("../lib/exam");
  await runWithCourse("ml", async () => {
    const lightId = await writtenExam("light", 1);
    const provenId = await writtenExam("deterministic", 1);
    const lightRows = await examQuestions(lightId, 10);
    assert.equal(lightRows.length, 2);
    assert.ok(lightRows.every((r) => !("verification" in r)), JSON.stringify(lightRows));
    assert.deepEqual((await examQuestions(provenId, 10)).map((r) => r.verification), ["proven", "proven"], "hors light : inchangé");
    const cards = await listExams();
    assert.equal(cards.find((e) => e.id === lightId)?.verifySummary, "2 exercices");
    assert.equal(cards.find((e) => e.id === provenId)?.verifySummary, "2 exercices vérifiés");
    // Mode light actif : plus aucun libellé, même sur un examen vérifié avant.
    light();
    assert.ok((await examQuestions(provenId, 10)).every((r) => !("verification" in r)));
    assert.equal((await listExams()).find((e) => e.id === provenId)?.verifySummary, "2 exercices");
  });
});

test("get_job_status : le champ verification est facultatif dans le schéma publié", async () => {
  const tool = (await import("../lib/mcp/tools/get-job-status")).default as unknown as { output: { shape: Record<string, { unwrap?: () => unknown }> } };
  const examSchema = tool.output.shape.exam as unknown as { unwrap: () => { shape: { questions: { element: { shape: Record<string, { safeParse: (v: unknown) => { success: boolean } }> } } } } };
  const verification = examSchema.unwrap().shape.questions.element.shape.verification;
  assert.equal(verification.safeParse(undefined).success, true);
  assert.equal(verification.safeParse("reviewed_by_model").success, true);
});

test("page de révision : ni « vérifié » ni « prouvé » en mode light", async () => {
  const { withoutVerifyLabels } = await import("../lib/revision");
  const qs = [{ id: 1, verified: 1, verifyMethod: "qcm-blind-verify" }, { id: 2, verified: 1, verifyMethod: "deterministic" }];
  assert.deepEqual(withoutVerifyLabels(qs), qs);
  light();
  assert.deepEqual(withoutVerifyLabels(qs), [{ id: 1, verified: null, verifyMethod: null }, { id: 2, verified: null, verifyMethod: null }]);
});

test("rien de ce qui est affiché en mode light ne porte un mot de vérification (garde générale)", async () => {
  light();
  const { examSummaryLabel, qcmSummaryText } = await import("../lib/exam-summary");
  const { blocksSummary } = await import("../lib/blocks");
  const shown = [
    examSummaryLabel(qcmSummaryText({ count: 7, requested: 9, verified: 3, open: 1, openRequested: 2 })),
    examSummaryLabel(blocksSummary(3, 4, 2)),
    examSummaryLabel("ok=3 corrigés=1 durcis=0 retirés=0 non-vérifiés=2", "fr", { verified: 1, total: 3 }),
  ];
  for (const s of shown) assert.doesNotMatch(String(s), LABEL, String(s));
});
