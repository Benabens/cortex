/**
 * Corpus et faux modèle des tests « ce qui tombe, des chiffres justes » (tests/ce-qui-tombe*.test.ts),
 * partagés entre SQLite et Postgres réel. Cours FICTIF (aucun vrai examen), enseignante du cours :
 * « Claire Martin ». Annales, chacune avec des pages lisibles (PDF + pages rendues en cache) :
 *
 * - « Final 2021 » (final-2021.pdf) : page de garde datée du 18.01.2022, « C. Martin » ; son corrigé à côté.
 * - « Final 2023 » en deux versions du même examen : final-2023-martin.pdf (le modèle ne lit aucun nom sur
 *   la page de garde : le prof vient du nom de fichier) et final-2023-durand.pdf (un exercice remplacé).
 * - « Final 2024 b » et « Final 2024 c » : deux examens DIFFÉRENTS le même jour (20.01.2024), « P. Durand ».
 * - « Examen blanc 2024 » : un blanc, qui reprend mot pour mot un exercice du Final 2021.
 * - Le « Final 2024 c » reprend mot pour mot un exercice du Final 2023.
 *
 * Le test pose CORTEX_DATA_DIR (et la base) avant le premier import.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

export const STOKES = "Vérifier le théorème de Stokes";
export const ODE = "EDO périodique par séries de Fourier";
export const LAPLACE = "Transformée de Laplace d'un signal";
export const PARAM = "Paramétrer une surface et sa normale";
export const COEFS = "Coefficients de Fourier d'un créneau";

/** Texte d'exercice propre à `seed` : des mots pseudo-aléatoires (deux exercices différents ne partagent presque rien). */
function exoText(seed: string, words = 70): string {
  let h = 2166136261;
  for (const ch of seed) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
  const syl = ["ra", "to", "mi", "ke", "lu", "sa", "po", "ni", "va", "de", "fo", "gu", "be", "zi", "cha", "pre"];
  const out: string[] = [];
  for (let i = 0; i < words; i++) {
    let w = "";
    for (let k = 0; k < 3; k++) { h = (Math.imul(h, 1103515245) + 12345) >>> 0; w += syl[(h >>> 16) % syl.length]; }
    out.push(w);
  }
  return out.join(" ");
}

type Exo = { type: string; points: number; page: number; text: string };
type Paper = {
  title: string; file: string; cover: string; exos: Exo[];
  /** Ce que le faux modèle lit sur la page de garde. */
  model: { exam_date: string | null; teachers: string[] };
  /** Indexé par le modèle (une seule version par épreuve). */
  indexed: boolean;
};

const ex = (type: string, points: number, page: number, seed: string): Exo => ({ type, points, page, text: `Exercice (${points} points)\n${exoText(seed)}` });
const RECYCLED_2023 = ex(COEFS, 6, 4, "coefs-recycle");
const ODE_2021 = ex(ODE, 10, 3, "ode-2021");

export const PAPERS: Paper[] = [
  {
    title: "Final 2021", file: "final-2021.pdf", indexed: true,
    cover: "Examen final d'analyse vectorielle\nLausanne, le 18.01.2022\nEnseignante : C. Martin\nDurée : 3 heures. Aucun document autorisé.",
    model: { exam_date: "2022-01-18", teachers: ["C. Martin"] },
    exos: [ex(STOKES, 10, 2, "stokes-2021"), ODE_2021],
  },
  {
    title: "Final 2023", file: "final-2023-martin.pdf", indexed: true,
    cover: "Examen final d'analyse vectorielle\nSession d'hiver 2023\nDurée : 3 heures. Aucun document autorisé.",
    model: { exam_date: null, teachers: [] },
    exos: [ex(STOKES, 8, 2, "stokes-2023"), ex(LAPLACE, 6, 3, "laplace-2023"), RECYCLED_2023],
  },
  {
    // Autre version du même examen : l'exercice 2 change, le reste est identique.
    title: "Final 2023 (version Durand)", file: "final-2023-durand.pdf", indexed: false,
    cover: "Examen final d'analyse vectorielle\nSession d'hiver 2023\nDurée : 3 heures. Aucun document autorisé.",
    model: { exam_date: null, teachers: ["P. Durand"] },
    exos: [ex(STOKES, 8, 2, "stokes-2023"), ex(PARAM, 6, 3, "param-2023-durand"), RECYCLED_2023],
  },
  {
    title: "Final 2024 b", file: "final-2024-b.pdf", indexed: true,
    cover: "Examen final d'analyse vectorielle, groupe B\n20.01.2024\nProf. P. Durand\nDurée : 3 heures. Aucun document autorisé.",
    model: { exam_date: "2024-01-20", teachers: ["P. Durand"] },
    exos: [ex(PARAM, 10, 2, "param-2024b"), ex(LAPLACE, 10, 3, "laplace-2024b")],
  },
  {
    title: "Final 2024 c", file: "final-2024-c.pdf", indexed: true,
    cover: "Examen final d'analyse vectorielle, groupe C\n20.01.2024\nProf. P. Durand\nDurée : 3 heures. Aucun document autorisé.",
    model: { exam_date: "2024-01-20", teachers: ["P. Durand"] },
    exos: [ex(STOKES, 5, 2, "stokes-2024c"), { ...RECYCLED_2023, page: 3 }, ex(ODE, 9, 4, "ode-2024c")],
  },
  {
    title: "Examen blanc 2024", file: "examen-blanc-2024.pdf", indexed: true,
    cover: "Examen blanc d'analyse vectorielle\nEntraînement, non noté",
    model: { exam_date: null, teachers: [] },
    exos: [ex(STOKES, 10, 2, "stokes-blanc"), { ...ODE_2021 }],
  },
];

