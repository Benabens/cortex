/**
 * EXAMEN SUR UN COURS INDEXÉ MAIS JAMAIS PRÉPARÉ (21/12/2026) — après `cortex push`, le cours a ses supports mais
 * aucune notion : l'examen prenait pour sujets les titres des supports, écartait les noms de fichiers avec « _ » et
 * répétait le seul qui restait (« 1a. Nombres », cinq fois). Ni le livre ni la feuille n'arrivaient au modèle.
 *
 * Ici, la vraie ingestion et un modèle simulé (serveur local, aucun appel payant) qui garde les prompts :
 *   1. chaque question composée, chaque QCM, chaque ouverte et chaque exercice reçoit un passage du cours ;
 *   2. ni annale, ni archive, ni consigne d'examen, ni nom de fichier comme sujet ;
 *   3. un cours préparé reçoit les mêmes prompts qu'avant (référence capturée avant le changement).
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { ingest } from "./helpers/ingest-course";
import { imagePdf, textPdf } from "./helpers/pdf";

const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "cortex-sans-preparation-")));
const ENV: Record<string, string> = {
  CORTEX_DATA_DIR: TMP, DB_DRIVER: "sqlite", LLM_PROVIDER: "openai-compatible", LLM_API_KEY: "test",
  LLM_MODEL_OPUS: "simule", LLM_MODEL_SONNET: "simule", LLM_MODEL_HAIKU: "simule", LLM_MAX_RETRIES: "0", QCM_FACTS: "1",
};
Object.assign(process.env, ENV);

const REFERENCE = path.join(process.cwd(), "tests", "fixtures", "prompts", "cours-prepare.json");
const BOOK = "Le protocole Zorvaline marque une ligne partagee en etat Quillon";
const SHEET = "Lire un registre Vesprine avant la bulle";
const SLIDES = "Un nombre en complement a deux garde son signe Orlandin";
/** Un exercice par page. */
const book = (pages: number) => imagePdf(Array.from({ length: pages }, (_, i) => ({ text: `Exercice ${i + 1}. ${BOOK} numero ${i + 1}.` })));
const FILES: Record<string, Buffer> = {
  "annales/PartieI/Final 2019.pdf": textPdf("Final 2019. Question 1. Decrire le pipeline Annalique."),
  "exam-info/Consignes.pdf": textPdf("Consignes Formalines : duree trois heures, une feuille autorisee."),
  "cours/Archive_2024_themes.pdf": textPdf("Themes anciens Perimane, retires du cours."),
  "series/Livre_exercices.pdf": book(24),
  "series/Feuille_ISA.pdf": textPdf(`Feuille ISA. Exercice 1. ${SHEET}.`),
  "cours/2025-2026/1a. Nombres.pdf": textPdf(`Cours 1a. ${SLIDES}.`),
};
/** Ce qui ne doit jamais servir de matière. */
const NEVER = /Annalique|Formalines|Perimane/;
/** Un nom de fichier du cours, tel que l'ingestion le garde comme titre. */
const FILE_NAME = /Livre_exercices|Feuille_ISA|1a\. Nombres/;

let llm: http.Server;
/** Ce que rend le modèle simulé à son n-ième appel ; rien d'utilisable par défaut, seuls les prompts comptent. */
let reply: (n: number) => unknown = () => ({});
const prompts: string[] = [];
/** Délai (ms) avant la réponse du modèle simulé, par prompt ; sert à fixer l'ordre des échecs dans un test, jamais à « attendre assez ». */
let delayOf: (prompt: string) => number = () => 0;

