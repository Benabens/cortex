/**
 * Corpus et faux modèle des tests « programme couvert, chemin index » (tests/program-index-couvert*.test.ts),
 * partagés entre SQLite et Postgres réel. Cours fictif d'analyse : 10 finals aux pages lisibles (PDF et
 * pages rendues en cache) + corrigés, 14 séries + corrigés, 7 chapitres de cours ; les équations aux
 * dérivées partielles ne sont que dans la 14e série et la section 6.2 du chapitre 6, dont la section 6.1
 * porte sur un thème tombé. Le test pose CORTEX_DATA_DIR (et la base) avant le premier import.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import type { AddressInfo } from "node:net";

/** Thèmes du cours : libellé français, libellé anglais, mot-clé présent dans le corpus, chapitre (1-based). */
const THEMES = [
  { fr: "Intégrales curvilignes", en: "Line integrals", key: /intégrale curviligne/, chapter: 1 },
  { fr: "Potentiels de champs de vecteurs", en: "Vector field potentials", key: /potentiel scalaire/, chapter: 2 },
  { fr: "Intégrales de surface", en: "Surface integrals", key: /intégrale de surface/, chapter: 3 },
  { fr: "Théorème de Stokes", en: "Stokes theorem", key: /théorème de Stokes/, chapter: 4 },
  { fr: "Coefficients de Fourier", en: "Fourier coefficients", key: /coefficients de Fourier/, chapter: 5 },
  { fr: "Équations différentielles périodiques", en: "Periodic ODEs", key: /équation différentielle périodique/, chapter: 6 },
  { fr: "Transformée de Laplace", en: "Laplace transform", key: /transformée de Laplace/, chapter: 7 },
];
/** Jamais tombé en annale : seulement dans la série 14 et la section 6.2 du chapitre 6. */
const PDE = { fr: "Équations aux dérivées partielles", en: "Partial differential equations", key: /dérivées partielles/ };
const CHAPTER_TITLES = [
  "Courbes et intégrales curvilignes",
  "Champs de vecteurs et potentiels",
  "Surfaces et intégrales de surface",
  "Théorèmes de Green et de Stokes",
  "Séries de Fourier",
  "Quelques applications de l'analyse de Fourier",
  "Transformée de Laplace",
];

type Mode = "complete" | "forget" | "english";
let mode: Mode = "forget";
const calls: string[] = [];

const filler = (n: number, seed: string) => {
  let s = "";
  for (let k = 0; s.length < n; k++) s += `${seed} : on pose les données, on écrit l'étape ${k} et on simplifie. `;
  return s.slice(0, n);
};
const pad = (n: number) => String(n).padStart(2, "0");
const label = (t: { fr: string; en: string }) => (mode === "english" ? t.en : t.fr);

/** Les segments d'un bloc du prompt, chacun sous son repère « [S3] », « [P6] » ou « [P6.2] ». */
function segments(prompt: string): { mark: string; text: string }[] {
  const marks = [...prompt.matchAll(/\[([SP]\d+(?:\.\d+)?)\]/g)];
  return marks.map((m, k) => ({ mark: m[1], text: prompt.slice(m.index, marks[k + 1]?.index ?? prompt.length) }));
}

