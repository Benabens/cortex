/**
 * Scénarios des tests « thèmes dédoublés », partagés entre SQLite et Postgres réel
 * (tests/program-themes-doublons*.test.ts). Corpus et faux modèle : tests/helpers/themes-doublons.ts.
 */
import assert from "node:assert/strict";
import { RESPONSE_A, RESPONSE_B, labelOf, prepare, statuses, topicsOf, weaknessTopics, work, type Notion, type TopicRow } from "./themes-doublons";

type Model = { prompts: string[]; respond: (r: Notion[]) => void };

const sum = (rows: TopicRow[]) => rows.reduce((s, t) => s + t.exam_weight, 0);
const by = (rows: TopicRow[], label: string) => {
  const t = rows.find((x) => x.label === label);
  assert.ok(t, `notion « ${label} » absente : ${JSON.stringify(rows.map((x) => x.label))}`);
  return t;
};

/** L'historique de l'étudiant sur la carte A : RC vu une fois, conducteurs raté (faiblesse), Gauss vu deux fois. */
async function workOnA(course: string): Promise<void> {
  await work(course, labelOf(RESPONSE_A, "rc"), 8);
  await work(course, labelOf(RESPONSE_A, "cond"), 2);
  await work(course, labelOf(RESPONSE_A, "gaussS"), 6);
  await work(course, labelOf(RESPONSE_A, "gaussS"), 7);
}

/** Ce que la carte B doit porter après la carte A travaillée : rien de dédoublé, tout l'historique suivi. */
async function assertBInheritsA(course: string, second: Awaited<ReturnType<typeof prepare>>): Promise<void> {
  const labels = second.topics.map((t) => t.label);
  assert.deepEqual([...labels].sort(), RESPONSE_B.map((n) => n.label).sort(), `la carte B, sans aucune notion A gardée en double : ${JSON.stringify(labels)}`);
  assert.deepEqual(second.res.kept, [], "aucune notion de la préparation précédente « gardée »");
  assert.equal(by(second.topics, labelOf(RESPONSE_B, "rc")).attempts, 1, "RC renommé : tentative reprise");
  assert.equal(by(second.topics, labelOf(RESPONSE_B, "part")).attempts, 0);
  const merged = by(second.topics, labelOf(RESPONSE_B, "cond"));
  assert.equal(merged.attempts, 1, "conducteurs + ordres de grandeur réunis : l'historique des conducteurs suit");
  assert.equal(merged.score, 2);
  for (const t of ["gaussS", "gaussC"] as const) {
    const part = by(second.topics, labelOf(RESPONSE_B, t));
    assert.equal(part.attempts, 2, `Gauss découpé en deux : « ${part.label} » reprend les deux tentatives`);
    assert.equal(part.score, 6.5);
  }
  const st = await statuses(course);
  assert.notEqual(st.get(labelOf(RESPONSE_B, "rc")), "never", "le thème vu ne repart pas à « jamais vu »");
  assert.notEqual(st.get(labelOf(RESPONSE_B, "gaussC")), "never");
  assert.deepEqual(await weaknessTopics(course), [labelOf(RESPONSE_B, "cond")], "la faiblesse suit la notion qui reprend les conducteurs");
  assert.ok(Math.abs(sum(second.topics) - 100) < 1, `les poids font 100 (${sum(second.topics)})`);
  assert.ok(second.steps.some((s) => /rapproch/i.test(s)), `l'étape dit les rapprochements : ${JSON.stringify(second.steps)}`);
}

/** A, travail, puis B (noms et découpage différents) : mêmes thèmes, rien de dédoublé, historique repris. */
export async function assertRenamedAndResplitFollowed(course: string, model: Model): Promise<void> {
  const first = await prepare(course, RESPONSE_A, model);
  assert.equal(first.topics.length, RESPONSE_A.length);
  await workOnA(course);
  const second = await prepare(course, RESPONSE_B, model);
  assert.equal(second.blueprintCalls, 1, "aucun appel de plus au modèle");
  await assertBInheritsA(course, second);
}

/** A → B → A : le même nombre de thèmes et le même historique à chaque aller-retour. */
export async function assertStableAcrossPreparations(course: string, model: Model): Promise<void> {
  await prepare(course, RESPONSE_A, model);
  await workOnA(course);
  const before = await topicsOf(course);
  const b = await prepare(course, RESPONSE_B, model);
  assert.equal(b.topics.length, RESPONSE_B.length);
  const back = await prepare(course, RESPONSE_A, model);
  assert.equal(back.topics.length, before.length, `retour à A : ${JSON.stringify(back.topics.map((t) => t.label))}`);
  assert.deepEqual(back.res.kept, []);
  for (const t of ["rc", "cond", "gaussS", "resist", "cap", "biot", "part"] as const) {
    const was = by(before, labelOf(RESPONSE_A, t));
    const now = by(back.topics, labelOf(RESPONSE_A, t));
    assert.deepEqual([now.attempts, now.score], [was.attempts, was.score], `« ${now.label} » : même historique après A → B → A`);
  }
  assert.deepEqual(await weaknessTopics(course), [labelOf(RESPONSE_A, "cond")]);
  assert.ok(Math.abs(sum(back.topics) - 100) < 1, `les poids font 100 (${sum(back.topics)})`);
  // Une préparation de plus avec la même réponse ne change rien.
  const again = await prepare(course, RESPONSE_A, model);
  assert.deepEqual(again.topics.map((t) => [t.label, t.attempts, t.score]), back.topics.map((t) => [t.label, t.attempts, t.score]));
}

/**
 * Un cours déjà dédoublé (état laissé par la version d'avant : anciennes notions gardées, poids plancher,
 * l'historique de l'étudiant sur elles) se répare à sa prochaine préparation, sans migration.
 */
export async function assertDoubledCourseRepaired(course: string, model: Model): Promise<void> {
  const { runWithCourse } = await import("../../db/client");
  const { q } = await import("../../db/q");
  const a = await prepare(course, RESPONSE_A, model);
  const old = a.topics.map((t) => ({ label: t.label, supports: t.supports }));
  await prepare(course, RESPONSE_B, model);
  // L'état de la prod : les notions A revenues à côté des notions B, l'étudiant travaille sur les anciennes.
  await runWithCourse(course, async () => {
    for (const o of old) await q.run(`INSERT INTO topics (label, exam_weight, exam_count, source, supports) VALUES (?,?,?,?,?) ON CONFLICT(label) DO NOTHING`, o.label, 1, 0, "cours", o.supports);
  });
  await work(course, labelOf(RESPONSE_A, "rc"), 9);
  await work(course, labelOf(RESPONSE_A, "cond"), 2);
  assert.equal((await topicsOf(course)).length, RESPONSE_A.length + RESPONSE_B.length, "le cours est bien dédoublé avant la réparation");
  const repaired = await prepare(course, RESPONSE_B, model);
  assert.deepEqual([...repaired.topics.map((t) => t.label)].sort(), RESPONSE_B.map((n) => n.label).sort(), "réparé : la seule carte B");
  assert.equal(by(repaired.topics, labelOf(RESPONSE_B, "rc")).attempts, 1, "le statut de l'ancienne notion passe à la nouvelle");
  assert.equal(by(repaired.topics, labelOf(RESPONSE_B, "cond")).attempts, 1);
  assert.deepEqual(await weaknessTopics(course), [labelOf(RESPONSE_B, "cond")]);
  assert.ok(Math.abs(sum(repaired.topics) - 100) < 1, `aucun poids fantôme (${sum(repaired.topics)})`);
}