/** Un cours fictif avec ces fichiers, indexé par le vrai script ; `topics` : les notions d'un cours préparé. */
async function indexed(name: string, files: Record<string, Buffer>, topics: string[] = []): Promise<string> {
  delete process.env.CORTEX_USER;
  const { ensureCoursesLoaded, reloadCourses, coursePaths } = await import("../lib/courses");
  await ensureCoursesLoaded();
  const { buildCourseRow } = await import("../lib/course-create");
  const { insertCourse } = await import("../db/courses-store");
  const row = buildCourseRow({ name, code: name, language: "fr", examFormat: { kind: "composite", questionCount: 5 } }, "owner");
  await insertCourse(row);
  await reloadCourses();
  for (const [rel, data] of Object.entries(files)) {
    const file = path.join(coursePaths(row.id).contentRoot, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, data);
  }
  const r = ingest(row.id);
  assert.equal(r.status, 0, r.output);
  await inCourse(row.id, async () => {
    const { q } = await import("../db/q");
    await q.ensureTable("topics");
    for (const [i, label] of topics.entries()) await q.run(`INSERT INTO topics (label, method, exam_weight, exam_count) VALUES (?,?,?,?)`, label, null, 50 - i, 1);
  });
  return row.id;
}
async function inCourse<T>(id: string, fn: () => Promise<T>): Promise<T> {
  const { runWithCourse } = await import("../db/client");
  return runWithCourse(id, fn);
}

/** Les prompts d'un examen lancé sur le cours. */
async function promptsOf(course: string, kind: "composite" | "qcm" | "exercises"): Promise<string[]> {
  prompts.length = 0;
  await inCourse(course, async () => {
    if (kind === "qcm") {
      const { generateQcmExam } = await import("../lib/qcm");
      return generateQcmExam({ count: 5, openCount: 1 });
    }
    const { generateMockExam } = await import("../lib/mock-exam");
    return generateMockExam({ kind, count: kind === "composite" ? 5 : 4 });
  }).catch(() => {});
  // Un QCM dont tout échoue sait s'arrêter : les ouvertes encore à reprendre sont abandonnées (lib/qcm.ts, `abandoned`).
  // Que la 2e ronde d'une ouverte ait lieu dépend donc de qui échoue le premier, d'un QCM ou d'une ouverte, donc de la
  // charge de la machine : le MÊME prompt est alors posé une ou deux fois (CI cloud, 28/12). On compte les prompts distincts.
  return kind === "qcm" ? [...new Set(prompts)] : [...prompts];
}
/** Le premier essai de chaque question composée, dans l'ordre de l'examen. */
const blocksOf = (all: string[]) => [1, 2, 3, 4, 5].map((n) => all.find((p) => p.includes(`QUESTION ${n}/5`)) ?? "");
/** Ce que des prompts doivent au cours (sujets, extraits, matière), sans les règles ni les schémas, qui changent pour d'autres raisons ; avec le nombre de prompts. */
function courseParts(all: string[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const p of all) {
    const parts = [
      /THÈME : [\s\S]*?(?=\n\n\d+ à \d+ sous-questions\.)/, /EXTRAITS DU COURS — les faits[\s\S]*?(?=\nRéponds UNIQUEMENT)/,
      /=== (?:MATIÈRE|COURS|SÉRIES)[\s\S]*?<<<FIN/, /Couvre ces sujets[\s\S]*?(?=\n\n|$)/,
      /Les autres questions de l'examen portent sur : .*/, /Déjà posé dans ce cours[^\n]*(?:\n  · .*)*/, /[Ss]ujet ciblé : .*/,
    ].map((re) => re.exec(p)?.[0] ?? "");
    const themes = /═══ LES \d+ EXERCICES/.test(p) ? [...p.matchAll(/THÈME : « [^»]*»[^.]*\./g)].map((m) => m[0]) : [];
    const key = [...themes, ...parts].filter(Boolean).join("\n") || "(sans matière du cours)";
    out[key] = (out[key] ?? 0) + 1;
  }
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : 1)));
}

let bare = "";
let ready = "";

before(async () => {
  llm = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      const prompt = (JSON.parse(body) as { messages: { content: unknown }[] }).messages.map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content))).join("\n");
      prompts.push(prompt);
      const answer = JSON.stringify({ choices: [{ message: { content: JSON.stringify(reply(prompts.length)) }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1 } });
      setTimeout(() => { res.setHeader("content-type", "application/json"); res.end(answer); }, delayOf(prompt));
    });
  });
  await new Promise<void>((r) => llm.listen(0, "127.0.0.1", r));
  process.env.LLM_BASE_URL = `http://127.0.0.1:${(llm.address() as AddressInfo).port}/v1`;
  // Chargés d'avance : la phase des ouvertes d'un QCM ne doit pas démarrer après l'échec du QCM parce qu'un import tarde.
  await Promise.all([import("../lib/qcm"), import("../lib/architect"), import("../lib/mock-exam")]);
  bare = await indexed("SANS-1", FILES);
  ready = await indexed("PRET-1", FILES, ["Protocole Zorvaline", "Bulle Vesprine", "Signe Orlandin"]);
});

