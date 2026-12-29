/**
 * PROGRAMME COUVERT (23/12/2026) : en préparant un cours d'analyse de 57 documents (10 annales + leurs
 * corrigés, 14 séries + leurs corrigés, un plan de cours), les équations aux dérivées partielles —
 * présentes seulement dans la DERNIÈRE série et le DERNIER chapitre — ne figuraient dans aucune notion.
 * L'analyse résumée (`analyzeBlueprint`) lisait les séries dans l'ordre, à part minimale de 300
 * caractères, puis s'arrêtait au budget (6 000) : au-delà d'une vingtaine de documents, les derniers
 * n'étaient jamais lus, et les corrigés, sources à part entière, doublaient la consommation.
 *
 * Voulu : chaque série et chaque chapitre est lu (énoncés avant corrigés, aucune source abandonnée),
 * et un thème que la carte d'examen ne couvre pas ressort, sans appel au modèle, dans le résultat de
 * la préparation et dans get_study_plan. Faux fournisseur local, cours fictif, aucun appel réel.
 * Même scénario sur Postgres réel : tests/program-couvert-pg.test.ts.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { CHAPTERS, FAKE_MODEL_ENV, assertAllRead, assertUncoveredReported, createCourse, filler, startFakeModel } from "./helpers/programme-couvert";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-programme-couvert-"));
process.env.CORTEX_DATA_DIR = tmp;
process.env.MAX_COURSES_CREATED_PER_HOUR = "unlimited";

let model: Awaited<ReturnType<typeof startFakeModel>>;
let course = "";

before(async () => {
  model = await startFakeModel();
  course = await createCourse();
});

after(() => {
  model.close();
  for (const k of ["CORTEX_DATA_DIR", "MAX_COURSES_CREATED_PER_HOUR", ...FAKE_MODEL_ENV]) delete process.env[k];
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("57 documents : chaque série et chaque chapitre sont lus par le modèle, énoncés avant corrigés, dans un budget borné", async () => {
  await assertAllRead(course, model);
});

test("thème lu mais oublié par le modèle : il ressort dans les thèmes non couverts (préparation et get_study_plan), sans appel de plus", async () => {
  await assertUncoveredReported(course, model);
});

test("notion jamais tombée en annale : poids faible mais jamais nul, même si le modèle dit 0", async () => {
  const { balanceWeights, UNSEEN_TOTAL_MAX, UNSEEN_WEIGHT_MIN } = await import("../lib/annale-exercises");
  const w = balanceWeights([{ fallen: 60 }, { fallen: 40 }, { unseen: 0 }, { unseen: 2 }]);
  assert.ok(UNSEEN_WEIGHT_MIN > 0);
  assert.equal(w[2], UNSEEN_WEIGHT_MIN, `notion « au programme » à 0 dans la réponse du modèle : ${w[2]} %`);
  assert.equal(w[3], 2);
  assert.ok(Math.abs(w.reduce((s, x) => s + x, 0) - 100) < 0.5);
  // Le plancher ne casse pas le plafond d'ensemble : cent notions jamais tombées restent sous UNSEEN_TOTAL_MAX.
  const many = balanceWeights([{ fallen: 1 }, ...Array.from({ length: 100 }, () => ({ unseen: 0 }))]);
  assert.ok(many.slice(1).every((x) => x > 0), "aucune notion à 0");
  assert.ok(many.slice(1).reduce((s, x) => s + x, 0) <= UNSEEN_TOTAL_MAX + 0.5);
  // Sans aucune notion tombée : les poids donnés, ramenés à 100, sans notion à 0.
  const none = balanceWeights([{ unseen: 10 }, { unseen: 0 }]);
  assert.ok(none[1] > 0 && none[0] > none[1], `sans annale : ${none}`);
});

test("un seul polycopié : découpé à ses en-têtes de chapitre, le dernier chapitre a son repère ; corrigés sur le reste, jamais un support abandonné", async () => {
  const { readSupports, splitChapters, citedKeys, uncoveredSupports } = await import("../lib/program-supports");
  const poly = [
    "Analyse — polycopié",
    "Table des matières",
    ...CHAPTERS.map(([title], k) => `Chapitre ${k + 1} — ${title}\n1.${k + 1} Définitions\n${filler(4000, `Chapitre ${k + 1}`)}`),
    "Voir le chapitre 2 pour les rappels.",
  ].join("\n");
  const chapters = splitChapters(poly);
  assert.equal(chapters.length, 7, "sept chapitres, une mention « chapitre 2 » plus loin ne coupe rien");
  assert.match(chapters[0].text, /^Chapitre 1 — /, "la page de titre n'est dans aucun chapitre : le chapitre 1 commence à son en-tête");
  assert.deepEqual(splitChapters("Chapitre 2 — seul\nChapitre 3"), [], "une numérotation qui ne part pas de 1 n'est pas un plan");

  const { text, shown } = readSupports([{ sid: 1, title: "Polycopié", text: poly, solution: false }], "chapter", 4000);
  assert.equal(shown.length, 7);
  assert.equal(shown[6].mark, "P7");
  assert.match(shown[6].title, /Polycopié — Chapitre 7 — Équations aux dérivées partielles/);
  assert.match(text, /\[P7\] Polycopié — Chapitre 7/);
  assert.ok(text.length <= 4600, `budget tenu (${text.length})`);

  // 60 séries de 2 000 caractères + 60 corrigés : toutes lues, budget au plus doublé, corrigés absents faute de reste.
  const many = Array.from({ length: 60 }, (_, k) => [
    { sid: 100 + 2 * k, title: `Série ${k + 1}`, text: `Exercice 1\nThème ${k + 1}.\n${filler(1000, "a")}\nExercice 2\nSuite.\n${filler(1000, "b")}`, solution: false },
    { sid: 101 + 2 * k, title: `Série ${k + 1} — corrigé`, text: filler(3000, "c"), solution: true },
  ]).flat();
  const s = readSupports(many, "series", 6000);
  // Chaque série, et chacun de ses deux exercices, citable à part (« [S7.2] ») ; un corrigé n'est ni l'un ni l'autre.
  const parents = s.shown.filter((x) => x.kind === "series");
  assert.equal(parents.length, 60, "un corrigé n'est pas un support");
  assert.equal(s.shown.filter((x) => x.kind === "section").length, 120, "deux exercices citables par série");
  assert.ok(s.text.includes("[S60.2] Exercice 2"), "le repère de l'exercice précède son énoncé");
  for (let k = 1; k <= 60; k++) assert.ok(s.text.includes(`[S${k}] Série ${k} —`) && s.text.includes(`Thème ${k}.`), `série ${k} lue`);
  assert.ok(s.text.length <= 12_500, `au plus le double du budget (${s.text.length})`);
  assert.doesNotMatch(s.text, /corrigé/);
  // Peu de séries : les corrigés ont le reste, après tous les énoncés.
  const few = readSupports(many.slice(0, 4), "series", 6000);
  assert.ok(few.text.indexOf("corrigé") > few.text.indexOf("[S2]"), "corrigés après les énoncés");

  assert.deepEqual(citedKeys(["[S2]", "S1 et P9", 3, null], s.shown), [parents[1].key, parents[0].key], "repères recopiés, inconnus ignorés");
  assert.deepEqual(uncoveredSupports(parents.slice(0, 3), []), [], "aucune citation : on ne sait pas, rien n'est signalé");
  assert.deepEqual(uncoveredSupports(parents.slice(0, 3), [parents[0].key]).map((u) => u.title), ["Série 2", "Série 3"]);
});

test("carte bâtie sans citations (index des annales) : les chapitres du plan du prof sans notion rattachée sont signalés, sinon rien", async () => {
  const { runWithCourse } = await import("../db/client");
  const { q } = await import("../db/q");
  const { programOverview } = await import("../lib/program");
  const { ensurePlanSchema } = await import("../lib/course-plan");
  const ov = await runWithCourse(course, async () => {
    await ensurePlanSchema();
    await q.exec(`DELETE FROM program_supports`);
    await q.exec(`DELETE FROM plan_chapters`);
    const ids: number[] = [];
    for (const [k, t] of ["Courbes", "Surfaces", "Équations aux dérivées partielles"].entries())
      ids.push(await q.insert(`INSERT INTO plan_chapters (seq, lecture_no, title) VALUES (?,?,?)`, k, k + 1, t));
    const before = (await programOverview()).uncovered;
    assert.deepEqual(before, [], "aucune notion rattachée : le rattachement n'a pas eu lieu, rien n'est signalé");
    await q.run(`UPDATE topics SET plan_chapter_id = ?`, ids[0]);
    await q.run(`UPDATE topics SET plan_chapter_id = ? WHERE id = (SELECT min(id) FROM topics)`, ids[1]);
    return programOverview();
  });
  assert.deepEqual(ov.uncovered, [{ kind: "chapter", title: "Équations aux dérivées partielles" }]);
});