/** Le faux modèle, par étape de la préparation. */
function answer(prompt: string): string {
  const exam = /Voici TOUTES les pages d'UN vrai examen : « Final (\d{4})/.exec(prompt);
  if (exam) {
    calls.push("index");
    const y = Number(exam[1]);
    return JSON.stringify({ exercises: [0, 1, 2].map((j) => {
      const t = THEMES[(y + j) % THEMES.length];
      return { page: 1, topic: label(t), method: t.fr, exo_type: "calcul", statement: `Exercice ${j + 1}`, points: 10, mold: "", figure_kind: null };
    }) });
  }
  if (/libellés BRUTS/.test(prompt)) {
    calls.push("cluster");
    const segs = segments(prompt);
    const cites = (key: RegExp) => segs.filter((s) => key.test(s.text)).map((s) => s.mark);
    const types = THEMES.filter((t) => prompt.includes(`"${label(t)}"`)).map((t) => ({ label: label(t), members: [label(t)], category: "Analyse", archetype: "", supports: cites(t.key) }));
    if (mode !== "forget") types.push({ label: label(PDE), members: [], category: "Analyse", archetype: "", supports: cites(PDE.key) });
    return JSON.stringify({ types });
  }
  if (/PAGES DE GARDE/.test(prompt)) {
    calls.push("plan");
    return JSON.stringify({ chapters: CHAPTER_TITLES.map((title, k) => ({ lecture_no: k + 1, title })) });
  }
  if (/NOTIONS À RATTACHER/.test(prompt)) {
    calls.push("map");
    const notions = [...prompt.matchAll(/^ {2}- (\d+) · (.+)$/gm)].map((m) => ({ id: Number(m[1]), label: m[2] }));
    const chapterOf = (l: string) => THEMES.find((t) => l.startsWith(t.fr) || l.startsWith(t.en))?.chapter ?? (l.startsWith(PDE.fr) || l.startsWith(PDE.en) ? 6 : null);
    return JSON.stringify({ mapping: notions.map((n) => ({ id: n.id, lecture_no: chapterOf(n.label) })) });
  }
  calls.push("other");
  return "{}";
}

let courseN = 0;
/** 10 finals indexables (fichier + pages rendues) et leurs corrigés, 14 séries et leurs corrigés, 7 chapitres de cours. */
export async function createIndexedCourse(): Promise<string> {
  const { buildCourseRow } = await import("../../lib/course-create");
  const { insertCourse } = await import("../../db/courses-store");
  const { reloadCourses } = await import("../../lib/courses");
  const row = buildCourseRow({ name: `Analyse indexée ${++courseN}`, code: "FIC-203", university: "Université fictive", language: "fr" }, "owner");
  await insertCourse(row);
  await reloadCourses();
  const { runWithCourse } = await import("../../db/client");
  const { q } = await import("../../db/q");
  const { coursePaths } = await import("../../lib/courses");
  const { pageCacheDirFor, pageBase } = await import("../../lib/page-cache");
  await runWithCourse(row.id, async () => {
    await q.ensureTable("sources");
    await q.ensureTable("items");
    const add = async (type: string, title: string, file: string, year: number | null, text: string) => {
      const sid = await q.insert(`INSERT INTO sources (type, title, path, year, recency_weight) VALUES (?,?,?,?,?)`, type, title, file, year, 1);
      await q.insert(`INSERT INTO items (source_id, type, title, text) VALUES (?,?,?,?)`, sid, type, title, text);
    };
    // Les annales ont des pages lisibles : le PDF est là, ses pages sont déjà dans le cache.
    const refs = coursePaths(row.id).refsDir;
    const cache = pageCacheDirFor(row.id);
    fs.mkdirSync(refs, { recursive: true });
    fs.mkdirSync(cache, { recursive: true });
    for (let y = 2016; y <= 2025; y++) {
      const file = `final-${y}.pdf`;
      fs.writeFileSync(path.join(refs, file), "%PDF-1.4\n");
      fs.writeFileSync(path.join(cache, `${pageBase(file)}-1.png`), Buffer.alloc(64));
      fs.writeFileSync(path.join(cache, `${pageBase(file)}.pages`), "16");
      const exos = [0, 1, 2].map((j) => `Exercice ${j + 1} (10 points)\nOn étudie un cas de ${THEMES[(y + j) % THEMES.length].key.source}.\n${filler(800, `Final ${y}`)}`);
      await add("final", `Final ${y}`, `exams/${file}`, y, exos.join("\n"));
      await add("final", `Final ${y} — corrigé`, `exams/final-${y}-corrige.pdf`, y, filler(3000, `Corrigé ${y}`));
    }
    // 14 séries : les 13 premières sur les thèmes des annales, la 14e seule sur les EDP.
    for (let n = 1; n <= 14; n++) {
      const theme = n === 14 ? "équations aux dérivées partielles : équation de la chaleur, équation des ondes, équation de Laplace" : THEMES[(n - 1) % THEMES.length].key.source;
      const exos = [1, 2, 3].map((j) => `Exercice ${j}\nApplication : ${theme}.\n${filler(700, `Série ${n}, exercice ${j}`)}`);
      await add("serie", `Série ${pad(n)}`, `series/serie-${pad(n)}.pdf`, null, exos.join("\n"));
      await add("serie", `Série ${pad(n)} — corrigé`, `series/serie-${pad(n)}-corrige.pdf`, null, filler(3000, `Corrigé de la série ${n}`));
    }
    // 7 chapitres de cours ; le 6e a deux sections : 6.1 sur un thème tombé, 6.2 sur les EDP.
    for (const [k, title] of CHAPTER_TITLES.entries()) {
      const body = k === 5
        ? `6.1 Équations différentielles à coefficients périodiques\nOn résout une équation différentielle périodique par séries de Fourier.\n${filler(2500, "Section 6.1")}\n6.2 Équations aux dérivées partielles\nÉquations aux dérivées partielles : chaleur, ondes, Laplace.\n${filler(2500, "Section 6.2")}`
        : `Dans ce chapitre : ${THEMES[k].key.source}.\n${filler(5000, `Chapitre ${k + 1}`)}`;
      await add("course_pdf", `Lecture ${k + 1} — ${title}`, `cours/lecture-${k + 1}.pdf`, null, `Lecture ${k + 1} : ${title}\n${body}`);
    }
  });
  return row.id;
}

