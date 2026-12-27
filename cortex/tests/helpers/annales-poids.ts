/**
 * Corpus et faux modèle des tests « poids des notions » (tests/program-poids-notions*.test.ts),
 * partagés entre SQLite et Postgres réel. Cours fictif : un final de 4 exercices × 25 points, son
 * long corrigé (≥ 20 000 caractères, ingéré AVANT l'énoncé comme dans un ordre alphabétique), deux
 * mi-semestres. Le test pose CORTEX_DATA_DIR (et la base) avant le premier import.
 */
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";

/** Les notions que le faux modèle sait reconnaître, et ce qui les signale dans un texte. */
const NOTIONS: [string, RegExp][] = [
  ["Électrostatique — théorème de Gauss", /théorème de Gauss/],
  ["Magnétostatique — théorème d'Ampère", /théorème d'Ampère/],
  ["Induction — loi de Faraday", /loi de Faraday/],
  ["Ondes électromagnétiques", /onde plane progressive/],
  ["Circuits — lois de Kirchhoff", /lois de Kirchhoff/],
  ["Optique — rattrapage", /miroir sphérique/],
];

/**
 * Ce que sait le faux modèle. `notions` : les notions reconnues et ce qui les signale ; `onePerExercise` :
 * chaque repère d'exercice n'est rattaché qu'à UNE notion, la première qui apparaît dans son texte (ce que
 * fait un vrai modèle devant un bloc qui recolle toute une épreuve : il le range sous sa première notion).
 */
export type FakeModelOptions = { notions?: [string, RegExp][]; onePerExercise?: boolean };

/** Réponse d'un modèle qui classe ce qu'il lit : chaque notion vue dans les annales, avec les repères d'exercice qui la portent. */
function fakeModel(prompt: string, opts: FakeModelOptions = {}): string {
  const notions = opts.notions ?? NOTIONS;
  const annales = prompt.slice(prompt.indexOf("EXERCICES DES VRAIS FINALS"), prompt.indexOf("SÉRIES D'EXERCICES"));
  const marks = [...annales.matchAll(/\[(A\d+-E\d+)[^\]]*\]/g)];
  const segments = marks.map((m, k) => ({ id: m[1], text: annales.slice(m.index, marks[k + 1]?.index ?? annales.length) }));
  const firstNotion = (text: string) => notions
    .map(([label, re]) => ({ label, at: text.search(re) }))
    .filter((x) => x.at >= 0)
    .sort((a, b) => a.at - b.at)[0]?.label;
  const topics = notions.map(([label, re]) => {
    const seen = re.test(annales);
    return {
      label, method: label, category: "Électromagnétisme", source: seen ? "final" : "cours",
      // Ce que rend un modèle qui juge à l'œil : la notion du dernier exercice, à peine vue, pèse peu.
      exam_weight: label.startsWith("Ondes") ? 4 : 24,
      exam_count: seen ? 1 : 0,
      exercises: segments.filter((s) => (opts.onePerExercise ? firstNotion(s.text) === label : re.test(s.text))).map((s) => s.id),
    };
  });
  return JSON.stringify({ topics });
}

/** Faux fournisseur compatible OpenAI : enregistre chaque prompt, répond par `fakeModel`. */
export async function startFakeModel(opts: FakeModelOptions = {}): Promise<{ prompts: string[]; close: () => void }> {
  const prompts: string[] = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      const parsed = JSON.parse(body) as { messages: { content: unknown }[] };
      const prompt = parsed.messages.map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content))).join("\n");
      prompts.push(prompt);
      res.setHeader("content-type", "application/json");
      // Pas de connexion gardée ouverte : sinon le serveur ferme une socket inactive (5 s) pendant que le client la réutilise → « fetch failed ».
      res.setHeader("connection", "close");
      res.end(JSON.stringify({ choices: [{ message: { content: fakeModel(prompt, opts) }, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 10 } }));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  Object.assign(process.env, {
    LLM_PROVIDER: "openai-compatible", LLM_API_KEY: "test", LLM_MAX_RETRIES: "0",
    LLM_BASE_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
  });
  return { prompts, close: () => server.close() };
}

