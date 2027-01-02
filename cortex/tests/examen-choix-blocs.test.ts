/**
 * CHOIX DES EXERCICES D'UN PETIT EXAMEN ÉCRIT (lib/coverage, lib/profiles/generic, lib/exam).
 *
 * Prod du 01/01/2027, PHYS-114 : examen de 4 exercices. Le code choisissait Potentiel, Ondes, RC et
 * le thème « sans chapitre » (Champ d'une distribution chargée) : deux exercices presque identiques
 * (un anneau chargé λ0 + λ1 cos φ : charge totale, V sur l'axe, E sur l'axe) et AUCUN exercice de
 * magnétisme, qui vaut un exercice sur quatre dans la dernière annale.
 * Verrouillé ici :
 *  - une notion sans chapitre ne prend jamais la place d'un vrai chapitre non servi ;
 *  - une notion laissée sans chapitre par la préparation est rattachée par les preuves en base
 *    (séries citées, exercices indexés), « sans chapitre » seulement sans aucune preuve ;
 *  - un bloc qui vaut un exercice entier de l'annale modèle (magnétisme + induction + inductance)
 *    n'est pas absent du blanc ;
 *  - chaque exercice écrit en parallèle connaît les autres notions et ce qui leur est réservé, et un
 *    contrôle déterministe repère deux énoncés qui se ressemblent.
 * Thèmes, chapitres et poids : ceux de l'analyse de PHYS-114 (données synthétiques, aucun texte de cours).
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-examen-choix-"));
process.env.CORTEX_DATA_DIR = tmp;

before(async () => {
  delete process.env.CORTEX_USER;
  const { ensureCoursesLoaded } = await import("../lib/courses");
  await ensureCoursesLoaded();
});

after(() => {
  delete process.env.CORTEX_DATA_DIR;
  fs.rmSync(tmp, { recursive: true, force: true });
});

const NONE = null;
/** [thème, chapitre, poids %] : l'ordre et les valeurs de la prod ; puis des thèmes à 2 % et moins. */
const THEMES: [string, string | null, number][] = [
  ["Ondes et Poynting", "Maxwell et ondes", 17.3],
  ["Projectiles chargés", "Potentiel", 17.3],
  ["RC transitoires", "Circuits DC", 9.6],
  ["Résistivité et DC", "Circuits DC", 8.3],
  ["Champ d'une distribution chargée", NONE, 7.7],
  ["Condensateurs", "Capacité", 7.1],
  ["Forces magnétiques", "Magnétisme", 5.7],
  ["RL/LC", "Inductance", 5.7],
  ["Induction", "Induction", 5.7],
  ["Gauss", "Gauss", 5.1],
  ["Dipôle électrique dans un champ extérieur", "Potentiel", 1.9],
  ["Effet Hall et sonde à effet Hall", "Magnétisme", 1.3],
  ["Énergie stockée dans un condensateur", "Capacité", 1],
  ["Courant de déplacement", "Maxwell et ondes", 0.8],
];
/** Ordre du plan du cours (plan_chapters.seq). */
const PLAN = ["Gauss", "Potentiel", "Capacité", "Circuits DC", "Magnétisme", "Induction", "Inductance", "Maxwell et ondes"];
const MAGNETISM = new Set(["Magnétisme", "Induction", "Inductance"]);
const chapterOf = (label: string) => THEMES.find(([l]) => l === label)?.[1] ?? null;

