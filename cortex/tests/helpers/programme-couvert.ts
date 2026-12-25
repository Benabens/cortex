/**
 * Corpus et faux modèle des tests « programme couvert » (tests/program-couvert*.test.ts), partagés
 * entre SQLite et Postgres réel. Cours fictif d'analyse de 57 documents : 10 finals + corrigés,
 * 14 séries + corrigés, 7 chapitres de polycopié ; les équations aux dérivées partielles ne sont que
 * dans la 14e série et le 7e chapitre. Le test pose CORTEX_DATA_DIR (et la base) avant le premier import.
 */
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";

/** Les chapitres du cours : titre, et le mot-clé que le faux modèle reconnaît. */
export const CHAPTERS: [string, RegExp][] = [
  ["Courbes et intégrales curvilignes", /intégrale curviligne/],
  ["Champs de vecteurs et potentiels", /potentiel scalaire/],
  ["Surfaces et intégrales de surface", /intégrale de surface/],
  ["Théorèmes de Green, Stokes et de la divergence", /théorème de Stokes/],
  ["Séries de Fourier", /coefficients de Fourier/],
  ["Transformée de Fourier", /transformée de Fourier/],
  ["Équations aux dérivées partielles", /dérivées partielles/],
];
/** Chapitre traité par la série n (1-based) : deux séries par chapitre, la 13e au 6e, la 14e seule au 7e. */
const chapterOfSerie = (n: number) => (n === 14 ? 6 : Math.min(5, Math.floor((n - 1) / 2)));

let omitLast = false;

/**
 * Le faux modèle : une notion par thème vu dans le prompt, avec les repères des supports (séries,
 * chapitres) où il l'a lue. `omitLast` : il oublie le dernier thème, même lu.
 */
function fakeModel(prompt: string): string {
  const series = prompt.slice(prompt.indexOf("SÉRIES D'EXERCICES"), prompt.indexOf("PLAN / SCOPE DU COURS"));
  const plan = prompt.slice(prompt.indexOf("PLAN / SCOPE DU COURS"), prompt.indexOf("═══ TYPES QUE"));
  const segments = (block: string) => {
    const marks = [...block.matchAll(/\[([SP]\d+)\]/g)];
    return marks.map((m, k) => ({ id: m[1], text: block.slice(m.index, marks[k + 1]?.index ?? block.length) }));
  };
  const supports = [...segments(series), ...segments(plan)];
  const topics = CHAPTERS.filter(([, re], k) => re.test(prompt) && !(omitLast && k === CHAPTERS.length - 1)).map(([label, re]) => ({
    label, method: label, category: "Analyse", source: "serie", exam_weight: 10, exam_count: 0, exercises: [],
    supports: supports.filter((s) => re.test(s.text)).map((s) => s.id),
  }));
  return JSON.stringify({ topics });
}

/** Faux fournisseur compatible OpenAI : enregistre chaque prompt, répond par `fakeModel`. */
export async function startFakeModel(): Promise<{ prompts: string[]; forgetLast: (v: boolean) => void; close: () => void }> {
  const prompts: string[] = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      const parsed = JSON.parse(body) as { messages: { content: unknown }[] };
      const prompt = parsed.messages.map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content))).join("\n");
      prompts.push(prompt);
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ choices: [{ message: { content: fakeModel(prompt) }, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 10 } }));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  Object.assign(process.env, {
    LLM_PROVIDER: "openai-compatible", LLM_API_KEY: "test", LLM_MAX_RETRIES: "0",
    LLM_BASE_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
  });
  return { prompts, forgetLast: (v) => { omitLast = v; }, close: () => server.close() };
}

export const FAKE_MODEL_ENV = ["LLM_PROVIDER", "LLM_API_KEY", "LLM_MAX_RETRIES", "LLM_BASE_URL"];