/** Prépare le cours comme le job « prepare », puis lit get_study_plan. */
async function prepare(course: string, m: Mode) {
  mode = m;
  calls.length = 0;
  const { runWithCourse } = await import("../../db/client");
  const { rebuildBlueprintFromIndex } = await import("../../lib/program");
  const res = await runWithCourse(course, () => rebuildBlueprintFromIndex());
  const preparationCalls = [...calls];
  const tool = (await import("../../lib/mcp/tools/get-study-plan")).default;
  const { getCourse } = await import("../../lib/courses");
  const ctx = { appOrigin: "https://cortex.test", inCourse: <T>(_: string | undefined, fn: (c: ReturnType<typeof getCourse>) => Promise<T>) => runWithCourse(course, () => fn(getCourse(course))) };
  const plan = await (tool.run as unknown as (i: unknown, c: unknown) => Promise<{ uncovered_themes: { kind: string; title: string }[]; topics: { label: string }[] }>)({ course }, ctx);
  assert.equal(calls.length, preparationCalls.length, "get_study_plan n'appelle pas le modèle");
  const { q } = await import("../../db/q");
  const topics = await runWithCourse(course, () => q.all<{ label: string; exam_weight: number | string; exam_count: number | string }>(`SELECT label, exam_weight, exam_count FROM topics`));
  return { res, plan, topics, calls: preparationCalls };
}

/** Appels de la préparation avant ce correctif (chemin index) : 10 indexations, 1 regroupement, 1 plan, 1 rattachement, ADN. */
function assertSameCalls(c: string[]) {
  const by = (k: string) => c.filter((x) => x === k).length;
  assert.deepEqual({ index: by("index"), cluster: by("cluster"), plan: by("plan"), map: by("map") }, { index: 10, cluster: 1, plan: 1, map: 1 }, `appels : ${JSON.stringify(c)}`);
  assert.equal(c.length, BASELINE_CALLS, `nombre total d'appels du modèle inchangé : ${JSON.stringify(c)}`);
}
/** Total mesuré sur la préparation de ce corpus avant le correctif (aucun appel ajouté depuis). */
const BASELINE_CALLS = 38;