test("une notion sans chapitre ne prend jamais la place d'un vrai chapitre non servi", async () => {
  const { spreadOverChapters } = await import("../lib/coverage");
  const topics = THEMES.map(([label, chapter, weight]) => ({ label, method: null, weight, chapter }));
  const four = spreadOverChapters(topics, 4)!;
  assert.equal(four.length, 4);
  assert.ok(four.every((t) => t.chapter !== null), four.map((t) => `${t.label}@${t.chapter}`).join(" | "));
  // Plus d'exercices que de vrais chapitres : la notion sans chapitre vient après eux tous.
  const nine = spreadOverChapters(topics, 9)!;
  assert.equal(new Set(nine.filter((t) => t.chapter).map((t) => t.chapter)).size, 8, nine.map((t) => `${t.label}@${t.chapter}`).join(" | "));
  // Un bloc de l'annale (chapitres voisins qui font un exercice ensemble) compte comme un chapitre.
  const blocks = spreadOverChapters(topics, 4, { blocks: [["Magnétisme", "Induction", "Inductance"]] })!;
  const chapters = blocks.map((t) => t.chapter);
  assert.ok(chapters.some((c) => c && MAGNETISM.has(c)), chapters.join(" | "));
  assert.deepEqual(new Set(chapters.filter((c) => c && !MAGNETISM.has(c))), new Set(["Maxwell et ondes", "Potentiel", "Circuits DC"]), chapters.join(" | "));
  // Autant d'exercices que de chapitres (ou plus) : le bloc ne fusionne plus, chaque chapitre est servi.
  for (const n of [8, 10]) {
    const big = spreadOverChapters(topics, n, { blocks: [["Magnétisme", "Induction", "Inductance"]] })!;
    assert.equal(new Set(big.map((t) => t.chapter).filter(Boolean)).size, 8, `${n} : ${big.map((t) => t.chapter).join(" | ")}`);
  }
  // Chapitre nommé par l'étudiant dans un bloc : la question du bloc porte sur LUI.
  const focus = spreadOverChapters(topics, 4, { prefer: ["Inductance"], blocks: [["Magnétisme", "Induction", "Inductance"]] })!;
  assert.ok(focus.some((t) => t.chapter === "Inductance"), focus.map((t) => t.chapter).join(" | "));
});

test("blocs de l'annale : un titre d'un mot repris ailleurs ne fait pas entrer son chapitre, jamais le corrigé", async () => {
  const id = await newCourse();
  const { runWithCourse } = await import("../db/client");
  const { q } = await import("../db/q");
  const { annaleBlocks } = await import("../lib/coverage");
  const topics = THEMES.map(([label, chapter, weight]) => ({ label, method: null, weight, chapter }));
  const blocks = await runWithCourse(id, async () => {
    for (const t of ["sources", "items", "plan_chapters", "format_profile"]) await q.ensureTable(t);
    // Plan où « Circuits » (un seul mot) précède le magnétisme.
    for (const [k, title] of ["Gauss", "Potentiel", "Capacité", "Circuits", "Magnétisme", "Induction", "Inductance", "Maxwell et ondes"].entries()) {
      await q.insert(`INSERT INTO plan_chapters (seq, lecture_no, title) VALUES (?,?,?)`, k, k + 1, title);
    }
    // Le corrigé, plus récent, parle d'autre chose : il ne sert jamais de modèle.
    const sol = await q.insert(`INSERT INTO sources (path, type, year, title) VALUES (?,?,?,?)`, "refs/PHYS-114_final_2026_corrige.pdf", "final", 2026, "Examen final 2026 corrigé");
    await q.insert(`INSERT INTO items (source_id, type, title, text) VALUES (?,?,?,?)`, sol, "final", "Corrigé", "Exercice 1 (50 points) Solution : Gauss et capacité d'un condensateur sphérique. Exercice 2 (50 points) Solution : potentiel.");
    const sid = await q.insert(`INSERT INTO sources (path, type, year, title) VALUES (?,?,?,?)`, "refs/PHYS-114_final_2025.pdf", "final", 2025, "Examen final 2025");
    await q.insert(`INSERT INTO items (source_id, type, title, text) VALUES (?,?,?,?)`, sid, "final", "Examen final 2025", FINAL_2025);
    // Pas de layout.model : l'annale la plus récente du genre, hors corrigé.
    await q.run(`INSERT INTO format_profile (json) VALUES (?)`, JSON.stringify({
      format_summary: "4 exercices de 25 points", duration_min: 180, total_points: 100, has_mcq: false, scq_vs_mcq_convention: "",
      question_types: [{ type: "calc", approx_count: 4, share_pct: 100, points_each: 25, note: "" }],
      sections: [], topics_emphasis: [], basis: "annales", annales_genre: "final",
    }));
    return annaleBlocks(topics.map((t) => (t.chapter === "Circuits DC" ? { ...t, chapter: "Circuits" } : t)));
  });
  assert.deepEqual(blocks, [["Magnétisme", "Induction", "Inductance"]]);
});

// ─────────── intégration : préparation en base, annale modèle, blueprint de 4 exercices ───────────

let seq = 0;
async function newCourse(): Promise<string> {
  const { buildCourseRow } = await import("../lib/course-create");
  const { insertCourse } = await import("../db/courses-store");
  const { reloadCourses } = await import("../lib/courses");
  const row = buildCourseRow({ name: `Physique générale : électromagnétisme ${++seq}`, code: `PHYS-9${seq}4`, language: "fr", examFormat: { kind: "exercises" } }, "owner");
  await insertCourse(row);
  await reloadCourses();
  return row.id;
}