after(() => {
  llm?.closeAllConnections();
  llm?.close();
  for (const k of [...Object.keys(ENV), "LLM_BASE_URL"]) delete process.env[k];
  fs.rmSync(TMP, { recursive: true, force: true });
});

// La référence a été écrite par ce test AVANT le changement (CORTEX_ECRIRE_REFERENCE=1) : ne la réécrire que pour un
// changement voulu des prompts d'un cours préparé.
test("un cours préparé reçoit exactement les mêmes sujets et les mêmes extraits qu'avant", async () => {
  const got: Record<string, Record<string, number>> = {};
  for (const kind of ["composite", "qcm", "exercises"] as const) {
    got[kind] = courseParts(await promptsOf(ready, kind));
  }
  if (process.env.CORTEX_ECRIRE_REFERENCE === "1") fs.writeFileSync(REFERENCE, `${JSON.stringify(got, null, 1)}\n`);
  assert.deepEqual(got, JSON.parse(fs.readFileSync(REFERENCE, "utf8")));
});

/** Les extraits du cours d'un prompt (sans les consignes ni les sujets), et les supports du cours qu'on y lit. */
const extractsOf = (p: string) => [...p.matchAll(/^• \([^\n]*\) .*$/gm)].map((m) => m[0]);
const READ: Record<string, string> = { livre: BOOK, feuille: SHEET, cours: SLIDES };
const supportsIn = (text: string) => Object.keys(READ).filter((k) => text.includes(READ[k]));

test("questions composées, cours jamais préparé : chacune reçoit son passage du cours, et tous les supports servent", async () => {
  const all = await promptsOf(bare, "composite");
  const asked = blocksOf(all);
  const own = asked.map((p) => extractsOf(p).join("\n"));
  for (const [i, text] of own.entries()) assert.ok(supportsIn(text).length > 0, `question ${i + 1} sans passage du cours :\n${text || "(aucun extrait)"}`);
  assert.equal(new Set(own).size, 5, "cinq questions, cinq passages différents");
  assert.deepEqual([...new Set(own.flatMap(supportsIn))].sort(), ["cours", "feuille", "livre"], "aucun support oublié");
  for (const p of all) {
    assert.doesNotMatch(extractsOf(p).join("\n"), NEVER, "ni annale, ni consigne, ni archive");
    assert.doesNotMatch(/^THÈME : .*$/m.exec(p)?.[0] ?? "", FILE_NAME, "un nom de fichier n'est pas un sujet");
    assert.doesNotMatch(/AUTRES QUESTIONS DE CET EXAMEN[\s\S]*?\n\n/.exec(p)?.[0] ?? "", FILE_NAME);
  }
});

