/**
 * PROGRAMME COUVERT SUR LE CHEMIN INDEX (23/12/2026, suite de tests/program-couvert.test.ts).
 *
 * La préparation d'un cours (jobs « prepare » et « blueprint » de scripts/run-job.ts) passe par
 * `rebuildBlueprintFromIndex` : dès que des annales ont des pages lisibles, la carte d'examen vient de
 * leur index exercice par exercice (`aggregateTopicsFromIndex` → `clusterIndexLabels`), et l'analyse
 * résumée n'est pas appelée. Avant ce correctif, ce chemin ne montrait au modèle ni les séries ni le
 * plan : une série jamais tombée en annale (série 14, équations aux dérivées partielles) ne devenait
 * pas une notion et, son chapitre (« Quelques applications de l'analyse de Fourier ») ayant déjà une
 * notion (équations différentielles périodiques), rien ne la signalait.
 *
 * Voulu, sans appel de plus au modèle : l'appel de regroupement existant reçoit les séries et le plan
 * (avec leurs repères, sections comprises) ; il rend la notion manquante (jamais tombée, poids faible
 * non nul) et, pour chaque notion, les repères où elle est travaillée. Une série ou une section
 * qu'aucune notion ne cite ressort dans les thèmes non couverts (préparation et get_study_plan). Une
 * notion en anglais dans un cours en français couvre sa série par sa citation, jamais par ressemblance
 * de libellé. CLI « claude » factice, cours fictif, aucun appel réel. Postgres réel :
 * tests/program-index-couvert-pg.test.ts.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { FAKE_CLAUDE_ENV, assertForgottenReported, assertIndexPath, assertIndexRenameFollowed, assertNoFalsePositive, assertProgrammeNotion, createIndexedCourse, startFakeClaude } from "./helpers/programme-index";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-programme-index-"));
process.env.CORTEX_DATA_DIR = tmp;
process.env.MAX_COURSES_CREATED_PER_HOUR = "unlimited";

let fake: { close: () => void };
before(async () => {
  fake = await startFakeClaude(tmp);
  delete process.env.CORTEX_USER;
  const { ensureCoursesLoaded } = await import("../lib/courses");
  await ensureCoursesLoaded();
});

after(() => {
  fake.close();
  for (const k of ["CORTEX_DATA_DIR", "MAX_COURSES_CREATED_PER_HOUR", ...FAKE_CLAUDE_ENV]) delete process.env[k];
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("cours aux annales indexables : la préparation passe par l'index, pas par l'analyse résumée", async () => {
  await assertIndexPath(await createIndexedCourse());
});

test("chemin index : le modèle oublie le thème de la dernière série → la série et la section ressortent (préparation et get_study_plan), sans appel de plus", async () => {
  await assertForgottenReported(await createIndexedCourse());
});

test("chemin index : le thème de la dernière série devient une notion jamais tombée, poids faible mais non nul, rien n'est signalé", async () => {
  await assertProgrammeNotion(await createIndexedCourse());
});

test("chemin index, thèmes dédoublés : toutes les notions renommées d'une préparation à l'autre → aucune gardée en double, historique repris, poids à 100", async () => {
  await assertIndexRenameFollowed(await createIndexedCourse());
});

test("chemin index, cours en français et notions en anglais : une série couverte par une notion au libellé différent n'est pas signalée", async () => {
  await assertNoFalsePositive(await createIndexedCourse());
});

test("sections d'un chapitre : l'en-tête du corps, pas la table des matières ; un numéro d'un autre chapitre n'en est pas une ; section non citée signalée seulement si le modèle a cité au niveau des sections", async () => {
  const { chapterSections, readSupports, uncoveredSupports } = await import("../lib/program-supports");
  const text = [
    "Chapitre 6 : Quelques applications de l'analyse de Fourier",
    "6.1 Équations différentielles périodiques ........ 3",
    "6.2 Équation de la chaleur ........ 9",
    "6.1 Équations différentielles périodiques",
    "On rappelle le théorème 2.1 Lemme de Riemann vu plus haut.",
    "Contenu sur les EDO périodiques.",
    "6.2 Équation de la chaleur",
    "Contenu sur la chaleur.",
  ].join("\n");
  assert.deepEqual(chapterSections(text), ["6.1 Équations différentielles périodiques", "6.2 Équation de la chaleur"]);
  const { text: shownText, shown } = readSupports([{ sid: 1, title: "Chapitre 6", text, solution: false }], "chapter", 4000);
  assert.ok(/\[P1\.1\] 6\.1 Équations différentielles périodiques\nOn rappelle/.test(shownText), "la coupe tombe sur l'en-tête du corps");
  assert.ok(/\[P1\.2\] 6\.2 Équation de la chaleur\nContenu sur la chaleur/.test(shownText));
  assert.deepEqual(shown.map((s) => s.kind), ["chapter", "section", "section"]);
  const [ch, s1] = shown;
  assert.deepEqual(uncoveredSupports(shown, [ch.key]), [], "chapitre cité en bloc : couvert, ses sections ne sont pas signalées");
  assert.deepEqual(uncoveredSupports(shown, [s1.key]).map((u) => u.kind), ["section"], "une section citée, sa sœur ne l'est pas : signalée");
});
