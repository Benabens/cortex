/**
 * Les scénarios des tests « suite du programme couvert », partagés entre SQLite et Postgres réel
 * (tests/program-couvert-suite*.test.ts). Corpus et faux modèle : tests/helpers/programme-suite.ts.
 */
import assert from "node:assert/strict";
import { THEMES, prepare, type Mode } from "./programme-suite";

type Model = { prompts: string[]; setMode: (m: Mode) => void };

const titles = (u: { title: string }[]) => u.map((x) => x.title);

/** Le modèle oublie l'équation de la chaleur et cite la série 2 et le chapitre 6 en bloc pour une autre notion. */
export async function assertForgottenSeriesThemeReported(course: string, model: Model): Promise<void> {
  const { res, topics, blueprintCalls } = await prepare(course, "forget", model);
  assert.equal(blueprintCalls, 1, "aucun appel de plus au modèle");
  assert.ok(!topics.some((t) => t.label === THEMES.heat.label), "le thème oublié n'est pas une notion");
  const list = titles(res.uncovered);
  assert.ok(list.some((t) => /Série 02/.test(t) && /chaleur/.test(t)), `l'exercice de la série 2 sur la chaleur est signalé : ${JSON.stringify(list)}`);
  assert.ok(list.some((t) => /6\.2 Équation de la chaleur/.test(t)), `la section 6.2 est signalée : ${JSON.stringify(list)}`);
  assert.equal(list.length, 2, `seulement eux : ${JSON.stringify(list)}`);
  assert.deepEqual(res.uncovered.map((u) => u.kind), ["section", "section"]);

  // Le tableau de bord et get_study_plan disent la même chose.
  const { runWithCourse } = await import("../../db/client");
  const { programOverview } = await import("../../lib/program");
  assert.deepEqual(titles((await runWithCourse(course, () => programOverview())).uncovered), list);
  const tool = (await import("../../lib/mcp/tools/get-study-plan")).default;
  const { getCourse } = await import("../../lib/courses");
  const ctx = { appOrigin: "https://cortex.test", inCourse: <T>(_: string | undefined, fn: (c: ReturnType<typeof getCourse>) => Promise<T>) => runWithCourse(course, () => fn(getCourse(course))) };
  const out = await (tool.run as unknown as (i: unknown, c: unknown) => Promise<{ uncovered_themes: { kind: string; title: string }[] }>)({ course }, ctx);
  assert.deepEqual(titles(out.uncovered_themes), list);
}

/**
 * Préparation complète, puis une seconde où le modèle oublie le thème et range ses repères sous une autre notion
 * (rien ne serait signalé) : la notion reste, l'étape le dit.
 */
export async function assertRepreparationKeepsNotion(course: string, model: Model): Promise<void> {
  const first = await prepare(course, "complete", model);
  assert.ok(first.topics.some((t) => t.label === THEMES.heat.label), "préparation 1 : la notion existe");
  assert.deepEqual(first.res.kept, []);

  const second = await prepare(course, "absorb", model);
  const heat = second.topics.find((t) => t.label === THEMES.heat.label);
  assert.ok(heat, `préparation 2 : la notion au programme n'a pas disparu en silence : ${JSON.stringify(second.topics.map((t) => t.label))}`);
  assert.equal(Number(heat.exam_count), 0);
  assert.ok(Number(heat.exam_weight) > 0, "poids faible mais non nul");
  assert.deepEqual([...second.res.kept].sort(), [THEMES.checklist.label, THEMES.heat.label].sort(), "une notion qui ne cite qu'une note de l'étudiant est gardée aussi : ses supports sont toujours lus");
  assert.deepEqual(second.res.uncovered, [], "la notion gardée couvre toujours l'exercice et la section");
  assert.ok(second.steps.some((s) => s.includes(THEMES.heat.label) && /gardée/.test(s)), `l'étape le dit : ${JSON.stringify(second.steps)}`);
  const sum = second.topics.reduce((acc, t) => acc + Number(t.exam_weight), 0);
  assert.ok(Math.abs(sum - 100) < 1, `les poids restent à 100 (${sum})`);

  // Une troisième préparation où le modèle la rend de nouveau : une seule notion, plus rien de « gardé ».
  const third = await prepare(course, "complete", model);
  assert.equal(third.topics.filter((t) => t.label === THEMES.heat.label).length, 1);
  assert.deepEqual(third.res.kept, []);
}

