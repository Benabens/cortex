/**
 * Corpus et faux modèle des tests « thèmes dédoublés » (tests/program-themes-doublons*.test.ts), partagés entre
 * SQLite et Postgres réel. Cours FICTIF d'électromagnétisme en français ; le contenu imite ce que le modèle et les
 * PDF rendent vraiment (énoncé sur une seule ligne, légende dans `\begin{center}`, `\begin{enumerate}[label=\alph*)]`
 * dans un `\subq`, `circle (1.1)`, `\og … \fg`, `\rulelines{9}`), et les réponses du modèle ont des noms longs et
 * des champs vides. Deux réponses FABRIQUÉES décrivent le même corpus autrement :
 *  - A : huit notions, dont « conducteurs » et « ordres de grandeur » à part, et une seule notion de Gauss ;
 *  - B : les mêmes thèmes sous d'autres noms, « conducteurs » et « ordres de grandeur » réunis, Gauss découpé en deux.
 * Chaque notion cite les repères (exercices d'annale, séries, sections) où se lit son mot-clé. Aucun appel réel.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";

/** Les thèmes du corpus, chacun par le mot-clé qui ne se lit que dans ses exercices et sections. */
export const KEYS = {
  rc: /circuit RC/,
  resist: /résistivité/,
  cap: /condensateur plan/,
  biot: /Biot-Savart/,
  part: /particule chargée/,
  cond: /conducteur en équilibre/,
  ordre: /ordre de grandeur/,
  gaussS: /symétrie sphérique/,
  gaussC: /symétrie cylindrique/,
};
export type Theme = keyof typeof KEYS;

export type Notion = { label: string; themes: Theme[]; method?: string; category?: string; description?: string; exo_type?: string };

/** Réponse A : huit notions. */
export const RESPONSE_A: Notion[] = [
  { label: "Circuits RC transitoires à interrupteurs et constante de temps", themes: ["rc"], method: "Loi des mailles, régime transitoire" },
  { label: "Résistivité variable et réseaux de résistances en régime continu", themes: ["resist"] },
  { label: "Condensateurs : géométrie, diélectrique et équilibre mécanique", themes: ["cap"], method: "" },
  { label: "Champ magnétique des courants et forces sur conducteurs", themes: ["biot"] },
  { label: "Particules chargées en champ magnétique et magnétisme de la matière", themes: ["part"] },
  { label: "Potentiel, énergie et conducteurs : projectiles chargés", themes: ["cond"] },
  { label: "Ordres de grandeur et estimations numériques en électrostatique", themes: ["ordre"] },
  { label: "Théorème de Gauss et distributions symétriques", themes: ["gaussS", "gaussC"] },
];

/** Réponse B : les mêmes thèmes, autrement nommés et découpés (réunion de cond + ordre, Gauss en deux). */
export const RESPONSE_B: Notion[] = [
  { label: "Circuits RC : charge, décharge et énergie stockée", themes: ["rc"], method: "", description: "" },
  { label: "Résistance, résistivité non uniforme et circuits DC", themes: ["resist"], exo_type: "" },
  { label: "Condensateurs, diélectriques et force électrostatique sur les plaques", themes: ["cap"] },
  { label: "Sources de champ magnétique : Ampère et Biot-Savart", themes: ["biot"] },
  // Aucun mot en commun avec la notion A du même thème : seules les preuves les rapprochent.
  { label: "Mouvement d'une charge dans E et B, cyclotron", themes: ["part"] },
  { label: "Conducteurs en équilibre électrostatique et ordres de grandeur", themes: ["cond", "ordre"] },
  { label: "Flux électrique : cas de la sphère", themes: ["gaussS"], category: "" },
  { label: "Flux électrique : cas du cylindre infini", themes: ["gaussC"], category: "" },
];

let response: Notion[] = RESPONSE_A;
const prompts: string[] = [];