/** Pages de texte d'une annale : page de garde, puis un exercice par page à sa page. */
function pagesOf(p: Paper): string[] {
  const n = Math.max(...p.exos.map((e) => e.page));
  return Array.from({ length: n }, (_, i) => (i === 0 ? p.cover : p.exos.filter((e) => e.page === i + 1).map((e) => e.text).join("\n")));
}

const calls: string[] = [];
export const modelCalls = () => [...calls];

/** Le faux modèle : indexation (par titre d'annale), regroupement (un type par libellé), plan et rattachement vides. */
export function answer(prompt: string): string {
  const exam = /Voici TOUTES les pages d'UN vrai examen : « ([^»]+) »/.exec(prompt);
  if (exam) {
    const paper = PAPERS.find((p) => p.title === exam[1].trim());
    calls.push(`index:${exam[1].trim()}`);
    if (!paper) return JSON.stringify({ exercises: [] });
    return JSON.stringify({
      exam_date: paper.model.exam_date, teachers: paper.model.teachers,
      exercises: paper.exos.map((e) => ({ page: e.page, topic: e.type, method: e.type, exo_type: "calcul", statement: e.text.slice(0, 80), points: e.points, mold: "formula_computation", figure_kind: null })),
    });
  }
  if (/libellés BRUTS/.test(prompt)) {
    calls.push("cluster");
    const labels = [...prompt.matchAll(/^ {2}- "(.+)" \(×\d+\)$/gm)].map((m) => m[1]);
    return JSON.stringify({ types: labels.map((l) => ({ label: l, members: [l], category: "Analyse", archetype: "", supports: [] })) });
  }
  if (/PAGES DE GARDE/.test(prompt)) { calls.push("plan"); return JSON.stringify({ chapters: [] }); }
  if (/NOTIONS À RATTACHER/.test(prompt)) { calls.push("map"); return JSON.stringify({ mapping: [] }); }
  calls.push("other");
  return "{}";
}

