/**
 * IDENTIFIANTS STABLES DU CORPUS (chantier tentatives-ids, 23/12/2026) — scénario partagé par
 * tests/ingest-ids-stables.test.ts (SQLite) et tests/ingest-ids-stables-realpg.test.ts (vrai Postgres).
 *
 * Avant : chaque ingestion vidait `sources` et `items` puis réinsérait tout ; chaque document changeait
 * d'identifiant, et les tentatives, sauts et corrigés révélés de l'étudiant (exercise_attempts /
 * exercise_skips, rangés par identifiant de feuille), comme les passages liés à ses points faibles
 * (weaknesses.related_item_ids), pointaient dans le vide à chaque préparation ou ajout de document.
 *
 * Le test passe par les vraies portes : le script d'ingestion (sous-processus, comme le worker) et les
 * fonctions du tuteur (lib/method/exercises). Le test appelant pose la base (CORTEX_DATA_DIR, pilote).
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import type { test as nodeTest } from "node:test";
import { textPdf } from "./pdf";
import { ingest, newCourse } from "./ingest-course";

type TestFn = typeof nodeTest;

const SERIE_ALPHA = [
  "Série alpha : dérivées",
  "Exercice 1",
  "Calculer la dérivée de la fonction carré en un point quelconque.",
  "Exercice 2",
  "Calculer la dérivée du produit de deux fonctions dérivables.",
  "Exercice 3",
  "Calculer la dérivée de la composée de deux fonctions dérivables.",
].join("\n");
const CORRIGE_ALPHA = [
  "Corrigé de la série alpha",
  "Solution 1",
  "La dérivée vaut deux fois la variable.",
  "Solution 2",
  "On applique la règle de Leibniz sur le produit.",
  "Solution 3",
  "On applique la règle de la chaîne sur la composée.",
].join("\n");
const SERIE_BETA = [
  "Série beta : intégrales",
  "Exercice 1",
  "Intégrer la fonction identité sur l'intervalle unité.",
  "Exercice 2",
  "Intégrer la fonction exponentielle sur l'intervalle unité.",
].join("\n");
const SERIE_AAA = [
  "Série aaa : rappels",
  "Exercice 1",
  "Rappeler la définition de la limite d'une suite réelle.",
  "Exercice 2",
  "Rappeler la définition de la continuité en un point.",
].join("\n");

/** Un polycopié assez long pour être découpé en chapitres (lib/chapters : 10 000 caractères, 3 chapitres au moins). */
function polycopie(extra = ""): string {
  const filler = (topic: string) => Array.from({ length: 40 }, (_, i) => `Paragraphe ${i + 1} sur ${topic} : une propriété du cours et sa démonstration détaillée.`).join("\n");
  return [
    "Chapitre 1 : Les suites", filler("les suites"),
    "Chapitre 2 : Les séries", filler("les séries"),
    "Chapitre 3 : Les fonctions continues", filler("les fonctions continues"),
    "Chapitre 4 : La dérivation", filler("la dérivation"), extra,
  ].join("\n");
}

async function inCourse<T>(course: string, fn: () => Promise<T>): Promise<T> {
  const { runWithCourse } = await import("../../db/client");
  return runWithCourse(course, fn);
}

const ex = () => import("../../lib/method/exercises");

function ingestOk(course: string, env: Record<string, string> = {}): void {
  const r = ingest(course, env);
  assert.equal(r.status, 0, r.output);
}

async function sheetId(course: string, name: string): Promise<number> {
  const { sheetOf } = await ex();
  return inCourse(course, async () => (await sheetOf(name)).sheet.id);
}

/** Ce que l'étudiant voit de ses exercices sur une feuille : statut et genres de tentatives, par numéro. */
async function studentState(course: string, name: string, numbers: number[]): Promise<Record<number, { status: string; kinds: string[] }>> {
  const { sheetOf, exerciseStatus, attemptsOf } = await ex();
  return inCourse(course, async () => {
    const { sheet } = await sheetOf(name);
    const out: Record<number, { status: string; kinds: string[] }> = {};
    for (const n of numbers) out[n] = { status: await exerciseStatus(sheet.id, n), kinds: (await attemptsOf(sheet.id, n)).map((a) => a.kind) };
    return out;
  });
}