export const FAKE_MODEL_ENV = ["LLM_PROVIDER", "LLM_API_KEY", "LLM_MAX_RETRIES", "LLM_BASE_URL"];

export async function createCourse(): Promise<string> {
  delete process.env.CORTEX_USER;
  const { ensureCoursesLoaded, reloadCourses } = await import("../../lib/courses");
  await ensureCoursesLoaded();
  const { buildCourseRow } = await import("../../lib/course-create");
  const { insertCourse } = await import("../../db/courses-store");
  const row = buildCourseRow({ name: "Électromagnétisme fictif", code: "FIC-114", university: "Université fictive", language: "fr" }, "owner");
  await insertCourse(row);
  await reloadCourses();
  return row.id;
}

/** Texte de remplissage d'un énoncé ou d'un corrigé (des calculs, sans mot-clé de notion). */
const filler = (n: number, seed: string) => {
  let s = "";
  for (let k = 0; s.length < n; k++) s += `${seed} : on pose les grandeurs, on écrit le bilan ${k} et on simplifie l'expression obtenue. `;
  return s.slice(0, n);
};

/** Un exercice d'énoncé : en-tête numéroté, barème, notion, puis la suite des questions. */
const exercise = (n: number, points: number | null, notion: string, len: number) =>
  `Exercice ${n}${points ? ` (${points} points)` : ""}\n${notion}\n${filler(len, `Exercice ${n}, question`)}\n`;

/** Le corpus (tables sources/items vidées d'abord). `rattrapage` : un 2e final de 2025, sans numéro. */
export async function seedAnnales(course: string, opts: { rattrapage?: boolean } = {}): Promise<void> {
  const { runWithCourse } = await import("../../db/client");
  const { q } = await import("../../db/q");
  await runWithCourse(course, async () => {
    await q.ensureTable("sources");
    await q.ensureTable("items");
    await q.exec(`DELETE FROM items`);
    await q.exec(`DELETE FROM sources`);
    const add = async (type: string, title: string, file: string, year: number, pages: string[]) => {
      const sid = await q.insert(`INSERT INTO sources (type, title, path, year, recency_weight) VALUES (?,?,?,?,?)`, type, title, `exams/${file}`, year, 1);
      for (const text of pages) await q.insert(`INSERT INTO items (source_id, type, title, text) VALUES (?,?,?,?)`, sid, type, title, text);
    };
    // Ordre d'ingestion alphabétique : le corrigé (« final-2025-corrige ») passe avant son énoncé.
    const corrige = [1, 2, 3].map((k) => `Corrigé — Exercice ${k}\n${filler(7000, `Corrigé ${k}`)}`).concat(`Corrigé — Exercice 4\n${filler(2500, "Corrigé 4")}`);
    assert.ok(corrige.join("").length >= 20_000);
    await add("final", "Final 2025 — corrigé", "final-2025-corrige.pdf", 2025, corrige);
    await add("final", "Final 2025", "final-2025.pdf", 2025, [
      exercise(1, 25, "Sphère chargée : appliquer le théorème de Gauss.", 3200),
      exercise(2, 25, "Fil infini parcouru par un courant : théorème d'Ampère.", 3200),
      exercise(3, 25, "Spire mobile dans un champ : loi de Faraday.", 3200),
      exercise(4, 25, "Une onde plane progressive se propage dans le vide : trouver B et le vecteur de Poynting.", 3200),
    ]);
    if (opts.rattrapage) {
      await add("final", "Final 2025 rattrapage", "final-2025-rattrapage.pdf", 2025, [
        exercise(1, 50, "Cube chargé : théorème de Gauss.", 2000) + exercise(2, 50, "Image par un miroir sphérique.", 2000),
      ]);
    }
    await add("midterm", "Mi-semestre octobre 2024", "midterm-2024.pdf", 2024, [
      exercise(1, null, "Plan chargé : théorème de Gauss.", 1500) + exercise(2, null, "Réseau RC : lois de Kirchhoff.", 1500),
    ]);
    await add("midterm", "Mi-semestre octobre 2025", "midterm-2025.pdf", 2025, [
      exercise(1, null, "Cylindre chargé : théorème de Gauss.", 1500) + exercise(2, null, "Solénoïde : théorème d'Ampère.", 1500),
    ]);
  });
}