test("questions composées suivant les sections d'une annale : la section reste le sujet, avec un passage du cours et ce que sa recherche trouve", async () => {
  const { generateBlockExam } = await import("../lib/blocks");
  const sections = [{ name: "Partie A", description: "protocole Zorvaline" }, { name: "Partie B", description: "registre Vesprine" }, { name: "Partie C", description: "sujet jamais traite" }];
  prompts.length = 0;
  await inCourse(bare, () => generateBlockExam({ blockCount: 3, partsMin: 3, partsMax: 3, sections, totalPoints: null }, {})).catch(() => {});
  const asked = [1, 2, 3].map((n) => prompts.find((p) => p.includes(`QUESTION ${n}/3`)) ?? "");
  for (const [i, p] of asked.entries()) {
    assert.ok(p.includes(`THÈME : ${sections[i].name} — ${sections[i].description}`), `section ${i + 1} :\n${/^THÈME.*$/m.exec(p)?.[0]}`);
    const text = extractsOf(p).join("\n");
    assert.ok(supportsIn(text).length > 0, `section ${i + 1} sans passage du cours`);
    assert.doesNotMatch(text, NEVER);
    assert.ok(text.length < 9_000 + 1_000, `budget : ${text.length}`);
  }
  // La recherche d'une section décrite suffit ; l'extrait ne sert que si elle ne rend rien.
  assert.deepEqual(asked.map((p) => /^• \(Extrait \d+ · /m.test(p)), [false, false, true]);
  assert.ok(supportsIn(extractsOf(asked[1]).join("\n")).includes("feuille"));
  // Le modèle échoue partout : chaque section a eu sa reprise, pas seulement les deux premières.
  for (const s of sections) assert.ok(prompts.filter((p) => p.includes(`THÈME : ${s.name} — `)).length > prompts.length / 4, s.name);
});

/** Une question composée valable ; `n` la distingue des autres. */
const question = (n: number) => ({
  title: `Machine ${n}`, scenario: `Un atelier compare la machine ${n} et ses ${n + 3} unités.`,
  parts: [
    { kind: "scq", prompt: `Quel composant limite la machine ${n} ?`, code: "", options: ["La mémoire partagée", "Le banc de registres", "Le décodeur", "Le bus externe"], correct: 0, answer: "", criteria: [], points: 1, explanation: "Le cours le montre." },
    { kind: "short", prompt: `Expliquer en deux phrases le rôle de l'unité ${n}.`, code: "", options: [], correct: -1, answer: "Elle ordonne les accès.", criteria: [{ label: "Nomme les accès", points: 1 }, { label: "Dit l'ordre", points: 1 }], points: 2, explanation: "" },
    { kind: "scq", prompt: `Que devient la ligne écrite par l'unité ${n} ?`, code: "", options: ["Elle change d'état", "Elle est dupliquée", "Elle est ignorée", "Elle est compressée"], correct: 0, answer: "", criteria: [], points: 1, explanation: "Le cours le montre." },
  ],
});

test("questions composées : pas un appel de plus qu'un cours préparé", async () => {
  process.env.CORTEX_GEN_MODE = "light";
  reply = question;
  try {
    const count = async (id: string) => (await promptsOf(id, "composite")).length;
    assert.deepEqual([await count(ready), await count(bare)], [5, 5]);
  } finally {
    delete process.env.CORTEX_GEN_MODE;
    reply = () => ({});
  }
});

test("QCM et ouverte, cours jamais préparé : un passage par question, aucun nom de fichier comme sujet, pas un appel de plus", async () => {
  const all = await promptsOf(bare, "qcm");
  assert.ok(all.length <= (await promptsOf(ready, "qcm")).length, `${all.length} appels`);
  const batch = all.find((p) => p.includes("Couvre ces sujets"))!;
  const subjects = [...batch.matchAll(/^  \d+\) (.*)$/gm)].map((m) => m[1]).slice(0, 5);
  const passages = extractsOf(batch);
  const read = subjects.map((s) => {
    const label = /^Extrait \d+/.exec(s)?.[0];
    return passages.find((x) => label && x.startsWith(`• (${label} · `)) ?? "";
  });
  for (const [i, text] of read.entries()) assert.ok(supportsIn(text).length > 0, `sujet ${i + 1} (« ${subjects[i]} ») sans passage du cours`);
  assert.equal(new Set(read).size, 5, "cinq sujets, cinq passages");
  assert.deepEqual([...new Set(read.flatMap(supportsIn))].sort(), ["cours", "feuille", "livre"]);
  const open = all.filter((p) => p.includes("support entier") && !p.includes("Couvre ces sujets"));
  assert.ok(open.length > 0);
  for (const p of open) assert.ok(supportsIn(/=== COURS ===[\s\S]*?<<<FIN/.exec(p)?.[0] ?? "").length > 0, "l'ouverte lit son passage");
  for (const p of all) {
    assert.doesNotMatch(extractsOf(p).filter((x) => !x.includes("(Final 2019)")).join("\n"), NEVER);
    for (const l of p.split("\n").filter((x) => !x.startsWith("•"))) assert.doesNotMatch(l, FILE_NAME, "un nom de fichier n'est pas un sujet");
    assert.doesNotMatch(p, /portent sur : [^\n]*Extrait \d/, "« Extrait 3 » n'apprend rien aux autres lots");
  }
});