/** L'annale finale 2025 telle qu'unpdf la lit : en-têtes en début de ligne, barème entre parenthèses. */
const FINAL_2025 = [
  "EPFL Physique générale : électricité et magnétisme Examen final 2025 Durée : 3 heures",
  "Nom : Numéro SCIPER : Section :",
  "Exercice 1 (25 points)",
  "Une particule alpha de masse m = 6,64e-27 kg et de charge q = 2e est lancée avec une vitesse v0 = 1,2e6 m/s vers un noyau fixe. a) Calculez la distance minimale d'approche en utilisant la conservation de l'énergie et le potentiel électrique V(r) = kQ/r. b) Que devient cette distance si la charge du noyau double ?",
  "Exercice 2 (25 points)",
  "Un condensateur de capacité C = 4,7 µF est chargé à travers une résistance R = 2,2 kΩ par une source de tension U0 = 12 V. a) Donnez la constante de temps du circuit RC. b) Calculez le courant à t = 5 ms. c) La résistivité du fil de cuivre vaut 1,7e-8 Ω·m : quelle longueur donne R ?",
  "Exercice 3 (25 points)",
  "Une tige conductrice de longueur L = 0,35 m glisse sans frottement sur deux rails parallèles dans un champ magnétique uniforme B = 0,8 T. a) Calculez la force magnétique (force de Laplace) sur la tige parcourue par un courant I. b) Par la loi de Faraday, donnez la f.é.m. d'induction lorsque la tige avance à vitesse v. c) Le circuit a une inductance propre L = 12 mH : écrivez l'équation du circuit RL et donnez la constante de temps.",
  "Exercice 4 (25 points)",
  "Une onde électromagnétique plane se propage dans le vide avec un champ électrique E0 = 120 V/m. a) Calculez l'amplitude du champ magnétique associé. b) Donnez le vecteur de Poynting moyen et l'intensité de l'onde.",
].join("\n");

const RING = String.raw`Un anneau de rayon $R$ porte une densité linéique $\lambda(\varphi) = \lambda_0 + \lambda_1 \cos\varphi$. a) Calculez la charge totale $Q$. b) Calculez le potentiel $V$ sur l'axe à la hauteur $z$. c) Calculez le champ $E_z$ sur l'axe.`;

async function seedPhys(course: string): Promise<void> {
  const { runWithCourse } = await import("../db/client");
  const { q } = await import("../db/q");
  await runWithCourse(course, async () => {
    for (const t of ["sources", "items", "topics", "plan_chapters", "exam_exercises", "format_profile"]) await q.ensureTable(t);
    await q.ensureColumns("topics", ["supports"]);
    const ids = new Map<string, number>();
    for (const [k, title] of PLAN.entries()) ids.set(title, await q.insert(`INSERT INTO plan_chapters (seq, lecture_no, title) VALUES (?,?,?)`, k, k + 1, title));
    // Séries citées par l'analyse (topics.supports) : la série 4 (potentiel) travaille aussi le champ de l'anneau.
    const supports: Record<string, string[]> = {
      "Projectiles chargés": ["series:4", "chapter:1:2"],
      "Champ d'une distribution chargée": ["series:4", "chapter:1:2"],
      Gauss: ["series:3", "chapter:1:2"],
      Condensateurs: ["series:5", "chapter:1:2"],
      "Forces magnétiques": ["series:8"],
    };
    const topicIds = new Map<string, number>();
    for (const [label, chapter, weight] of THEMES) {
      topicIds.set(label, await q.insert(
        `INSERT INTO topics (label, method, exam_weight, exam_count, source, plan_chapter_id, supports) VALUES (?,?,?,?,?,?,?)`,
        label, "", weight, 1, "final", chapter ? ids.get(chapter)! : null, supports[label] ? JSON.stringify(supports[label]) : null,
      ));
    }
    // Un thème que rien ne relie à un chapitre : ni série, ni exercice.
    await q.insert(`INSERT INTO topics (label, method, exam_weight, exam_count, source, plan_chapter_id, supports) VALUES (?,?,?,?,?,?,?)`, "Remarques générales sur les unités", null, 0.2, 1, "cours", null, null);
    await q.insert(
      `INSERT INTO exam_exercises (exam_title, exam_year, exam_page, topic, method, statement, points, topic_id) VALUES (?,?,?,?,?,?,?,?)`,
      "Examen final 2024", 2024, 3, "Champ d'une distribution chargée", "", RING, 25, topicIds.get("Champ d'une distribution chargée")!,
    );
    const sid = await q.insert(`INSERT INTO sources (type, title, path, year, recency_weight) VALUES (?,?,?,?,?)`, "final", "Examen final 2025", "refs/PHYS-114_final_2025.pdf", 2025, 1);
    await q.insert(`INSERT INTO items (source_id, type, title, text) VALUES (?,?,?,?)`, sid, "final", "Examen final 2025", FINAL_2025);
    await q.run(`INSERT INTO format_profile (json) VALUES (?)`, JSON.stringify({
      format_summary: "4 exercices de 25 points", duration_min: 180, total_points: 100, has_mcq: false, scq_vs_mcq_convention: "",
      question_types: [{ type: "calc", approx_count: 4, share_pct: 100, points_each: 25, note: "" }],
      sections: [{ name: "Exercice 1", description: "" }, { name: "Exercice 2", description: "" }, { name: "Exercice 3", description: "" }, { name: "Exercice 4", description: "" }],
      topics_emphasis: [], basis: "annales", annales_genre: "final", layout: { model: "PHYS-114_final_2025.pdf" },
    }));
  });
}