/** Les segments d'un bloc du prompt, chacun sous son repère (« [S2] », « [S2.3] », « [P1.2] », « [A1-E3 · 10 pts] »). */
function segments(block: string, re: RegExp): { mark: string; text: string }[] {
  const marks = [...block.matchAll(re)];
  return marks.map((m, k) => ({ mark: m[1], text: block.slice(m.index, marks[k + 1]?.index ?? block.length) }));
}

function blueprint(prompt: string): string {
  const at = (s: string) => prompt.indexOf(s);
  const annales = prompt.slice(at("EXERCICES DES VRAIS FINALS"), at("SÉRIES D'EXERCICES"));
  const program = prompt.slice(at("SÉRIES D'EXERCICES"), at("═══ TYPES QUE"));
  const exos = segments(annales, /\[(A\d+-E\d+)[^\]]*\]/g);
  const supports = segments(program, /\[([SP]\d+(?:\.\d+)?)\]/g);
  const hit = (n: Notion, text: string) => n.themes.some((t) => KEYS[t].test(text));
  const topics = response.map((n) => ({
    label: n.label, method: n.method ?? n.label, category: n.category ?? "Électromagnétisme", source: "final",
    exo_type: n.exo_type ?? "calcul guidé", description: n.description ?? "", trap: "",
    exam_weight: 12, exam_count: 1,
    exercises: exos.filter((e) => hit(n, e.text)).map((e) => e.mark),
    // Repères recopiés comme le modèle le fait : avec ou sans crochets.
    supports: supports.filter((s) => hit(n, s.text)).map((s, k) => (k % 2 ? `[${s.mark}]` : s.mark)),
  }));
  return JSON.stringify({ topics });
}

/** Faux fournisseur compatible OpenAI : la carte d'examen par la réponse courante, le reste « {} ». */
export async function startFakeModel(): Promise<{ prompts: string[]; respond: (r: Notion[]) => void; close: () => void }> {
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
  return { prompts, respond: (r) => { response = r; }, close: () => server.close() };
}

export const FAKE_MODEL_ENV = ["LLM_PROVIDER", "LLM_API_KEY", "LLM_MAX_RETRIES", "LLM_BASE_URL"];

const fig = (shape: string, caption: string) => `\\begin{center}\\begin{tikzpicture}\\draw (0,0) ${shape};\\end{tikzpicture}\\\\ Figure : ${caption}\\end{center}`;
const subq = (items: string[]) => `\\subq{\\begin{enumerate}[label=\\alph*)]${items.map((i) => `\\item ${i}`).join(" ")}\\end{enumerate}}`;
const pad = (n: number, seed: string) => {
  let s = "";
  for (let k = 0; s.length < n; k++) s += `${seed} : on écrit l'équation ${k}, on isole l'inconnue et on vérifie les unités. `;
  return s.slice(0, n);
};