test("QCM et ouverte : les mêmes prompts, que le QCM ou l'ouverte échoue le premier", async () => {
  const batch = (p: string) => p.includes("Couvre ces sujets");
  const run = async (slow: (p: string) => boolean) => {
    delayOf = (p) => (slow(p) ? 150 : 0);
    try { return await promptsOf(ready, "qcm"); } finally { delayOf = () => 0; }
  };
  // Les lots du QCM répondent après les ouvertes : toutes leurs rondes ont lieu ; ou avant : le QCM échoue, les ouvertes s'arrêtent.
  const [openFirst, qcmFirst] = [await run(batch), await run((p) => !batch(p))];
  assert.ok(openFirst.length > 0 && qcmFirst.length > 0);
  assert.deepEqual([...openFirst].sort(), [...qcmFirst].sort());
});

test("exercices, cours jamais préparé : chaque sujet a son passage du cours dans la matière", async () => {
  const all = await promptsOf(bare, "exercises");
  assert.ok(all.length <= (await promptsOf(ready, "exercises")).length, `${all.length} appels`);
  const read = new Set<string>();
  for (const p of all) {
    const themes = [...p.matchAll(/THÈME : « ([^»]*) »/g)].map((m) => m[1]);
    assert.ok(themes.length > 0);
    for (const theme of themes) {
      assert.doesNotMatch(theme, FILE_NAME);
      const own = extractsOf(p).find((x) => x.startsWith(`• (${theme} · `)) ?? "";
      assert.ok(supportsIn(own).length > 0, `sujet « ${theme} » sans passage du cours`);
      read.add(own);
    }
    assert.doesNotMatch(extractsOf(p).filter((x) => !x.includes("(Final 2019)")).join("\n"), NEVER);
  }
  assert.ok(read.size >= 4, `${read.size} passages pour quatre sujets`);
});

test("« Extrait 2 » n'est jamais un titre affiché, traduit ou suivi d'un autre nom", async () => {
  const { fileNameTitles, isFileTitleLabel } = await import("../lib/source-scope");
  const titles = await inCourse(bare, () => fileNameTitles([{ label: "Extrait 1" }, { label: "Extrait 2" }]));
  for (const t of ["Extrait 2", "Excerpt 2", "extrait 1 — Caches", "Auszug 1: Cache"]) assert.equal(isFileTitleLabel(t, titles), true, t);
  for (const t of ["Caches", "Extrait de compte"]) assert.equal(isFileTitleLabel(t, titles), false, t);
  assert.equal(isFileTitleLabel("Extrait 1", await inCourse(ready, () => fileNameTitles())), false, "sans extraits, rien ne change");

  reply = () => ({ questions: [1, 2].map((n) => ({ category: "x", concept: n === 1 ? "Extrait 1 — Lignes partagées" : "Excerpt 2", statement_tex: `Énoncé ${n}.`, solution_tex: `Corrigé ${n}.`, points: 5 })) });
  try {
    await promptsOf(bare, "exercises");
    const concepts = await inCourse(bare, async () => (await import("../db/q")).q.all<{ concept: string }>(`SELECT concept FROM exam_questions`));
    assert.ok(concepts.length > 0);
    for (const { concept } of concepts) assert.ok(concept.trim() && !/^(extrait|excerpt)/i.test(concept), concept);
    assert.ok(concepts.some((c) => c.concept === "Lignes partagées"), JSON.stringify(concepts));
  } finally { reply = () => ({}); }
});

/** Un support long, d'un seul tenant : une phrase numérotée tous les 60 caractères environ. */
const LONG = Buffer.from(Array.from({ length: 700 }, (_, i) => `Phrase ${i + 1} du polycopie sur la memoire virtuelle et ses tables.`).join(" "));
const spansOf = (texts: string[]) => texts.map((t) => { const n = [...t.matchAll(/Phrase (\d+)/g)].map((m) => Number(m[1])); return [Math.min(...n), Math.max(...n)]; });