export async function createCourse(): Promise<string> {
  delete process.env.CORTEX_USER;
  const { ensureCoursesLoaded, reloadCourses } = await import("../../lib/courses");
  await ensureCoursesLoaded();
  const { buildCourseRow } = await import("../../lib/course-create");
  const { insertCourse } = await import("../../db/courses-store");
  const row = buildCourseRow({ name: "Analyse fictive", code: "FIC-203", university: "Université fictive", language: "fr" }, "owner");
  await insertCourse(row);
  await reloadCourses();
  await seedCorpus(row.id);
  return row.id;
}

/** Texte de remplissage (des calculs, sans mot-clé de thème). */
export const filler = (n: number, seed: string) => {
  let s = "";
  for (let k = 0; s.length < n; k++) s += `${seed} : on pose les données, on écrit l'étape ${k} et on simplifie. `;
  return s.slice(0, n);
};
export const pad = (n: number) => String(n).padStart(2, "0");

/** Le corpus, ingéré dans l'ordre alphabétique des fichiers (chaque corrigé juste après son énoncé). */
async function seedCorpus(course: string): Promise<void> {
  const { runWithCourse } = await import("../../db/client");
  const { q } = await import("../../db/q");
  await runWithCourse(course, async () => {
    await q.ensureTable("sources");
    await q.ensureTable("items");
    const add = async (type: string, title: string, file: string, year: number | null, pages: string[]) => {
      const sid = await q.insert(`INSERT INTO sources (type, title, path, year, recency_weight) VALUES (?,?,?,?,?)`, type, title, file, year, 1);
      for (const text of pages) await q.insert(`INSERT INTO items (source_id, type, title, text) VALUES (?,?,?,?)`, sid, type, title, text);
    };
    // 10 finals (thèmes des chapitres 1 à 6 seulement) + leurs corrigés.
    for (let y = 2016; y <= 2025; y++) {
      const exos = [0, 1, 2].map((j) => {
        const k = (y + j) % 6;
        return `Exercice ${j + 1} (10 points)\nOn étudie un cas de ${CHAPTERS[k][1].source}.\n${filler(1200, `Final ${y}, exercice ${j + 1}`)}`;
      });
      await add("final", `Final ${y}`, `exams/final-${y}.pdf`, y, exos);
      await add("final", `Final ${y} — corrigé`, `exams/final-${y}-corrige.pdf`, y, [filler(6000, `Corrigé ${y}`)]);
    }
    // 14 séries + 14 corrigés ; la 14e seule porte sur les équations aux dérivées partielles.
    for (let n = 1; n <= 14; n++) {
      const theme = n === 14
        ? "équations aux dérivées partielles : équation de la chaleur, équation des ondes, équation de Laplace"
        : CHAPTERS[chapterOfSerie(n)][1].source;
      const exos = [1, 2, 3, 4].map((j) => `Exercice ${j}\nApplication : ${theme}.\n${filler(900, `Série ${n}, exercice ${j}`)}`);
      await add("serie", `Série ${pad(n)}`, `series/serie-${pad(n)}.pdf`, null, [exos.join("\n")]);
      await add("serie", `Série ${pad(n)} — corrigé`, `series/serie-${pad(n)}-corrige.pdf`, null, [filler(5000, `Corrigé de la série ${n}`)]);
    }
    // Plan : 7 chapitres de polycopié, le thème au début de chacun.
    for (const [k, [title, re]] of CHAPTERS.entries()) {
      await add("course_pdf", `Chapitre ${k + 1} — ${title}`, `cours/chapitre-${k + 1}.pdf`, null, [
        `Chapitre ${k + 1} — ${title}\nDans ce chapitre : ${re.source}.\n${filler(7000, `Chapitre ${k + 1}`)}`,
      ]);
    }
  });
}

/** Le bloc du prompt entre deux titres de section. */
const block = (prompt: string, from: string, to: string) => prompt.slice(prompt.indexOf(from), prompt.indexOf(to));

