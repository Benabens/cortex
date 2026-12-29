/**
 * Corpus et faux modèle des tests « suite du programme couvert » (tests/program-couvert-suite*.test.ts),
 * partagés entre SQLite et Postgres réel. Cours fictif d'analyse EN FRANÇAIS dont le modèle rend les notions
 * EN ANGLAIS (aucune ressemblance de libellé possible entre une notion et un titre du cours) :
 *  - deux annales découpables (« Exercice n ») et une dont les questions sont numérotées « 2. [5 points] »,
 *    plus une annale sans aucun titre d'exercice (lue d'un bloc) ;
 *  - deux séries, la 2e mêle trois thèmes : équation différentielle périodique, distributions, équation de
 *    la chaleur (le thème jamais tombé) ;
 *  - un chapitre de cours à deux sections (6.1 équations différentielles périodiques, 6.2 équation de la chaleur) ;
 *  - deux notes de l'étudiant (type « note ») : ni un chapitre ni une série du cours.
 * Le faux modèle (fournisseur compatible OpenAI) cite les repères où il lit chaque thème. En mode « forget »,
 * il oublie l'équation de la chaleur, et la notion des équations différentielles cite aussi la série 2 et le
 * chapitre 6 EN BLOC (leurs supports sont cités pour autre chose). En mode « absorb » (le cas de la prod), il
 * l'oublie et range ses repères précis (exercice, section) sous la notion des équations différentielles : rien
 * ne serait signalé. Aucun appel réel.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";

/** Thèmes du cours : libellé (anglais) rendu par le faux modèle, mot-clé du corpus (français). */
export const THEMES = {
  line: { label: "Line integrals", key: /intégrale curviligne/ },
  fourier: { label: "Fourier series coefficients", key: /coefficients de Fourier/ },
  ode: { label: "ODE solved by Fourier series", key: /équation différentielle périodique/ },
  distributions: { label: "Distributions", key: /distribution/ },
  heat: { label: "PDE: heat equation", key: /équation de la chaleur/ },
  /** Lue seulement dans une note de l'étudiant (support lu, jamais contrôlé) ; oubliée hors du mode « complete ». */
  checklist: { label: "Exam review checklist", key: /QCM ratés/ },
};

export type Mode = "complete" | "forget" | "absorb";
let mode: Mode = "complete";
const prompts: string[] = [];

const filler = (n: number, seed: string) => {
  let s = "";
  for (let k = 0; s.length < n; k++) s += `${seed} : on pose les données, on écrit l'étape ${k} et on simplifie. `;
  return s.slice(0, n);
};

/** Les segments d'un bloc du prompt, chacun sous son repère (« [S2] », « [S2.3] », « [P2.2] », « [A1-E3 · 10 pts] »). */
function segments(block: string, re: RegExp): { mark: string; text: string }[] {
  const marks = [...block.matchAll(re)];
  return marks.map((m, k) => ({ mark: m[1], text: block.slice(m.index, marks[k + 1]?.index ?? block.length) }));
}

/** L'analyse résumée : une notion par thème lu, avec les repères (exercices d'annale, séries, plan) où il est lu. */
function blueprint(prompt: string): string {
  const at = (s: string) => prompt.indexOf(s);
  const annales = prompt.slice(at("EXERCICES DES VRAIS FINALS"), at("SÉRIES D'EXERCICES"));
  const program = prompt.slice(at("SÉRIES D'EXERCICES"), at("═══ TYPES QUE"));
  const exos = segments(annales, /\[(A\d+-E\d+)[^\]]*\]/g);
  const supports = segments(program, /\[([SP]\d+(?:\.\d+)?)\]/g);
  const themes = Object.values(THEMES).filter((t) => !(mode !== "complete" && (t === THEMES.heat || t === THEMES.checklist)));
  const topics = themes.map((t) => {
    const cited = supports.filter((s) => t.key.test(s.text)).map((s) => s.mark);
    // La notion des équations différentielles cite aussi les supports qui portent la chaleur : en bloc
    // (« forget »), ou jusqu'à leurs repères précis (« absorb »).
    if (mode === "forget" && t === THEMES.ode) cited.push("S2", "P2");
    if (mode === "absorb" && t === THEMES.ode) cited.push(...supports.filter((s) => THEMES.heat.key.test(s.text)).map((s) => s.mark));
    return {
      label: t.label, method: t.label, category: "Analysis", source: "final", exam_weight: 20, exam_count: 0,
      exercises: exos.filter((e) => t.key.test(e.text)).map((e) => e.mark),
      supports: cited,
    };
  });
  return JSON.stringify({ topics });
}