test("extraits : un long support donne des fenêtres pleines et disjointes, et l'examen suivant en lit d'autres", async () => {
  const id = await indexed("SANS-2", { "cours/poly_complet.md": LONG });
  const { courseExtracts } = await import("../lib/course-extracts");
  const extracts = () => inCourse(id, () => courseExtracts(5, 3_000));
  const first = await extracts();
  assert.deepEqual(first.map((x) => x.label), ["Extrait 1", "Extrait 2", "Extrait 3", "Extrait 4", "Extrait 5"]);
  for (const x of first) assert.ok(x.text.length > 2_800 && x.text.length <= 3_000, `${x.label} : ${x.text.length}`);
  const spans = spansOf(first.map((x) => x.text));
  for (let i = 1; i < 5; i++) assert.ok(spans[i][0] > spans[i - 1][1], `disjointes : ${JSON.stringify(spans)}`);
  await inCourse(id, async () => {
    const { q } = await import("../db/q");
    await q.run(`INSERT INTO exams (format_template, status) VALUES ('blocks', 'ready')`);
  });
  assert.notDeepEqual(spansOf((await extracts()).map((x) => x.text)), spans);
});

test("extraits : notions illisibles (panne de la base), aucun extrait plutôt qu'un cours préparé traité comme neuf", async () => {
  const { courseExtracts } = await import("../lib/course-extracts");
  const { q } = await import("../db/q");
  const get = q.get;
  q.get = (async (sql: string, ...args: never[]) => { if (/FROM topics/.test(sql)) throw new Error("connexion perdue"); return get.call(q, sql, ...args); }) as typeof q.get;
  try {
    assert.deepEqual(await inCourse(ready, () => courseExtracts(5, 1_000)), []);
  } finally { q.get = get; }
});

test("extraits : plus de supports que de questions, ils viennent de tout le cours ; aucun pour un cours préparé ou aux titres lisibles", async () => {
  const { courseExtracts } = await import("../lib/course-extracts");
  const many = await indexed("SANS-3", Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`series/Serie_${i + 1}.pdf`, textPdf(`Serie ${i + 1}. Exercice sur le theme numero ${i + 1} de la memoire.`)])));
  const src = (await inCourse(many, () => courseExtracts(4, 3_000))).map((x) => Number(/Serie_(\d+)/.exec(x.src)?.[1]));
  assert.equal(new Set(src).size, 4);
  assert.ok(Math.max(...src) - Math.min(...src) >= 6, `étalés : ${src}`);
  // Trois questions et leurs réserves : dès le premier examen elles sortent du début du cours, et six examens lisent tout.
  const seen = new Set<string>();
  for (let exam = 0; exam < 6; exam++) {
    const asked = (await inCourse(many, () => courseExtracts(5, 3_000))).slice(0, 3).map((x) => x.src.split(" · ")[1]);
    if (!exam) assert.ok(asked.some((t) => Number(/\d+/.exec(t)![0]) > 6), `début du cours seulement : ${asked}`);
    asked.forEach((t) => seen.add(t));
    await inCourse(many, async () => (await import("../db/q")).q.run(`INSERT INTO exams (format_template, status) VALUES ('blocks', 'ready')`));
  }
  assert.equal(seen.size, 12, `supports lus en six examens : ${[...seen]}`);

  assert.deepEqual(await inCourse(ready, () => courseExtracts(5, 3_000)), []);
  const named = await indexed("SANS-4", { "cours/poly_complet.md": LONG });
  await inCourse(named, async () => {
    const { q } = await import("../db/q");
    await q.run(`UPDATE sources SET title = 'Mémoire virtuelle'`);
    assert.deepEqual(await courseExtracts(5, 3_000), [], "un titre lisible que la recherche retrouve reste le sujet");
    await q.run(`UPDATE sources SET title = 'Notes perso'`);
    assert.equal((await courseExtracts(5, 3_000)).length, 5, "introuvable : ses passages quand même");
  });
});