let courseN = 0;
/** Le cours fictif, ses annales (sources + une ligne de texte par page) et leurs pages rendues. */
export async function createCourse(): Promise<string> {
  const { buildCourseRow } = await import("../../lib/course-create");
  const { insertCourse } = await import("../../db/courses-store");
  const { reloadCourses, coursePaths } = await import("../../lib/courses");
  const row = buildCourseRow({ name: `Analyse vectorielle ${++courseN}`, code: "FIC-301", university: "Université fictive", language: "fr", teachers: ["Claire Martin"] }, "owner");
  await insertCourse(row);
  await reloadCourses();
  const { runWithCourse } = await import("../../db/client");
  const { q } = await import("../../db/q");
  const { pageCacheDirFor, pageBase } = await import("../../lib/page-cache");
  await runWithCourse(row.id, async () => {
    await q.ensureTable("sources");
    await q.ensureTable("items");
    const refs = coursePaths(row.id).refsDir;
    const cache = pageCacheDirFor(row.id);
    fs.mkdirSync(refs, { recursive: true });
    fs.mkdirSync(cache, { recursive: true });
    const add = async (title: string, file: string, year: number | null, pages: string[]) => {
      fs.writeFileSync(path.join(refs, file), "%PDF-1.4\n");
      for (let i = 1; i <= pages.length; i++) fs.writeFileSync(path.join(cache, `${pageBase(file)}-${i}.png`), Buffer.alloc(64));
      fs.writeFileSync(path.join(cache, `${pageBase(file)}.pages`), String(pages.length));
      const rel = `exams/${file}`;
      const sid = await q.insert(`INSERT INTO sources (type, title, path, year, recency_weight) VALUES (?,?,?,?,?)`, "final", title, rel, year, 1);
      for (const [i, text] of pages.entries()) {
        await q.insert(`INSERT INTO items (source_id, type, title, text, anchor) VALUES (?,?,?,?,?)`, sid, "exercise", `${title}, p. ${i + 1}`, text, `${rel}#page=${i + 1}`);
      }
    };
    for (const p of PAPERS) {
      const year = Number(/20\d\d/.exec(p.file)![0]);
      await add(p.title, p.file, year, pagesOf(p));
    }
    // Corrigé du Final 2021 : reprend chaque énoncé, puis sa solution.
    const a = PAPERS[0];
    await add("Final 2021 — corrigé", "final-2021-corrige.pdf", 2021, [a.cover, ...a.exos.map((e) => `${e.text}\nSolution : ${exoText(`sol-${e.text.length}`, 40)}`)]);
  });
  return row.id;
}

/** Prépare le cours comme le job « prepare » (chemin index), sans rien d'autre. */
export async function prepare(course: string): Promise<{ exams: number; exercises: number; calls: string[] }> {
  calls.length = 0;
  const { runWithCourse } = await import("../../db/client");
  const { rebuildBlueprintFromIndex } = await import("../../lib/program");
  const res = await runWithCourse(course, () => rebuildBlueprintFromIndex());
  return { exams: res.exams, exercises: res.exercises, calls: [...calls] };
}

/** get_study_plan du cours, tel que l'assistant le lit. */
export async function studyPlan(course: string): Promise<Record<string, unknown> & { topics: Array<Record<string, unknown>> }> {
  const { runWithCourse } = await import("../../db/client");
  const tool = (await import("../../lib/mcp/tools/get-study-plan")).default;
  const { getCourse } = await import("../../lib/courses");
  const ctx = { appOrigin: "https://cortex.test", inCourse: <T>(_: string | undefined, fn: (c: ReturnType<typeof getCourse>) => Promise<T>) => runWithCourse(course, () => fn(getCourse(course))) };
  return (tool.run as unknown as (i: unknown, c: unknown) => Promise<Record<string, unknown> & { topics: Array<Record<string, unknown>> }>)({ course }, ctx);
}

type Falls = import("../../lib/what-falls").WhatFalls;

/**
 * Les chiffres attendus sur ce corpus, lus par les trois consommateurs (page via programOverview,
 * get_study_plan, ce-qui-tombe.md) : 4 épreuves comptées (2 de Claire Martin), un blanc à part.
 */