/** Faux fournisseur compatible OpenAI : enregistre chaque prompt ; la carte d'examen par `blueprint`, le reste « {} ». */
export async function startFakeModel(): Promise<{ prompts: string[]; setMode: (m: Mode) => void; close: () => void }> {
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      const parsed = JSON.parse(body) as { messages: { content: unknown }[] };
      const prompt = parsed.messages.map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content))).join("\n");
      prompts.push(prompt);
      const content = /CARTE D'EXAMEN/.test(prompt) ? blueprint(prompt) : "{}";
      res.setHeader("content-type", "application/json");
      res.setHeader("connection", "close");
      res.end(JSON.stringify({ choices: [{ message: { content }, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 10 } }));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  Object.assign(process.env, {
    LLM_PROVIDER: "openai-compatible", LLM_API_KEY: "test", LLM_MAX_RETRIES: "0",
    LLM_BASE_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
  });
  return { prompts, setMode: (m) => { mode = m; }, close: () => server.close() };
}

export const FAKE_MODEL_ENV = ["LLM_PROVIDER", "LLM_API_KEY", "LLM_MAX_RETRIES", "LLM_BASE_URL"];

let courseN = 0;
/** Un cours neuf (chaque test part de zéro), corpus ingéré. */
export async function createCourse(): Promise<string> {
  delete process.env.CORTEX_USER;
  const { ensureCoursesLoaded, reloadCourses } = await import("../../lib/courses");
  await ensureCoursesLoaded();
  const { buildCourseRow } = await import("../../lib/course-create");
  const { insertCourse } = await import("../../db/courses-store");
  const row = buildCourseRow({ name: `Analyse III fictive ${++courseN}`, code: "FIC-203", university: "Université fictive", language: "fr" }, "owner");
  await insertCourse(row);
  await reloadCourses();
  const { runWithCourse } = await import("../../db/client");
  const { q } = await import("../../db/q");
  await runWithCourse(row.id, async () => {
    await q.ensureTable("sources");
    await q.ensureTable("items");
    const add = async (type: string, title: string, file: string, year: number | null, text: string) => {
      const sid = await q.insert(`INSERT INTO sources (type, title, path, year, recency_weight) VALUES (?,?,?,?,?)`, type, title, file, year, 1);
      await q.insert(`INSERT INTO items (source_id, type, title, text) VALUES (?,?,?,?)`, sid, type, title, text);
    };
    await add("final", "Final 2023", "exams/final-2023.pdf", 2023, [
      "Examen final 2023",
      `Exercice 1 (10 points)\nCalculer une intégrale curviligne le long d'une hélice.\n${filler(600, "Final 2023, 1")}`,
      `Exercice 2 (10 points)\nTrouver les coefficients de Fourier d'un créneau.\n${filler(600, "Final 2023, 2")}`,
      `Exercice 3 (10 points)\nRésoudre une équation différentielle périodique par séries de Fourier.\n${filler(600, "Final 2023, 3")}`,
    ].join("\n"));
    await add("final", "Final 2024", "exams/final-2024.pdf", 2024, [
      "Examen final 2024",
      `Exercice 1 (10 points)\nCalculer une intégrale curviligne sur un cercle.\n${filler(600, "Final 2024, 1")}`,
      `Exercice 2 (10 points)\nRésoudre une équation différentielle périodique.\n${filler(600, "Final 2024, 2")}`,
      `Exercice 3 (10 points)\nVrai ou faux : quatre affirmations du cours.\n${filler(600, "Final 2024, 3")}`,
    ].join("\n"));
    // Questions numérotées « n. [p points] », sans le mot « Exercice » (copie retranscrite d'un final).
    await add("final", "Final 2025", "exams/final-2025.pdf", 2025, [
      "Analysis III Final Exam",
      "Question Points Score",
      `1. [4 points] Calculer une intégrale curviligne sur un segment.\n${filler(500, "Final 2025, 1")}`,
      `2. [5 points] Calculer la dérivée au sens des distributions de |x|.\n${filler(500, "Final 2025, 2")}`,
      `3. [3 points] Calculer des coefficients de Fourier.\n${filler(500, "Final 2025, 3")}`,
    ].join("\n"));
    // Aucun titre d'exercice : l'épreuve se lit d'un bloc, sa part ne va à aucune notion.
    await add("final", "Final 2022", "exams/final-2022.pdf", 2022, `Examen final 2022\nPremière partie, une intégrale curviligne.\n${filler(1500, "Final 2022")}`);
    await add("serie", "Série 01", "series/serie-01.pdf", null, [
      `Exercice 1\nCalculer une intégrale curviligne.\n${filler(500, "Série 1, 1")}`,
      `Exercice 2\nCalculer les coefficients de Fourier de f.\n${filler(500, "Série 1, 2")}`,
    ].join("\n"));
    await add("serie", "Série 02", "series/serie-02.pdf", null, [
      `Exercice 1\nRésoudre une équation différentielle périodique.\n${filler(500, "Série 2, 1")}`,
      `Exercice 2\nMontrer que T est une distribution.\n${filler(500, "Série 2, 2")}`,
      `Exercice 3\nRésoudre l'équation de la chaleur sur une barre finie.\n${filler(500, "Série 2, 3")}`,
    ].join("\n"));
    await add("course_pdf", "Chapitre 5 — Séries de Fourier", "cours/chapitre-5.pdf", null,
      `Chapitre 5 — Séries de Fourier\nDans ce chapitre : coefficients de Fourier, intégrale curviligne en rappel.\n${filler(2500, "Chapitre 5")}`);
    await add("course_pdf", "Chapitre 6 — Quelques applications de l'analyse de Fourier", "cours/chapitre-6.pdf", null, [
      "Chapitre 6 — Quelques applications de l'analyse de Fourier",
      "6.1 Équations différentielles périodiques",
      `On résout une équation différentielle périodique.\n${filler(1500, "Section 6.1")}`,
      "6.2 Équation de la chaleur",
      `On résout l'équation de la chaleur par séparation des variables.\n${filler(1500, "Section 6.2")}`,
    ].join("\n"));
    // Le plan du cours rangé en note (nom « plan ») : un document de programme, contrôlé comme un chapitre.
    await add("note", "Plan du cours", "notes/plan-du-cours.md", null, `Plan du cours\nIntégrale curviligne, coefficients de Fourier, équation différentielle périodique.\n${filler(300, "Plan")}`);
    // Notes de l'étudiant : rien que le modèle relierait à une notion, et pas des supports du cours.
    await add("note", "A revoir avant examen", "notes/a-revoir.md", null, `À revoir avant examen\nRefaire les QCM ratés, relire le formulaire, dormir.\n${filler(400, "Liste")}`);
    await add("note", "Ce qui tombe - depouillement des annales", "notes/ce-qui-tombe.md", null, `Ce qui tombe — dépouillement des annales\nTableau des points par épreuve, à compléter.\n${filler(400, "Tableau")}`);
  });
  return row.id;
}

/** Une préparation comme le job « prepare » (index vide → analyse résumée), dans le mode donné du faux modèle. */
export async function prepare(course: string, m: Mode, model: { prompts: string[]; setMode: (m: Mode) => void }) {
  model.setMode(m);
  const before = model.prompts.length;
  const steps: string[] = [];
  const { runWithCourse } = await import("../../db/client");
  const { rebuildBlueprintFromIndex } = await import("../../lib/program");
  const res = await runWithCourse(course, () => rebuildBlueprintFromIndex({ onStep: (s) => { steps.push(s); } }));
  const { q } = await import("../../db/q");
  const topics = await runWithCourse(course, () => q.all<{ label: string; exam_count: number | string; exam_weight: number | string }>(`SELECT label, exam_count, exam_weight FROM topics ORDER BY id`));
  const blueprintCalls = model.prompts.slice(before).filter((p) => /CARTE D'EXAMEN/.test(p)).length;
  return { res, topics, steps, blueprintCalls };
}