let courseN = 0;
/** Un cours neuf, corpus ingéré. */
export async function createCourse(): Promise<string> {
  delete process.env.CORTEX_USER;
  const { ensureCoursesLoaded, reloadCourses } = await import("../../lib/courses");
  await ensureCoursesLoaded();
  const { buildCourseRow } = await import("../../lib/course-create");
  const { insertCourse } = await import("../../db/courses-store");
  const row = buildCourseRow({ name: `Électromagnétisme fictif ${++courseN}`, code: "FIC-114", university: "Université fictive", language: "fr" }, "owner");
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
    await add("final", "Examen final 2024", "exams/final-2024.pdf", 2024, [
      "Examen final 2024 — Physique générale : électromagnétisme",
      `Exercice 1 (10 points)\nOn ferme l'interrupteur d'un circuit RC à t = 0 ; \\og le condensateur est initialement déchargé \\fg. ${subq(["Établir l'équation de charge.", "Donner la constante de temps."])} \\rulelines{9} ${pad(400, "F24-1")}`,
      `Exercice 2 (10 points)\nUn fil rectiligne infini porte un courant I ; calculer le champ par la loi de Biot-Savart au point P. ${fig("circle (1.1)", "fil vu de dessus")} ${pad(400, "F24-2")}`,
      `Exercice 3 (10 points)\nUne boule de rayon R porte une charge uniforme : par symétrie sphérique, donner E(r) partout. \\rulelines{9} ${pad(400, "F24-3")}`,
      `Exercice 4 (10 points)\nUn conducteur en équilibre creux entoure une charge q ; où se trouvent les charges induites ? ${pad(400, "F24-4")}`,
    ].join("\n"));
    await add("final", "Examen final 2025", "exams/final-2025.pdf", 2025, [
      "Examen final 2025 — Physique générale : électromagnétisme",
      `Exercice 1 (8 points)\nUne particule chargée entre dans un champ B uniforme avec une vitesse v : rayon et période du mouvement. ${fig("circle (1.1)", "trajectoire circulaire")} ${pad(400, "F25-1")}`,
      `Exercice 2 (8 points)\nUn condensateur plan est à moitié rempli d'un diélectrique ; capacité et force entre les armatures. ${subq(["Capacité.", "Force."])} ${pad(400, "F25-2")}`,
      `Exercice 3 (6 points)\nDonner un ordre de grandeur de la charge d'un nuage d'orage, \\og à un facteur 10 près \\fg. \\rulelines{9} ${pad(400, "F25-3")}`,
      `Exercice 4 (8 points)\nUn câble coaxial infini : par symétrie cylindrique, donner le champ entre les deux conducteurs. ${pad(400, "F25-4")}`,
      `Exercice 5 (10 points)\nUn barreau dont la résistivité varie linéairement le long de l'axe : résistance totale. ${pad(400, "F25-5")}`,
    ].join("\n"));
    await add("serie", "Série 01 — Courant et circuits", "series/serie-01.pdf", null, [
      `Exercice 1\nDans le circuit RC de la figure, l'interrupteur bascule de A vers B à t = 0. ${fig("rectangle (2,1)", "circuit à deux positions")} ${pad(300, "S1-1")}`,
      `Exercice 2\nUn fil dont la résistivité dépend de la température : calculer la résistance. ${subq(["À 20 °C.", "À 80 °C."])} ${pad(300, "S1-2")}`,
      `Exercice 3\nUn condensateur plan dont on écarte les armatures à charge constante : travail fourni. \\rulelines{9} ${pad(300, "S1-3")}`,
    ].join("\n"));
    await add("serie", "Série 02 — Magnétostatique", "series/serie-02.pdf", null, [
      `Exercice 1\nUne spire circulaire de rayon a : champ sur l'axe par Biot-Savart. ${fig("circle (1.1)", "spire et axe")} ${pad(300, "S2-1")}`,
      `Exercice 2\nUne particule chargée dans des champs E et B croisés : condition de non-déviation. ${pad(300, "S2-2")}`,
      `Exercice 3\nUn conducteur en équilibre sphérique relié à la terre : charge et potentiel. ${pad(300, "S2-3")}`,
    ].join("\n"));
    await add("serie", "Série 03 — Théorème de Gauss", "series/serie-03.pdf", null, [
      `Exercice 1\nEstimer un ordre de grandeur du champ à la surface de la Terre. \\rulelines{9} ${pad(300, "S3-1")}`,
      `Exercice 2\nUne coquille chargée : par symétrie sphérique, champ et potentiel. ${subq(["r < R.", "r > R."])} ${pad(300, "S3-2")}`,
      `Exercice 3\nUn fil infini chargé : par symétrie cylindrique, champ à la distance r. ${fig("circle (1.1)", "cylindre de Gauss")} ${pad(300, "S3-3")}`,
    ].join("\n"));
    await add("course_pdf", "Chapitre 3 — Électrostatique des conducteurs", "cours/chapitre-3.pdf", null, [
      "Chapitre 3 — Électrostatique des conducteurs",
      "3.1 Conducteurs",
      `Un conducteur en équilibre a un champ nul à l'intérieur. ${pad(1200, "Section 3.1")}`,
      "3.2 Flux et symétries",
      `Par symétrie sphérique on choisit une sphère de Gauss. ${pad(1200, "Section 3.2")}`,
    ].join("\n"));
  });
  return row.id;
}