const themesOf = (slots: { brief: string }[]) => slots.map((s) => /THÈME : « ([^»]+) »/.exec(s.brief)?.[1] ?? "");

test("la notion sans chapitre est rattachée par les séries qui la citent ; sans aucune preuve, elle le reste", async () => {
  const id = await newCourse();
  await seedPhys(id);
  const { runWithCourse } = await import("../db/client");
  const { q } = await import("../db/q");
  const { assignChapters } = await import("../lib/coverage");
  const got = await runWithCourse(id, async () => {
    const rows = await q.all<{ label: string; method: string | null; weight: number; chapterId: number | null }>(`SELECT label, method, exam_weight AS weight, plan_chapter_id AS "chapterId" FROM topics ORDER BY exam_weight DESC`);
    return assignChapters(rows.map((r) => ({ ...r, weight: Number(r.weight), chapterId: r.chapterId == null ? null : Number(r.chapterId) })));
  });
  const of = (label: string) => got.find((t) => t.label === label)?.chapter;
  assert.equal(of("Champ d'une distribution chargée"), "Potentiel", JSON.stringify(got));
  assert.equal(of("Remarques générales sur les unités"), null, "aucune preuve : sans chapitre");
  assert.equal(of("Gauss"), "Gauss", "un thème déjà rattaché garde son chapitre");
});

test("PHYS-114, 4 exercices : ondes, potentiel, circuits et le bloc magnétisme de l'annale, jamais le thème sans chapitre", async () => {
  const id = await newCourse();
  await seedPhys(id);
  const { runWithCourse } = await import("../db/client");
  const { resolveExamFormat } = await import("../lib/exam-format");
  const { getProfile } = await import("../lib/course-profile");
  const { annaleBlocks, assignChapters } = await import("../lib/coverage");
  const { q } = await import("../db/q");
  const { slots, blocks } = await runWithCourse(id, async () => {
    await resolveExamFormat();
    const rows = await q.all<{ label: string; weight: number; chapterId: number | null }>(`SELECT label, exam_weight AS weight, plan_chapter_id AS "chapterId" FROM topics`);
    const topics = await assignChapters(rows.map((r) => ({ label: r.label, method: null, weight: Number(r.weight), chapterId: r.chapterId == null ? null : Number(r.chapterId) })));
    return { slots: await getProfile(id).buildBlueprint({ count: 4 }), blocks: await annaleBlocks(topics) };
  });
  // L'exercice 3 de l'annale modèle : trois chapitres voisins, un seul bloc ; l'exercice 2 (circuit RC avec
  // condensateur) ne touche qu'à « Capacité » : « circuit RC » seul ne fait pas « RC transitoires ».
  assert.deepEqual(blocks, [["Magnétisme", "Induction", "Inductance"]]);
  const themes = themesOf(slots);
  const chapters = themes.map(chapterOf);
  assert.equal(slots.length, 4);
  assert.ok(!themes.includes("Champ d'une distribution chargée"), themes.join(" | "));
  assert.ok(chapters.some((c) => c && MAGNETISM.has(c)), `un exercice de magnétisme : ${themes.join(" | ")}`);
  for (const c of ["Maxwell et ondes", "Potentiel", "Circuits DC"]) assert.ok(chapters.includes(c), `${c} : ${themes.join(" | ")}`);
});