/** Analyse résumée sur le corpus : chaque série et chaque chapitre sont lus, énoncés avant corrigés, budget borné. */
export async function assertAllRead(course: string, model: { prompts: string[]; forgetLast: (v: boolean) => void }): Promise<void> {
  const prompts = model.prompts;
  model.forgetLast(false);
  prompts.length = 0;
  const { runWithCourse } = await import("../../db/client");
  const { analyzeBlueprint } = await import("../../lib/program");
  const res = await runWithCourse(course, () => analyzeBlueprint());
  assert.equal(prompts.length, 1, "une seule passe de modèle, aucune vérification ajoutée");
  const series = block(prompts[0], "SÉRIES D'EXERCICES", "PLAN / SCOPE DU COURS");
  const plan = block(prompts[0], "PLAN / SCOPE DU COURS", "═══ TYPES QUE");
  for (let n = 1; n <= 14; n++) assert.match(series, new RegExp(`Série ${pad(n)}\\b`), `la série ${n} est lue`);
  assert.match(series, /équation de la chaleur/, "le thème de la dernière série est transmis au modèle");
  for (let n = 1; n <= 7; n++) assert.match(plan, new RegExp(`Chapitre ${n} — `), `le chapitre ${n} est lu`);
  assert.match(plan, /Équations aux dérivées partielles/, "le titre du dernier chapitre est transmis au modèle");
  const firstSolution = series.search(/corrigé/i);
  assert.ok(firstSolution < 0 || firstSolution > series.indexOf("Série 14"), "les énoncés passent avant les corrigés");
  assert.ok(series.length < 9000, `bloc des séries borné (${series.length} caractères)`);
  assert.ok(res.topics.some((t) => /dérivées partielles/i.test(t.label)), "le thème est une notion");
  assert.deepEqual(res.uncovered, [], "tout le programme est couvert");
}

/** Le modèle oublie le dernier thème : il ressort dans les thèmes non couverts (analyse, tableau de bord, get_study_plan), sans appel de plus. */
export async function assertUncoveredReported(course: string, model: { prompts: string[]; forgetLast: (v: boolean) => void }): Promise<void> {
  const prompts = model.prompts;
  model.forgetLast(true);
  prompts.length = 0;
  const { runWithCourse } = await import("../../db/client");
  const { analyzeBlueprint, programOverview } = await import("../../lib/program");
  const res = await runWithCourse(course, () => analyzeBlueprint());
  assert.equal(prompts.length, 1, "aucun appel au modèle pour le contrôle");
  assert.ok(!res.topics.some((t) => /dérivées partielles/i.test(t.label)));
  const titles = res.uncovered.map((u) => u.title);
  assert.ok(titles.some((t) => /Série 14/.test(t)), `la dernière série est signalée : ${JSON.stringify(titles)}`);
  assert.ok(titles.some((t) => /Chapitre 7/.test(t)), `le dernier chapitre est signalé : ${JSON.stringify(titles)}`);
  assert.equal(res.uncovered.length, 2, `seulement eux : ${JSON.stringify(titles)}`);
  assert.ok(!titles.some((t) => /corrigé/i.test(t)), "un corrigé n'est pas un thème");

  const ov = await runWithCourse(course, () => programOverview());
  assert.deepEqual(ov.uncovered.map((u) => u.title), titles, "le tableau de bord dit la même chose");

  const tool = (await import("../../lib/mcp/tools/get-study-plan")).default;
  const { getCourse } = await import("../../lib/courses");
  const ctx = { appOrigin: "https://cortex.test", inCourse: <T>(_: string | undefined, fn: (c: ReturnType<typeof getCourse>) => Promise<T>) => runWithCourse(course, () => fn(getCourse(course))) };
  const out = await (tool.run as unknown as (i: unknown, c: unknown) => Promise<{ uncovered_themes: { kind: string; title: string }[] }>)({ course }, ctx);
  const listed = out.uncovered_themes.map((u) => u.title);
  assert.ok(listed.some((t) => /Série 14/.test(t)) && listed.some((t) => /Chapitre 7/.test(t)), `get_study_plan : ${JSON.stringify(out.uncovered_themes)}`);
  assert.deepEqual(out.uncovered_themes.map((u) => u.kind).sort(), ["chapter", "series"]);
  assert.equal(prompts.length, 1, "get_study_plan n'appelle pas le modèle");
}