/** Préparation complète, puis une seconde où le thème oublié ressort dans les thèmes non couverts : signalé, la notion part. */
export async function assertRepreparationSignalsTheme(course: string, model: Model): Promise<void> {
  await prepare(course, "complete", model);
  const second = await prepare(course, "forget", model);
  assert.ok(!second.topics.some((t) => t.label === THEMES.heat.label), "son thème est signalé : la notion n'est pas gardée");
  assert.ok(!second.res.kept.includes(THEMES.heat.label));
  const list = titles(second.res.uncovered);
  assert.ok(list.some((t) => /Série 02/.test(t) && /chaleur/.test(t)) && list.some((t) => /6\.2 Équation de la chaleur/.test(t)), `jamais en silence : ${JSON.stringify(list)}`);
}

/** Notes de l'étudiant : lues, jamais signalées comme thème du programme. */
export async function assertNotesNeverThemes(course: string, model: Model): Promise<void> {
  const { res } = await prepare(course, "complete", model);
  assert.deepEqual(res.uncovered, [], `tout le programme est couvert, les notes ne sont pas des chapitres : ${JSON.stringify(titles(res.uncovered))}`);
  const { runWithCourse } = await import("../../db/client");
  const { q } = await import("../../db/q");
  const kinds = await runWithCourse(course, () => q.all<{ title: string }>(`SELECT title AS title FROM program_supports`));
  assert.ok(!kinds.some((k) => /revoir|tombe/i.test(k.title)), `aucune note parmi les supports contrôlés : ${JSON.stringify(kinds)}`);
  assert.ok(kinds.some((k) => k.title === "Plan du cours"), `le plan du cours rangé en note reste contrôlé : ${JSON.stringify(kinds)}`);
  assert.ok(model.prompts.some((p) => /CARTE D'EXAMEN/.test(p) && /Refaire les QCM ratés/.test(p)), "les notes restent lues par le modèle");
}

/** Annale « n. [p points] » découpée ; épreuve d'un bloc et exercice sans notion dans l'étape finale (fr, en). */
export async function assertUnsplitAndUncitedSaid(course: string, model: Model): Promise<void> {
  const { res, topics } = await prepare(course, "complete", model);
  const dist = topics.find((t) => t.label === THEMES.distributions.label);
  assert.ok(dist && Number(dist.exam_count) >= 1, `la question 2 du final 2025 compte pour les distributions : ${JSON.stringify(dist)}`);
  assert.deepEqual(res.unsplit, ["Final 2022"], "l'épreuve sans titre d'exercice est dite");
  assert.deepEqual(res.uncited, ["Final 2024 #3"], "l'exercice qu'aucune notion ne cite est dit");

  const { preparationDone } = await import("../../lib/program");
  const { localizeJob } = await import("../../lib/i18n/job-text");
  const done = preparationDone(`Index : 0 exos (0 finals) → ${res.types} types ✓`, res);
  const job = { type: "prepare", status: "done", currentStep: done.currentStep, error: null, stepInfo: done.stepInfo };
  const fr = localizeJob(job, null, "fr").currentStep ?? "";
  assert.match(fr, /Final 2022/);
  assert.match(fr, /Final 2024 #3/);
  for (const fallback of ["generic", "raw"] as const) {
    const en = localizeJob(job, null, "en", { fallback }).currentStep ?? "";
    assert.match(en, /Final 2022/, `anglais (${fallback}) : ${en}`);
    assert.match(en, /Final 2024 #3/, `anglais (${fallback}) : ${en}`);
    assert.doesNotMatch(en, /épreuve|exercice|notion/i, `rien en français pour un lecteur anglais : ${en}`);
  }
}