export type TopicRow = { id: number; label: string; exam_count: number; exam_weight: number; attempts: number; score: number | null; supports: string | null };

/** Une préparation comme le job « prepare » (index vide → analyse résumée), avec la réponse donnée du faux modèle. */
export async function prepare(course: string, r: Notion[], model: { prompts: string[]; respond: (r: Notion[]) => void }) {
  model.respond(r);
  const before = model.prompts.length;
  const steps: string[] = [];
  const { runWithCourse } = await import("../../db/client");
  const { rebuildBlueprintFromIndex } = await import("../../lib/program");
  const res = await runWithCourse(course, () => rebuildBlueprintFromIndex({ onStep: (s) => { steps.push(s); } }));
  const topics = await topicsOf(course);
  const blueprintCalls = model.prompts.slice(before).filter((p) => /CARTE D'EXAMEN/.test(p)).length;
  return { res, topics, steps, blueprintCalls };
}

/** Les notions du cours avec leur maîtrise. */
export async function topicsOf(course: string): Promise<TopicRow[]> {
  const { runWithCourse } = await import("../../db/client");
  const { q } = await import("../../db/q");
  const rows = await runWithCourse(course, () => q.all<{ id: number; label: string; exam_count: number | string; exam_weight: number | string; attempts: number | string | null; score: number | string | null; supports: string | null }>(
    `SELECT t.id AS id, t.label AS label, t.exam_count AS exam_count, t.exam_weight AS exam_weight, m.attempts AS attempts, m.score AS score, t.supports AS supports
       FROM topics t LEFT JOIN mastery m ON m.topic_id = t.id ORDER BY t.id`,
  ));
  return rows.map((r) => ({ id: Number(r.id), label: r.label, exam_count: Number(r.exam_count), exam_weight: Number(r.exam_weight), attempts: Number(r.attempts ?? 0), score: r.score == null ? null : Number(r.score), supports: r.supports }));
}

/** L'étudiant s'entraîne sur une notion (score 0-10), comme l'écran d'entraînement. */
export async function work(course: string, label: string, score: number): Promise<void> {
  const { runWithCourse } = await import("../../db/client");
  const { q } = await import("../../db/q");
  const { recordScore } = await import("../../lib/program");
  await runWithCourse(course, async () => {
    const row = await q.get<{ id: number }>(`SELECT id FROM topics WHERE label = ?`, label);
    if (!row) throw new Error(`notion introuvable : ${label}`);
    await recordScore(Number(row.id), score);
  });
}

/** Statut affiché de chaque notion (tableau de bord). */
export async function statuses(course: string): Promise<Map<string, string>> {
  const { runWithCourse } = await import("../../db/client");
  const { programOverview } = await import("../../lib/program");
  const ov = await runWithCourse(course, () => programOverview());
  return new Map(ov.topics.map((t) => [t.label, t.status]));
}

/** Les faiblesses « programme » : notion visée. */
export async function weaknessTopics(course: string): Promise<string[]> {
  const { runWithCourse } = await import("../../db/client");
  const { q } = await import("../../db/q");
  return runWithCourse(course, async () => {
    if (!(await q.columns("weaknesses")).length) return [];
    return (await q.all<{ topic: string }>(`SELECT topic AS topic FROM weaknesses ORDER BY id`)).map((r) => r.topic);
  });
}

/** La notion d'une réponse qui porte le thème donné (la première). */
export const labelOf = (r: Notion[], t: Theme) => r.find((n) => n.themes.includes(t))!.label;