export async function assertRightNumbers(course: string): Promise<void> {
  const res = await prepare(course);
  const c = res.calls;

  // Une indexation par épreuve (et par blanc) : ni la seconde version du Final 2023, ni le corrigé, aucun appel ajouté.
  const indexed = c.filter((x) => x.startsWith("index:")).map((x) => x.slice(6)).sort();
  assert.deepEqual(indexed, ["Examen blanc 2024", "Final 2021", "Final 2023", "Final 2024 b", "Final 2024 c"], `appels d'indexation : ${JSON.stringify(c)}`);
  assert.equal(c.filter((x) => x === "cluster").length, 1);
  assert.equal(res.exams, 5);

  const { runWithCourse } = await import("../../db/client");
  const { programOverview } = await import("../../lib/program");
  const falls: Falls = await runWithCourse(course, async () => (await programOverview()).falls);

  // Épreuves : une session par examen, année de la page de garde, versions et corrigé dans la même.
  const real = falls.sessions.filter((s) => !s.mock);
  assert.deepEqual(real.map((s) => s.year).sort(), [2022, 2023, 2024, 2024], `années : ${JSON.stringify(real.map((s) => [s.title, s.year]))}`);
  const s2021 = real.find((s) => s.title === "Final 2021")!;
  assert.equal(s2021.year, 2022, "« Final 2021 » est daté du 18.01.2022");
  assert.equal(s2021.date, "2022-01-18");
  assert.ok(s2021.solutionHref, "le corrigé est rattaché à son épreuve");
  assert.equal(s2021.mine, true, "« C. Martin » = Claire Martin (sans initiale)");
  const s2023 = real.find((s) => s.title === "Final 2023")!;
  assert.ok(s2023, `Final 2023 : ${JSON.stringify(real.map((s) => s.title))}`);
  assert.deepEqual([...s2023.versions].sort(), ["Final 2023", "Final 2023 (version Durand)"], "deux versions du même examen = une épreuve");
  assert.equal(s2023.mine, true, "prof lu dans le nom de fichier quand la page de garde n'en dit rien");
  const b = real.find((s) => s.title === "Final 2024 b")!, cc = real.find((s) => s.title === "Final 2024 c")!;
  assert.ok(b && cc && b.key !== cc.key, "deux examens différents le même jour restent deux épreuves");
  assert.equal(b.mine, false);
  assert.deepEqual(b.teachers, ["P. Durand"]);
  const mocks = falls.sessions.filter((s) => s.mock);
  assert.deepEqual(mocks.map((s) => s.title), ["Examen blanc 2024"], "le blanc est à part");
  assert.equal(mocks[0].mine, null, "aucun prof sur le blanc : inconnu, jamais deviné");
  assert.equal(falls.counted, 4);
  assert.equal(falls.myCounted, 2);
  assert.equal(falls.teacherKnown, true);

  // Par type : épreuves touchées (blanc hors comptes), chez mon prof, part des points, occurrences avec page.
  const by = (l: string) => { const t = falls.types.find((x) => x.label === l); assert.ok(t, `type ${l} : ${JSON.stringify(falls.types.map((x) => x.label))}`); return t; };
  const counts = Object.fromEntries([STOKES, ODE, LAPLACE, PARAM, COEFS].map((l) => [l, [by(l).exams, by(l).myExams]]));
  assert.deepEqual(counts, { [STOKES]: [3, 2], [ODE]: [2, 1], [LAPLACE]: [2, 1], [PARAM]: [1, 0], [COEFS]: [2, 1] });
  const stokes = by(STOKES);
  assert.deepEqual(stokes.occurrences.map((o) => o.page), [2, 2, 2]);
  assert.equal(stokes.mockOccurrences.length, 1, "l'occurrence du blanc est listée à part");
  const share = (key: string) => stokes.shares.find((s) => s.session === key)?.pct;
  assert.deepEqual([share(s2021.key), share(s2023.key), share(cc.key)], [50, 40, 25], "part des points de Stokes dans chaque épreuve");
  assert.ok(stokes.occurrences.every((o) => o.href && /#page=2/.test(o.href)), "chaque occurrence mène à sa page");

  // Exercices repris à l'identique (blanc compris), par le texte, sans modèle.
  const reps = falls.repeats.map((r) => r.occurrences.map((o) => `${falls.sessions.find((s) => s.key === o.session)?.title} p.${o.page}`).sort().join(" = ")).sort();
  assert.deepEqual(reps, ["Examen blanc 2024 p.3 = Final 2021 p.3", "Final 2023 p.4 = Final 2024 c p.3"]);

  // get_study_plan : mêmes chiffres.
  const plan = await studyPlan(course);
  const st = plan.topics.find((t) => t.label === STOKES)!;
  assert.equal(st.times_in_exams, 3, "Stokes : dans 3 épreuves (pas 3 exercices, pas le blanc)");
  assert.equal(st.times_in_my_teacher_exams, 2);
  assert.deepEqual(plan.exams, { counted: 4, my_teacher: 2, mock: 1 });
  assert.equal(plan.topics.find((t) => t.label === PARAM)!.times_in_my_teacher_exams, 0);

  // ce-qui-tombe.md : mêmes chiffres.
  const { writeWhatComesUp } = await import("../../lib/method/what-comes-up");
  const { readNote } = await import("../../lib/method/notes");
  const note = await runWithCourse(course, async () => { const p = await writeWhatComesUp(course, "2026-12-27"); assert.ok(p); return (await readNote(p!))!.content; });
  assert.match(note, new RegExp(`\\| ${STOKES} \\| 3/4 \\| 2/2 \\|`), note);
  assert.match(note, new RegExp(`\\| ${PARAM} \\| 1/4 \\| 0/2 \\|`));
  assert.match(note, /Final 2023 p\. 4 = Final 2024 c p\. 3/, "les exercices repris sont dans la note");
}