/** Supports du cours : titre → identifiant. */
async function sourceIds(course: string): Promise<Map<string, number>> {
  const { q } = await import("../../db/q");
  const rows = await inCourse(course, () => q.all<{ id: number; title: string; path: string }>(`SELECT id, title, path FROM sources ORDER BY id`));
  return new Map(rows.map((r) => [`${r.path} | ${r.title}`, Number(r.id)]));
}

/** Passages du cours : ancre + titre → identifiant. */
async function itemIds(course: string): Promise<Map<string, number>> {
  const { q } = await import("../../db/q");
  const rows = await inCourse(course, () => q.all<{ id: number; anchor: string | null; title: string | null }>(`SELECT id, anchor, title FROM items ORDER BY id`));
  return new Map(rows.map((r) => [`${r.anchor} | ${r.title}`, Number(r.id)]));
}

async function countRows(course: string, table: string): Promise<number> {
  const { q } = await import("../../db/q");
  return inCourse(course, async () => {
    await q.ensureTable(table);
    return Number((await q.get<{ n: number }>(`SELECT count(*) AS n FROM ${table}`))?.n ?? 0);
  });
}

export function stableIdScenarios(test: TestFn, skip: string | false = false): void {
  test("tentative, saut et corrigé révélé restent sur la bonne feuille après un ajout et deux ré-ingestions", { skip }, async () => {
    const c = await newCourse("Lyrande analyse");
    const series = path.join(c.contentRoot, "series");
    fs.mkdirSync(series, { recursive: true });
    fs.writeFileSync(path.join(series, "serie-alpha.md"), SERIE_ALPHA);
    fs.writeFileSync(path.join(series, "serie-alpha-corrige.md"), CORRIGE_ALPHA);
    fs.writeFileSync(path.join(series, "serie-beta.md"), SERIE_BETA);
    fs.writeFileSync(path.join(c.contentRoot, "lectures", "derivees.md"), "La dérivée de la fonction carré est linéaire. La règle de la chaîne compose les dérivées.");
    ingestOk(c.id);

    const { recordAttempt, revealSolution, setExerciseSkipped } = await ex();
    const alpha = await sheetId(c.id, "serie-alpha");
    const beta = await sheetId(c.id, "serie-beta");
    await inCourse(c.id, async () => {
      await recordAttempt(alpha, 1, { kind: "attempt", answer: "2x" });
      await setExerciseSkipped("serie-alpha", 2, true);
      await recordAttempt(alpha, 3, { kind: "self", verdict: "wrong", answer: "je ne sais pas" });
      const shown = await revealSolution("serie-alpha", 3);
      assert.match(shown.solution, /chaîne/);
      await recordAttempt(beta, 2, { kind: "check", verdict: "correct", answer: "e - 1" });
    });
    const { createWeakness, getWeakness } = await import("../../lib/weaknesses");
    const weakness = await inCourse(c.id, () => createWeakness({ topic: "règle de la chaîne", description: "dérivée de la composée" }));
    const linked = async () => ((await inCourse(c.id, () => getWeakness(weakness)))?.related ?? []).map((r) => `${r.itemId} ${r.sourceTitle} ${r.title}`);
    const before = {
      alpha: await studentState(c.id, "serie-alpha", [1, 2, 3]),
      beta: await studentState(c.id, "serie-beta", [1, 2]),
      related: await linked(),
    };
    assert.deepEqual(before.alpha, {
      1: { status: "attempted", kinds: ["attempt"] },
      2: { status: "skipped", kinds: [] },
      3: { status: "attempted", kinds: ["self", "revealed"] },
    });
    assert.deepEqual(before.beta[2], { status: "attempted", kinds: ["check"] });
    assert.ok(before.related.length > 0, "la faiblesse est liée à des passages du cours");

    // Un document arrive (rangé AVANT les autres), puis la préparation est relancée deux fois.
    fs.writeFileSync(path.join(series, "serie-aaa.md"), SERIE_AAA);
    fs.writeFileSync(path.join(c.contentRoot, "lectures", "aaa-intro.md"), "Introduction au cours : suites, séries et dérivées.");
    ingestOk(c.id);
    ingestOk(c.id);

    assert.equal(await sheetId(c.id, "serie-alpha"), alpha, "la feuille garde son identifiant");
    assert.equal(await sheetId(c.id, "serie-beta"), beta);
    assert.deepEqual(await studentState(c.id, "serie-alpha", [1, 2, 3]), before.alpha);
    assert.deepEqual(await studentState(c.id, "serie-beta", [1, 2]), before.beta);
    assert.deepEqual(await studentState(c.id, "serie-aaa", [1, 2]), { 1: { status: "todo", kinds: [] }, 2: { status: "todo", kinds: [] } }, "la nouvelle feuille n'hérite de rien");
    assert.deepEqual(await linked(), before.related, "les passages liés au point faible sont les mêmes");
  });

  test("séries déclarées faites avant Cortex : la déclaration reste après un ajout de document et deux préparations", { skip }, async () => {
    const c = await newCourse("Lyrande déclarées");
    const series = path.join(c.contentRoot, "series");
    fs.mkdirSync(series, { recursive: true });
    fs.writeFileSync(path.join(series, "serie-alpha.md"), SERIE_ALPHA);
    fs.writeFileSync(path.join(series, "serie-beta.md"), SERIE_BETA);
    ingestOk(c.id);
    const { markSheetsDone, attemptsSummary, sheetsProgress } = await ex();
    const progress = () => inCourse(c.id, async () => {
      const att = await attemptsSummary();
      const p = await sheetsProgress(att.attempted, att.skipped, att.declared);
      return { total: p.total, done: p.done, declared: p.declared, next: p.next && { title: p.next.title, exercise: p.next.next_exercise } };
    });
    await inCourse(c.id, () => markSheetsDone([{ sheet: "serie-alpha" }, { sheet: "serie-beta", exercises: [1] }]));
    assert.deepEqual(await progress(), { total: 2, done: 1, declared: 1, next: { title: "serie-beta", exercise: 2 } });

    // Un document arrive (rangé AVANT les autres), puis la préparation est relancée deux fois.
    fs.writeFileSync(path.join(series, "serie-aaa.md"), SERIE_AAA);
    ingestOk(c.id);
    ingestOk(c.id);
    assert.deepEqual(await progress(), { total: 3, done: 1, declared: 1, next: { title: "serie-aaa", exercise: 1 } }, "alpha reste faite, beta garde son exercice 1 déclaré, la nouvelle série n'hérite de rien (et prend sa place dans l'ordre du cours, avant alpha : corpusOrderBy)");
    await inCourse(c.id, () => markSheetsDone([{ sheet: "serie-aaa" }]));
    assert.deepEqual(await progress(), { total: 3, done: 2, declared: 2, next: { title: "serie-beta", exercise: 2 } });
    await inCourse(c.id, () => markSheetsDone([{ sheet: "serie-alpha" }], true));
    assert.deepEqual(await progress(), { total: 3, done: 1, declared: 1, next: { title: "serie-alpha", exercise: 1 } }, "annulée : alpha est à faire");
  });

  test("polycopié découpé en chapitres : chaque chapitre et chaque passage garde son identifiant", { skip }, async () => {
    const c = await newCourse("Lyrande polycopié");
    const poly = path.join(c.contentRoot, "lectures", "poly.md");
    fs.writeFileSync(poly, polycopie());
    ingestOk(c.id);
    const sources = await sourceIds(c.id);
    const chapters = [...sources.keys()].filter((k) => k.startsWith("lectures/poly.md | "));
    assert.equal(chapters.length, 4, [...sources.keys()].join("\n"));
    const items = await itemIds(c.id);

    fs.writeFileSync(path.join(c.contentRoot, "lectures", "aaa.md"), "Un document ajouté avant le polycopié.");
    ingestOk(c.id);
    // Le polycopié corrigé par le prof : texte du dernier chapitre changé, même fichier.
    fs.writeFileSync(poly, polycopie("Ajout du prof : la dérivée d'une fonction réciproque."));
    ingestOk(c.id);

    const after = await sourceIds(c.id);
    for (const k of chapters) assert.equal(after.get(k), sources.get(k), `chapitre ${k}`);
    const afterItems = await itemIds(c.id);
    for (const [k, id] of items) assert.equal(afterItems.get(k), id, `passage ${k}`);
  });

  test("fichier remplacé au même chemin, puis retiré et remis : la feuille et ses tentatives restent ; les orphelines ne sont pas effacées", { skip }, async () => {
    const c = await newCourse("Lyrande remplacé");
    const series = path.join(c.contentRoot, "series");
    fs.mkdirSync(series, { recursive: true });
    fs.writeFileSync(path.join(series, "serie-alpha.md"), SERIE_ALPHA);
    fs.writeFileSync(path.join(series, "serie-beta.pdf"), textPdf("Exercice 1 Integrer la fonction identite sur l intervalle unite."));
    fs.writeFileSync(path.join(series, "serie-html.html"), `<html><head><title>Série en ligne, version 1</title></head><body><main>\n<h1>Série en ligne, version 1</h1>\n<p>Exercice 1</p>\n<p>Calculer la somme des entiers de un à cent.</p>\n<p>Exercice 2</p>\n<p>Calculer la somme des carrés de un à dix.</p></main></body></html>`);
    ingestOk(c.id);
    const { recordAttempt } = await ex();
    const alpha = await sheetId(c.id, "serie-alpha");
    const beta = await sheetId(c.id, "serie-beta");
    const web = await sheetId(c.id, "serie-html");
    await inCourse(c.id, async () => {
      await recordAttempt(alpha, 1, { kind: "attempt", answer: "2x" });
      await recordAttempt(beta, 1, { kind: "attempt", answer: "1/2" });
      await recordAttempt(web, 1, { kind: "attempt", answer: "5050" });
      // Une tentative déjà orpheline (ingestion d'avant le correctif) : elle n'est jamais effacée.
      await recordAttempt(987654, 1, { kind: "attempt", answer: "vieille" });
    });
    const attempts = await countRows(c.id, "exercise_attempts");

    // Remplacés : même chemin, contenu changé (un exercice de plus ; un PDF réimprimé).
    fs.writeFileSync(path.join(series, "serie-alpha.md"), `${SERIE_ALPHA}\nExercice 4\nCalculer la dérivée de la fonction inverse.`);
    fs.writeFileSync(path.join(series, "serie-beta.pdf"), textPdf("Exercice 1 Integrer la fonction identite sur le segment unite, version corrigee."));
    // Page enregistrée à nouveau : son titre (lu dans la page) a changé, le chemin non.
    fs.writeFileSync(path.join(series, "serie-html.html"), `<html><head><title>Série en ligne, version 2</title></head><body><main>\n<h1>Série en ligne, version 2</h1>\n<p>Exercice 1</p>\n<p>Calculer la somme des entiers de un à mille.</p>\n<p>Exercice 2</p>\n<p>Calculer la somme des cubes de un à dix.</p></main></body></html>`);
    ingestOk(c.id);
    assert.equal(await sheetId(c.id, "serie-alpha"), alpha);
    assert.equal(await sheetId(c.id, "serie-beta"), beta);
    assert.equal(await sheetId(c.id, "serie-html"), web, "un titre changé au même chemin garde l'identifiant");
    assert.deepEqual((await studentState(c.id, "serie-html", [1]))[1], { status: "attempted", kinds: ["attempt"] });
    assert.deepEqual((await studentState(c.id, "serie-alpha", [1, 4]))[1], { status: "attempted", kinds: ["attempt"] });
    assert.deepEqual((await studentState(c.id, "serie-beta", [1]))[1], { status: "attempted", kinds: ["attempt"] });

    // Retiré : la feuille sort du cours, ses tentatives restent en base.
    const saved = fs.readFileSync(path.join(series, "serie-alpha.md"));
    fs.rmSync(path.join(series, "serie-alpha.md"));
    ingestOk(c.id);
    await assert.rejects(sheetId(c.id, "serie-alpha"), /No exercise sheet/);
    assert.equal(await countRows(c.id, "exercise_attempts"), attempts, "aucune tentative effacée");

    // Remis : il reprend son identifiant, donc ses tentatives.
    fs.writeFileSync(path.join(series, "serie-alpha.md"), saved);
    ingestOk(c.id);
    ingestOk(c.id);
    assert.equal(await sheetId(c.id, "serie-alpha"), alpha, "le fichier remis reprend son identifiant");
    assert.deepEqual((await studentState(c.id, "serie-alpha", [1]))[1], { status: "attempted", kinds: ["attempt"] });
    assert.equal(await countRows(c.id, "exercise_attempts"), attempts);
  });

  test("original non conservé (compte gratuit) : la feuille gardée depuis l'index garde son identifiant", { skip }, async () => {
    const was = process.env.BILLING_ENABLED;
    process.env.BILLING_ENABLED = "1";
    try {
      const c = await newCourse("Lyrande gratuit");
      const series = path.join(c.contentRoot, "series");
      fs.mkdirSync(series, { recursive: true });
      const intake = await import("../../lib/originals/intake");
      await inCourse(c.id, () => intake.storeOriginal(c.id, series, "serie-gamma.pdf", textPdf("Exercice 1 Calculer la limite de la suite harmonique."), {}));
      ingestOk(c.id, { BILLING_ENABLED: "1" });
      assert.equal(fs.existsSync(path.join(series, "serie-gamma.pdf")), false, "l'original est resté sur l'ordinateur");
      const gamma = await sheetId(c.id, "serie-gamma");
      const { recordAttempt } = await ex();
      await inCourse(c.id, () => recordAttempt(gamma, 1, { kind: "attempt", answer: "elle diverge" }));

      await inCourse(c.id, () => intake.storeOriginal(c.id, series, "serie-delta.pdf", textPdf("Exercice 1 Calculer la limite de la suite geometrique."), {}));
      ingestOk(c.id, { BILLING_ENABLED: "1" });
      ingestOk(c.id, { BILLING_ENABLED: "1" });
      assert.equal(await sheetId(c.id, "serie-gamma"), gamma);
      assert.deepEqual((await studentState(c.id, "serie-gamma", [1]))[1], { status: "attempted", kinds: ["attempt"] });
    } finally {
      if (was === undefined) delete process.env.BILLING_ENABLED; else process.env.BILLING_ENABLED = was;
    }
  });

  test("une écriture du corpus qui échoue en route ne perd rien (transaction unique)", { skip }, async () => {
    const c = await newCourse("Lyrande coupure");
    const series = path.join(c.contentRoot, "series");
    fs.mkdirSync(series, { recursive: true });
    fs.writeFileSync(path.join(series, "serie-alpha.md"), SERIE_ALPHA);
    ingestOk(c.id);
    const alpha = await sheetId(c.id, "serie-alpha");
    const { recordAttempt } = await ex();
    await inCourse(c.id, () => recordAttempt(alpha, 1, { kind: "attempt", answer: "2x" }));
    const sources = await sourceIds(c.id);
    const items = await itemIds(c.id);

    const { syncCorpus } = await import("../../lib/corpus-sync");
    const { q } = await import("../../db/q");
    await assert.rejects(inCourse(c.id, () => q.tx(async () => {
      await syncCorpus([{ type: "serie", title: "serie-autre.md", path: "series/serie-autre.md", year: null, recencyWeight: 1, items: [{ type: "serie", lectureId: null, title: "autre", text: "Exercice 1\nAutre chose.", anchor: "series/serie-autre.md" }] }]);
      throw new Error("coupure au milieu de l'écriture");
    })), /coupure/);

    assert.deepEqual(await sourceIds(c.id), sources, "le corpus d'avant est intact");
    assert.deepEqual(await itemIds(c.id), items);
    assert.equal(await sheetId(c.id, "serie-alpha"), alpha);
    assert.deepEqual((await studentState(c.id, "serie-alpha", [1]))[1], { status: "attempted", kinds: ["attempt"] });
  });

  // Relecture finale de #103 : un id stable ne dit plus l'ordre d'arrivée. Une série ajoutée après
  // coup avait le plus grand id et passait en dernier partout où l'on triait par id.
  test("série ajoutée après coup : les séries restent dans l'ordre du cours et la prochaine est la première", { skip }, async () => {
    const c = await newCourse("Lyrande ordre");
    const series = path.join(c.contentRoot, "series");
    fs.mkdirSync(series, { recursive: true });
    const serie = (k: number) => [`Série ${k} : suites`, "Exercice 1", `Étudier la suite numéro ${k} et sa limite.`, "Exercice 2", `Montrer que la suite numéro ${k} est bornée.`].join("\n");
    fs.writeFileSync(path.join(series, "serie-02.md"), serie(2));
    fs.writeFileSync(path.join(series, "serie-03.md"), serie(3));
    ingestOk(c.id);
    fs.writeFileSync(path.join(series, "serie-01.md"), serie(1));
    ingestOk(c.id);

    const { listSheets, sheetsProgress } = await ex();
    const order = await inCourse(c.id, async () => (await listSheets()).map((s) => s.title));
    assert.deepEqual(order, ["serie-01", "serie-02", "serie-03"]);
    const next = await inCourse(c.id, () => sheetsProgress(new Map()));
    assert.equal(next.next?.title, "serie-01");
  });

  test("passage ajouté en tête d'un support : le texte du support se recolle dans l'ordre du document", { skip }, async () => {
    const c = await newCourse("Lyrande passages");
    const { ensureCorpusTables, syncCorpus } = await import("../../lib/corpus-sync");
    const { q } = await import("../../db/q");
    // Un passage par exercice, à ancre stable (section d'une page en ligne, page d'un PDF) : les passages
    // déjà là gardent leur identifiant, celui qui arrive en tête en prend un plus grand.
    const part = (n: number) => ({ type: "serie", lectureId: null, title: `Exercice ${n}`, text: `Exercice ${n}\nCalculer la somme numéro ${n} des entiers naturels.`, anchor: `series/serie-sections.html#exercice-${n}` });
    const write = (numbers: number[]) => inCourse(c.id, async () => {
      await ensureCorpusTables();
      await q.tx(() => syncCorpus([{ type: "serie", title: "serie-sections", path: "series/serie-sections.html", year: null, recencyWeight: 1, items: numbers.map(part) }]));
    });
    await write([2, 3]);
    await write([1, 2, 3]);
    const { sheetOf } = await ex();
    assert.deepEqual(await inCourse(c.id, async () => (await sheetOf("serie-sections")).exercises), [1, 2, 3]);
  });

  test("chapitre inséré au milieu d'un polycopié et support ajouté avant lui : le cours se relit dans l'ordre du document", { skip }, async () => {
    const c = await newCourse("Lyrande chapitres");
    const poly = path.join(c.contentRoot, "lectures", "poly.md");
    fs.writeFileSync(poly, polycopie());
    ingestOk(c.id);
    // Le prof insère un chapitre entre les séries et les fonctions continues (les suivants sont renumérotés).
    const filler = Array.from({ length: 40 }, (_, i) => `Paragraphe ${i + 1} sur les intégrales : une propriété du cours et sa démonstration.`).join("\n");
    fs.writeFileSync(poly, polycopie().replace("Chapitre 3 : Les fonctions continues", `Chapitre 3 : Les intégrales\n${filler}\nChapitre 4 : Les fonctions continues`).replace("Chapitre 4 : La dérivation", "Chapitre 5 : La dérivation"));
    // … et un autre polycopié, rangé avant lui, arrive avec la même préparation.
    const rappels = ["Chapitre 1 : Les nombres réels", "Chapitre 2 : Les inégalités", "Chapitre 3 : Les bornes"]
      .map((h) => [h, ...Array.from({ length: 60 }, (_, i) => `Paragraphe ${i + 1} des rappels (${h.slice(13)}) : une propriété et sa preuve détaillée.`)].join("\n")).join("\n");
    fs.writeFileSync(path.join(c.contentRoot, "lectures", "00-rappels.md"), rappels);
    ingestOk(c.id);

    const { assignChapters } = await import("../../lib/coverage");
    const chapters = await inCourse(c.id, async () => (await assignChapters([], { fillChapters: true })).map((t) => t.chapter));
    assert.deepEqual(chapters, [
      "00-rappels.md — Chapitre 1 : Les nombres réels",
      "00-rappels.md — Chapitre 2 : Les inégalités",
      "00-rappels.md — Chapitre 3 : Les bornes",
      "poly.md — Chapitre 1 : Les suites",
      "poly.md — Chapitre 2 : Les séries",
      "poly.md — Chapitre 3 : Les intégrales",
      "poly.md — Chapitre 4 : Les fonctions continues",
      "poly.md — Chapitre 5 : La dérivation",
    ]);
  });
}
