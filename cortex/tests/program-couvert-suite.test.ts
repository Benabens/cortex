/**
 * SUITE DU PROGRAMME COUVERT (27/12/2026, MATH-203). Après #107/#110, une préparation en prod a perdu en
 * silence la notion des équations aux dérivées partielles : elle était là à la préparation 5, absente à la 6,
 * et rien dans les thèmes non couverts. Les supports qui la portaient étaient cités par une AUTRE notion
 * (équations différentielles résolues par Fourier) : la couverture se jugeait par support entier. Dans le même
 * cours, deux notes de l'étudiant (« A revoir avant examen », « Ce qui tombe ») sortaient comme chapitres non
 * couverts, et une annale aux questions numérotées « 16. [5 points] » se lisait d'un bloc : sa question sur
 * les distributions ne comptait pour aucune notion, sans que l'étape du job le dise.
 *
 * Voulu, sans aucun appel de plus au modèle :
 *  1. un exercice d'une série (son thème net : titre et énoncé) ou une section du plan qu'aucune notion ne
 *     cite est signalé, même quand son support est cité pour autre chose ; une notion au programme présente à
 *     la préparation précédente et absente de la suivante, ses supports toujours là, est gardée et l'étape le dit ;
 *  2. une épreuve lue d'un bloc et un exercice d'annale qu'aucune notion ne cite sont dits dans l'étape finale
 *     du job, dans la langue du lecteur ; les questions « n. [p points] » sont des exercices ;
 *  3. une note de l'étudiant n'est jamais un thème du programme non couvert.
 * Cours en français, notions en anglais, faux fournisseur local. Postgres réel : tests/program-couvert-suite-pg.test.ts.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { FAKE_MODEL_ENV, createCourse, prepare, startFakeModel } from "./helpers/programme-suite";
import { assertForgottenSeriesThemeReported, assertNotesNeverThemes, assertRepreparationKeepsNotion, assertRepreparationSignalsTheme, assertUnsplitAndUncitedSaid } from "./helpers/programme-suite-asserts";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-programme-suite-"));
process.env.CORTEX_DATA_DIR = tmp;
process.env.MAX_COURSES_CREATED_PER_HOUR = "unlimited";

let model: Awaited<ReturnType<typeof startFakeModel>>;
before(async () => { model = await startFakeModel(); });
after(() => {
  model.close();
  for (const k of ["CORTEX_DATA_DIR", "MAX_COURSES_CREATED_PER_HOUR", ...FAKE_MODEL_ENV]) delete process.env[k];
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("point 1 : un exercice de série et une section sans notion sont signalés, même si leur série et leur chapitre sont cités pour autre chose (notions en anglais)", async () => {
  await assertForgottenSeriesThemeReported(await createCourse(), model);
});

test("point 1 : deux préparations de suite, le modèle oublie le thème la seconde fois et range ses repères sous une autre notion → la notion est gardée et l'étape le dit", async () => {
  await assertRepreparationKeepsNotion(await createCourse(), model);
});

test("point 1 : deux préparations de suite, le thème oublié ressort dans les thèmes non couverts → signalé, la notion n'est pas gardée", async () => {
  await assertRepreparationSignalsTheme(await createCourse(), model);
});

test("point 3 : les notes de l'étudiant ne sortent jamais dans les thèmes non couverts", async () => {
  await assertNotesNeverThemes(await createCourse(), model);
});

test("point 2 : questions « n. [p points] » découpées ; épreuve lue d'un bloc et exercice sans notion dits dans l'étape finale, en français et en anglais", async () => {
  await assertUnsplitAndUncitedSaid(await createCourse(), model);
});

test("notion disparue : gardée si ses supports sont toujours montrés, aucun signalé, et qu'aucune nouvelle notion ne la reprend (même libellé ou presque)", async () => {
  const { vanishedNotions } = await import("../lib/program-supports");
  const shown = new Set(["series:2#3", "chapter:7#2", "series:1"]);
  const previous = [
    { label: "PDE: heat equation", supports: ["series:2#3", "chapter:7#2", "series:9"] },
    { label: "Old notion without supports", supports: [] },
    { label: "Notion whose supports are gone", supports: ["series:9"] },
    { label: "Fourier coefficients of a square wave", supports: ["series:1"] },
  ];
  const kept = vanishedNotions(previous, ["ODE solved by Fourier series", "Fourier coefficients"], shown);
  assert.deepEqual(kept, [{ label: "PDE: heat equation", supports: ["series:2#3", "chapter:7#2"] }],
    "supports disparus retirés de la notion gardée ; une notion sans supports connus ou renommée (Fourier coefficients…) n'est pas gardée");
  assert.deepEqual(vanishedNotions(previous, [], shown, new Set(["series:2#3"])).map((k) => k.label), ["Fourier coefficients of a square wave"], "un support signalé dit déjà le thème : la notion part");
  // Un mot sur deux en commun (« equation », « Fourier ») ne fait pas une notion renommée.
  const twins = [{ label: "Heat equation", supports: ["series:1"] }, { label: "Séries de Fourier", supports: ["series:1"] }];
  assert.deepEqual(vanishedNotions(twins, ["Wave equation", "Transformée de Fourier"], shown).map((k) => k.label), ["Heat equation", "Séries de Fourier"]);
  assert.deepEqual(vanishedNotions([{ label: "Heat and wave equations", supports: ["series:1"] }], ["Heat equations"], shown), [], "mots-outils ignorés, la notion est reprise");
  assert.deepEqual(vanishedNotions(previous, [], shown, new Set(["chapter:7"])).map((k) => k.label), ["Fourier coefficients of a square wave"], "son chapitre entier signalé : la notion part");
});

test("questions numérotées : « 2. [5 points] » est un exercice, une énumération « 1. Montrer… 2. En déduire… » ne l'est pas", async () => {
  const { splitExercises } = await import("../lib/annale-exercises");
  const exam = ["Analysis III Final Exam", "1. [2 points] Let F be a vector field.", "Which is true?", "2. [3 points] Find the laplacian.", "16. [5 points] distributional derivative", "3. [4 points] Let f be"].join("\n");
  assert.deepEqual(splitExercises(exam).map((e) => [e.n, e.points]), [[1, 2], [2, 3], [3, 4]], "numérotés à la suite (un « 16. » hors suite ne coupe rien), barème lu");
  const nested = splitExercises("Exercice 1\n1. [2 points] Montrer que f est continue.\n2. [3 points] En déduire la limite.\nExercice 2\nCalculer.");
  assert.deepEqual(nested.map((e) => e.n), [1, 2], "la famille « Exercice » l'emporte sur ses questions numérotées");
  assert.match(nested[0].text, /En déduire la limite/);
  assert.deepEqual(splitExercises("1. Montrer que f est continue.\n2. En déduire la limite."), [], "sans barème entre crochets, une énumération n'est pas une suite d'exercices");
});

test("une préparation n'ajoute aucun appel au modèle", async () => {
  const course = await createCourse();
  const first = await prepare(course, "complete", model);
  const second = await prepare(course, "forget", model);
  assert.equal(first.blueprintCalls, 1);
  assert.equal(second.blueprintCalls, 1);
});

test("notion renommée d'une préparation à l'autre (pluriel, détail entre parenthèses, accents) : une seule, jamais l'ancienne gardée en double", async () => {
  const { vanishedNotions } = await import("../lib/program-supports");
  const shown = new Set(["series:1"]);
  const kept = (before: string, now: string[]) => vanishedNotions([{ label: before, supports: ["series:1"] }], now, shown).length;
  // MATH-203, préparations 6 puis 7 (28/12/2026) : quatre notions en double.
  const now = ["Potential fields", "Surfaces, normals and surface integrals", "Green's theorem and planar divergence theorem", "Differential operators and vector identities", "Stokes' theorem", "Curves and line integrals"];
  for (const before of [
    "Conservative fields and potentials", "Surface integrals, parametrization and normal orientation",
    "Green and divergence theorems (flux, circulation)", "Differential operators (grad, div, curl, Laplacian)",
  ]) assert.equal(kept(before, now), 0, before);
  assert.equal(kept("Intégrales curvilignes (travail, circulation)", ["Intégrale curviligne d'un champ"]), 0);
  // Une notion vraiment oubliée reste gardée : aucun rapprochement trop large.
  for (const [before, after] of [
    ["PDE: heat equation and Fourier", now], ["Heat equations", ["Wave equation"]], ["Séries de Fourier", ["Transformée de Fourier"]],
    ["Line integrals", ["Surface integrals"]], ["Intégrales curvilignes", ["Intégrales doubles"]], ["Fourier (séries)", ["Fourier (transformée)"]],
    ["Conceptual proofs and true/false", now],
  ] as [string, string[]][]) assert.equal(kept(before, after), 1, before);
});