/**
 * Le faux modèle répond par HTTP ; la CLI « claude » factice (fournisseur claude-code, celui de la
 * prod : l'indexation lit les pages rendues par fichier, ce que le fournisseur HTTP refuse) lui
 * transmet le prompt et rend sa réponse au format de `claude -p --output-format json`. `respond` : un
 * autre faux modèle (corpus d'un autre test), celui de ce fichier par défaut.
 */
export async function startFakeClaude(dir: string, respond: (prompt: string) => string = answer): Promise<{ close: () => void }> {
  const server = http.createServer((req, res) => {
    let prompt = "";
    req.on("data", (c) => { prompt += c; });
    req.on("end", () => { res.setHeader("content-type", "text/plain"); res.end(respond(prompt)); });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const cli = path.join(dir, "fake-claude.mjs");
  fs.writeFileSync(cli, [
    `const prompt = process.argv[process.argv.indexOf("-p") + 1];`,
    `const r = await fetch("http://127.0.0.1:${(server.address() as AddressInfo).port}/", { method: "POST", body: prompt });`,
    `process.stdout.write(JSON.stringify({ result: await r.text(), usage: { input_tokens: 10, output_tokens: 10 } }));`,
  ].join("\n"));
  const bin = path.join(dir, "claude");
  fs.writeFileSync(bin, `#!/bin/sh\nexec "${process.execPath}" "${cli}" "$@"\n`, { mode: 0o755 });
  Object.assign(process.env, { LLM_PROVIDER: "claude-code", CORTEX_CLAUDE_BIN: bin });
  return { close: () => server.close() };
}

export const FAKE_CLAUDE_ENV = ["LLM_PROVIDER", "CORTEX_CLAUDE_BIN"];

/** Cours aux annales indexables : la préparation passe par l'index, pas par l'analyse résumée. */
export async function assertIndexPath(course: string): Promise<void> {
  const { res, calls: c } = await prepare(course, "complete");
  assert.equal(res.exams, 10);
  assert.equal(res.exercises, 30, "30 exercices indexés : la carte vient de l'index des annales");
  assert.equal(c.filter((x) => x === "cluster").length, 1);
  assertSameCalls(c);
}

/** Le modèle oublie le thème de la dernière série : la série et la section ressortent (préparation et get_study_plan), sans appel de plus. */
export async function assertForgottenReported(course: string): Promise<void> {
  const { res, plan, topics, calls: c } = await prepare(course, "forget");
  assertSameCalls(c);
  assert.ok(!topics.some((t) => /dérivées partielles/i.test(t.label)));
  const titles = res.uncovered.map((u) => u.title);
  assert.ok(titles.some((t) => /Série 14/.test(t)), `la dernière série est signalée : ${JSON.stringify(res.uncovered)}`);
  assert.ok(titles.some((t) => /6\.2 Équations aux dérivées partielles/.test(t)), `la section 6.2 est signalée : ${JSON.stringify(res.uncovered)}`);
  assert.equal(res.uncovered.length, 2, `seulement elles : ${JSON.stringify(res.uncovered)}`);
  assert.ok(!titles.some((t) => /corrigé/i.test(t)), "un corrigé n'est pas un thème");
  assert.deepEqual(plan.uncovered_themes.map((u) => u.title), titles, "get_study_plan dit la même chose");
  assert.deepEqual(plan.uncovered_themes.map((u) => u.kind).sort(), ["section", "series"]);
}

/** Le thème de la dernière série devient une notion jamais tombée, poids faible mais non nul ; rien n'est signalé. */
export async function assertProgrammeNotion(course: string): Promise<void> {
  const { res, plan, topics, calls: c } = await prepare(course, "complete");
  assertSameCalls(c);
  const pde = topics.find((t) => t.label === PDE.fr);
  assert.ok(pde, `notion EDP : ${JSON.stringify(topics.map((t) => t.label))}`);
  assert.equal(Number(pde.exam_count), 0, "jamais tombée");
  assert.ok(Number(pde.exam_weight) > 0 && Number(pde.exam_weight) < 10, `poids faible mais non nul : ${pde.exam_weight}`);
  assert.ok(plan.topics.some((t) => t.label === PDE.fr), "la notion est dans get_study_plan");
  assert.deepEqual(res.uncovered, [], "tout le programme est couvert");
  assert.deepEqual(plan.uncovered_themes, []);
  // Re-préparer : la notion reste unique ; si le modèle ne la rend plus, elle disparaît (jamais
  // travaillée) et le thème ressort, au lieu d'une notion périmée sans citation.
  const again = await prepare(course, "complete");
  assert.equal(again.topics.filter((t) => t.label === PDE.fr).length, 1);
  assert.deepEqual(again.res.uncovered, []);
  const forgot = await prepare(course, "forget");
  assert.ok(!forgot.topics.some((t) => t.label === PDE.fr), "notion du programme périmée, jamais travaillée : retirée");
  assert.deepEqual(forgot.res.uncovered.map((u) => u.kind), ["series", "section"]);
}

/** Cours en français, notions en anglais : une série couverte par une notion au libellé différent n'est pas signalée. */
export async function assertNoFalsePositive(course: string): Promise<void> {
  const { res, plan, topics, calls: c } = await prepare(course, "english");
  assertSameCalls(c);
  assert.ok(topics.some((t) => t.label === "Partial differential equations"));
  assert.ok(!topics.some((t) => /Série|dérivées/i.test(t.label)), "aucune notion fabriquée depuis un titre de série");
  assert.deepEqual(res.uncovered, [], `aucun faux positif : ${JSON.stringify(res.uncovered)}`);
  assert.deepEqual(plan.uncovered_themes, []);
}

/**
 * Chemin index, thèmes dédoublés (01/01/2027) : une préparation en français, l'étudiant travaille deux notions, puis
 * une préparation où le regroupement rend toutes les notions en anglais (mêmes exercices, mêmes séries, autres noms).
 * Aucune notion française gardée à côté de l'anglaise, l'historique suit, les poids font 100.
 */
export async function assertIndexRenameFollowed(course: string): Promise<void> {
  const first = await prepare(course, "complete");
  const { runWithCourse } = await import("../../db/client");
  const { q } = await import("../../db/q");
  const { recordScore } = await import("../../lib/program");
  await runWithCourse(course, async () => {
    for (const [t, score] of [[THEMES[0], 8], [THEMES[4], 3]] as const) {
      const row = await q.get<{ id: number }>(`SELECT id FROM topics WHERE label = ?`, t.fr);
      assert.ok(row, `notion « ${t.fr} »`);
      await recordScore(Number(row.id), score);
    }
  });
  const second = await prepare(course, "english");
  assert.equal(second.topics.length, first.topics.length, `autant de notions qu'avant : ${JSON.stringify(second.topics.map((t) => t.label))}`);
  assert.ok(!second.topics.some((t) => [...THEMES, PDE].some((x) => x.fr === t.label)), `aucune notion française gardée en double : ${JSON.stringify(second.topics.map((t) => t.label))}`);
  assert.deepEqual(second.res.kept, []);
  const attempts = async (label: string) => Number((await runWithCourse(course, () => q.get<{ n: number | string }>(`SELECT m.attempts AS n FROM mastery m JOIN topics t ON t.id = m.topic_id WHERE t.label = ?`, label)))?.n ?? 0);
  assert.equal(await attempts(THEMES[0].en), 1, "l'historique passe à la notion renommée");
  assert.equal(await attempts(THEMES[4].en), 1);
  const sum = second.topics.reduce((s, t) => s + Number(t.exam_weight), 0);
  assert.ok(Math.abs(sum - 100) < 1, `les poids font 100 (${sum})`);
}