/**
 * Chemin résumé (`analyzeBlueprint`) sur le corpus : le 4e exercice du final est transmis au
 * modèle, chaque épreuve est lue, et la notion du 4e exercice pèse ≥ 15 % (25/100 du final).
 */
export async function assertSummaryPath(course: string, prompts: string[]): Promise<void> {
  prompts.length = 0;
  await seedAnnales(course);
  const { runWithCourse } = await import("../../db/client");
  const { analyzeBlueprint } = await import("../../lib/program");
  const res = await runWithCourse(course, () => analyzeBlueprint());
  assert.equal(prompts.length, 1, "une seule passe de modèle, aucune vérification ajoutée");
  assert.match(prompts[0], /onde plane progressive/, "le texte du 4e exercice du final est transmis au modèle");
  assert.match(prompts[0], /Mi-semestre octobre 2024/, "chaque épreuve est lue");
  assert.match(prompts[0], /Mi-semestre octobre 2025/, "chaque épreuve est lue");
  const ondes = res.topics.find((t) => t.label.startsWith("Ondes"));
  assert.ok(ondes, "la notion du 4e exercice existe");
  assert.ok(ondes.examWeight >= 15, `poids de la notion du 4e exercice (25/100 du final) : ${ondes.examWeight} %`);
  assert.ok(ondes.examCount >= 1, "la notion du 4e exercice est comptée comme tombée");
  const total = res.topics.reduce((s, t) => s + t.examWeight, 0);
  assert.ok(Math.abs(total - 100) < 1, `les poids somment à 100 (${total})`);
}

/**
 * Chemin par l'index exercice par exercice (`aggregateTopicsFromIndex`, sans modèle) : le barème et
 * le genre de l'épreuve font le poids, pas le seul nombre d'exercices (un partiel découpé en
 * sous-questions pesait plus qu'un exercice de final à 25 points).
 */
export async function assertIndexPath(course: string, prompts: string[]): Promise<void> {
  prompts.length = 0;
  await seedAnnales(course);
  const { runWithCourse } = await import("../../db/client");
  const { q } = await import("../../db/q");
  const { ensureIndexSchema } = await import("../../lib/exam-index");
  const { aggregateTopicsFromIndex, programOverview } = await import("../../lib/program");
  const overview = await runWithCourse(course, async () => {
    await ensureIndexSchema();
    await q.exec(`DELETE FROM exam_exercises`);
    const exo = (title: string, year: number, page: number, topic: string, points: number | null) =>
      q.run(`INSERT INTO exam_exercises (exam_title, exam_year, exam_page, topic, statement, points) VALUES (?,?,?,?,?,?)`, title, year, page, topic, `Énoncé ${topic}`, points);
    await exo("Final 2025", 2025, 1, "Électrostatique", 25);
    await exo("Final 2025", 2025, 2, "Magnétostatique", 25);
    await exo("Final 2025", 2025, 3, "Induction", 25);
    await exo("Final 2025", 2025, 4, "Ondes électromagnétiques", 25);
    for (const [title, year] of [["Mi-semestre octobre 2024", 2024], ["Mi-semestre octobre 2025", 2025]] as const) {
      // Un partiel découpé finement par l'index : quatre sous-questions sans barème.
      for (let k = 1; k <= 4; k++) await exo(title, year, k, k <= 2 ? "Électrostatique" : "Circuits", null);
    }
    await aggregateTopicsFromIndex({ clusters: [] });
    return programOverview();
  });
  assert.equal(prompts.length, 0, "aucun appel au modèle");
  const ondes = overview.topics.find((t) => t.label.startsWith("Ondes"));
  assert.ok(ondes, "la notion du 4e exercice existe");
  assert.ok(ondes.examWeight >= 15, `poids de la notion du 4e exercice (25/100 du final) : ${ondes.examWeight} %`);
  assert.equal(ondes.examCount, 1, "tombée une fois (compte réel des exercices)");
  const total = overview.topics.reduce((s, t) => s + t.examWeight, 0);
  assert.ok(Math.abs(total - 100) < 1, `les poids somment à 100 (${total})`);
}
