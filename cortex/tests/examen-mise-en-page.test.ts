/**
 * EXAMEN ÉCRIT : LA MISE EN PAGE ET LE BARÈME SUIVENT VRAIMENT LA DERNIÈRE ANNALE (01/01/2027).
 * Un examen de prod, regardé page par page (PHYS-114 n'était que l'exemple ; les règles valent pour
 * tous les cours, langues et universités) :
 *  A. des lignes de réponse partout, l'annale n'en ayant pas : selon la version de poppler, « a) » et
 *     son énoncé sont une ligne ou deux ; d'une seule, les a) b) c) passaient d'abord pour des
 *     options de QCM, et la règle « rien à remplir » lisait ce premier passage → « lines » ;
 *  B. « a) » seul sur sa ligne puis « a) b) c) » (liste a) b) c) dans une sous-question a)) ;
 *  C. 4 × 45 = 180 points et 20 pages pour une annale de 4 × 25 = 100 points et 4 pages ;
 *  D. « \og … \fg » imprimé « ń … ż » (« » en UTF-8 sous la police T1) ;
 *  E. « Indications : » collé à son paragraphe quand l'énoncé est sur une seule ligne ;
 *  F. de bout en bout : un contenu écrit comme le modèle l'écrit vraiment (énoncé sur une ligne,
 *     légende dans le center, enumerate dans un \subq, circle (1.1), \og … \fg, \rulelines{9},
 *     noms longs, champs vides), compilé, relu en texte et en image.
 * Annales FICTIVES (tests/fixtures/annales/derniere), aucun contenu de cours réel, aucun appel au
 * modèle (lots déterministes). Les tests qui compilent ou lisent un PDF sont sautés sans tectonic
 * ni poppler, comme les autres tests de la mise en page.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-examen-mise-en-page-"));
process.env.CORTEX_DATA_DIR = tmp;
process.env.CORTEX_TEST_STUB_BATCH = "1";
process.env.MAX_COURSES_CREATED_PER_HOUR = "unlimited";

before(async () => {
  delete process.env.CORTEX_USER;
  const { ensureCoursesLoaded } = await import("../lib/courses");
  await ensureCoursesLoaded();
});

after(() => {
  for (const k of ["CORTEX_DATA_DIR", "CORTEX_TEST_STUB_BATCH", "MAX_COURSES_CREATED_PER_HOUR"]) delete process.env[k];
  fs.rmSync(tmp, { recursive: true, force: true });
});

const ANNALE = path.join(__dirname, "fixtures", "annales", "derniere", "xyz-final-2025.pdf");
const poppler = !spawnSync("pdftotext", ["-v"]).error && !spawnSync("pdftoppm", ["-v"]).error;
const tectonic = !spawnSync("tectonic", ["--version"]).error;

type Pages = import("../lib/exam-layout-survey").Page[];
const sum = (xs: number[]) => xs.reduce((s, x) => s + x, 0);

/** Les pages d'un PDF, comme `pdftotext -bbox-layout` les donne ici. */
async function pagesOf(pdf: string): Promise<Pages> {
  const { parseBboxXhtml } = await import("../lib/exam-layout-survey");
  return parseBboxXhtml(spawnSync("pdftotext", ["-bbox-layout", pdf, "-"], { encoding: "utf8" }).stdout);
}

/**
 * Les mêmes pages découpées comme une autre version de poppler le fait : les morceaux d'une même
 * rangée réunis en une ligne (« a) » et son énoncé), sauf s'ils sont loin l'un de l'autre (une
 * figure à droite reste à part).
 */
function sameRow(pages: Pages): Pages {
  return pages.map((p) => {
    const out: Pages[number]["lines"] = [];
    for (const l of [...p.lines].sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0)) {
      const s = out.find((o) => Math.abs(o.y0 - l.y0) < 2.5 && Math.abs(o.y1 - l.y1) < 2.5 && l.x0 - o.x1 < 30);
      if (!s) { out.push({ ...l, words: [...l.words] }); continue; }
      s.words.push(...l.words);
      Object.assign(s, { x1: Math.max(s.x1, l.x1), text: s.words.map((w) => w.t).join(" ") });
    }
    return { ...p, lines: out };
  });
}

async function fontsOf(pdf: string): Promise<string[]> {
  const { parsePdffonts } = await import("../lib/exam-layout-survey");
  return parsePdffonts(spawnSync("pdffonts", [pdf], { encoding: "utf8" }).stdout);
}

// ─────────────────────────── A. espace de réponse ───────────────────────────

test("A : annale rédigée sans garde, sans ligne ni cadre : « none », quel que soit le découpage des lignes de poppler", async (t) => {
  if (!poppler) return t.skip("poppler absent");
  const { surveyPages } = await import("../lib/exam-layout-survey");
  const { rasterPages } = await import("../lib/exam-layout-raster");
  const pages = await pagesOf(ANNALE);
  const fonts = await fontsOf(ANNALE);
  const rasters = rasterPages(ANNALE, pages.length);
  for (const [name, ps] of [["deux lignes", pages], ["une ligne", sameRow(pages)]] as const) {
    const s = surveyPages(ps, fonts, rasters);
    assert.equal(s.answerSpace, "none", name);
    assert.equal(s.choices, undefined, `${name} : les a) b) c) sont des sous-questions, pas des options`);
    assert.equal(s.subq?.label, "a)", name);
    assert.equal(s.page?.cover, false, name);
    // Sans l'image des pages non plus : rien dans le texte ne montre une ligne à remplir.
    assert.equal(surveyPages(ps, fonts, []).answerSpace, "none", `${name}, sans image`);
  }
});

test("A : filets sous les titres, tableau, figure centrée et grands blancs de figure ne sont pas des lignes de réponse ; de vraies lignes en sont", async (t) => {
  if (!poppler || !tectonic) return t.skip("tectonic ou poppler absent");
  const { surveyAnnalePdfs } = await import("../lib/exam-layout-survey");
  const exercise = (n: number, drawing: string) => String.raw`\noindent\textbf{Exercice ${n} (25 points)}\par\vspace{3pt}\hrule\vspace{10pt}
Une barre homogène de longueur $L$ et de masse $m$ pivote autour d'une de ses extrémités, dans un plan vertical.
\begin{center}${drawing}\end{center}
\begin{center}\begin{tabular}{|l|c|c|}\hline Grandeur & Valeur & Unité \\\hline $L$ & 1,2 & m \\\hline $m$ & 3,4 & kg \\\hline\end{tabular}\end{center}
a) Donnez le moment d'inertie de la barre par rapport à son axe de rotation.
\par On écarte la barre d'un petit angle $\theta_0$ de sa position d'équilibre, puis on la lâche sans vitesse initiale.
\par b) Donnez la période des petites oscillations autour de la position d'équilibre.
\par On fixe maintenant une masse ponctuelle $m/2$ à l'extrémité libre de la barre.
\par c) Comparez avec la période d'un pendule simple de même longueur.
\clearpage`;
  const drawing = String.raw`\begin{tikzpicture}\draw[thick] (0,0) -- (8,0);\draw (4,0) -- (5,-2.5);\fill (4,0) circle (0.08);\end{tikzpicture}`;
  const doc = (body: string) => [String.raw`\documentclass[11pt,a4paper]{article}\usepackage[T1]{fontenc}\usepackage{lmodern}\usepackage{tikz}\usepackage[a4paper,margin=2cm,top=3cm]{geometry}\usepackage{fancyhdr}\pagestyle{fancy}\fancyhf{}\fancyhead[L]{\textbf{Mécanique fictive -- FIC 101}}\fancyhead[R]{\textbf{15 janvier 2025}}\fancyfoot[C]{\thepage}\begin{document}`, body, String.raw`\end{document}`].join("\n");
  const lines = String.raw`\par\noindent\rule{\linewidth}{0.3pt}\par\vspace{6.5mm}`.repeat(6);
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-filets-"));
  try {
    const compile = (name: string, body: string) => {
      fs.writeFileSync(path.join(out, `${name}.tex`), doc(body));
      return spawnSync("tectonic", ["-o", out, path.join(out, `${name}.tex`)], { encoding: "utf8", timeout: 300_000 }).status === 0;
    };
    if (!compile("sans-lignes", [1, 2, 3, 4].map((n) => exercise(n, drawing)).join("\n"))) return t.skip("tectonic n'a pas compilé (paquets hors du cache ?)");
    const bare = surveyAnnalePdfs([path.join(out, "sans-lignes.pdf")]);
    assert.equal(bare?.exercise?.rule, true, "le filet sous chaque titre est relevé");
    assert.equal(bare?.answerSpace, "none", "un filet par titre, un tableau, un axe de figure : aucune ligne de réponse");
    assert.deepEqual(bare?.structure, { points: [25, 25, 25, 25], subqs: [3, 3, 3, 3] }, "structure lue dans le PDF");
    if (!compile("avec-lignes", [1, 2, 3, 4].map((n) => exercise(n, drawing).replace(String.raw`\clearpage`, `${lines}\\clearpage`)).join("\n"))) return t.skip("tectonic n'a pas compilé");
    assert.equal(surveyAnnalePdfs([path.join(out, "avec-lignes.pdf")])?.answerSpace, "lines", "six traits réguliers : des lignes de réponse");
    // Un cadre vide dessiné sous chaque question : c'est là qu'on répond, ni « none » ni des lignes.
    const frame = String.raw`\par\noindent\fbox{\parbox[c][3.2cm]{\dimexpr\linewidth-2\fboxsep-2\fboxrule}{\mbox{}}}\par`;
    const framed = (n: number) => exercise(n, drawing).replace(/(\n(?:\\par )?[abc]\) [^\n]*)/g, `$1${frame}`).replace(/\\begin\{center\}\\begin\{tabular\}[\s\S]*?\\end\{center\}\n/, "");
    if (!compile("avec-cadres", [1, 2, 3, 4].map(framed).join("\n"))) return t.skip("tectonic n'a pas compilé");
    assert.equal(surveyAnnalePdfs([path.join(out, "avec-cadres.pdf")])?.answerSpace, "box", "des cadres vides sous les questions : des cadres de réponse");
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
});

test("A : espace de réponse « none » : lignes, « Réponses » et blanc seul ne laissent rien ; le défaut neutre ne change pas", async () => {
  const { NEUTRAL_LAYOUT, annaleLayout } = await import("../lib/exam-layout");
  const { layoutChrome } = await import("../lib/exam-layout-pdf");
  const { coverWords } = await import("../lib/exam-template");
  const { getCourse, DEFAULT_COURSE } = await import("../lib/courses");
  const none = layoutChrome(annaleLayout({ answerSpace: "none" }, "fr"), getCourse(DEFAULT_COURSE), coverWords("fr"));
  for (const macro of ["rulelines", "ansspace", "ansplain"]) assert.ok(none.includes(`\\renewcommand{\\${macro}}[1]{\\par\\smallskip}`), macro);
  const neutral = layoutChrome({ ...NEUTRAL_LAYOUT, source: "annale" }, getCourse(DEFAULT_COURSE), coverWords("fr"));
  assert.doesNotMatch(neutral, /\\renewcommand\{\\(?:rulelines|ansplain)\}/, "lignes par défaut : le préambule décide");
});

// ─────────────────────────── B. étiquettes ───────────────────────────

const SUBQ_A = { label: "a)" as const, title: false, points: false };

test("B : une liste a) b) dans une sous-question a) passe au niveau i), ii) et commence sur la ligne de l'étiquette", async () => {
  const { NEUTRAL_LAYOUT } = await import("../lib/exam-layout");
  const { layoutExercise } = await import("../lib/exam-layout-body");
  const layout = { ...NEUTRAL_LAYOUT, source: "annale" as const, subq: SUBQ_A };
  const st = String.raw`Un disque de rayon $R$ tourne. \subq{1.1}{Vitesse angulaire du disque}{8} \begin{enumerate}[label=\alph*)] \item Donnez $v$. \item Donnez $\omega$. \end{enumerate} \rulelines{9} \subq{1.2}{}{7} On lâche le disque. \begin{enumerate}[label=(\alph*), leftmargin=*] \item Calculez $E$. \end{enumerate}`;
  const { statement } = layoutExercise(layout, st, "", 1);
  assert.ok(statement.includes(String.raw`\subq{a)}{Vitesse angulaire du disque}{8} i)~Donnez $v$.` + "\n" + String.raw`\par\noindent\hangindent=3em\hangafter=0 ii)~Donnez $\omega$.\par`), statement);
  assert.ok(statement.includes(String.raw`On lâche le disque. \begin{enumerate}[label=\roman*), leftmargin=*]`), "texte avant la liste : la liste reste, au niveau suivant");
  assert.doesNotMatch(statement, /\\alph\*/);
  // Sous-question de style i) : la liste passe en a) ; numérotation « N.k » (le défaut) : rien ne change.
  const roman = layoutExercise({ ...layout, subq: { ...SUBQ_A, label: "i)" } }, String.raw`\subq{1.1}{T}{3} Soit $x$. \begin{enumerate}[label=\roman*)] \item A \end{enumerate}`, "", 1).statement;
  assert.match(roman, /\\begin\{enumerate\}\[label=\\alph\*\)\]/);
  assert.equal(layoutExercise({ ...NEUTRAL_LAYOUT, source: "annale" }, st, "", 1).statement, st, "défaut « N.k » : octet pour octet");
});

test("B : sous-questions avec titre : l'étiquette a sa ligne (son titre), la liste passe seulement au niveau suivant", async () => {
  const { subqLists } = await import("../lib/subq-lists");
  const st = String.raw`\subq{a)}{Vitesse}{8} \begin{enumerate}[label=\alph*)] \item Donnez $v$. \end{enumerate}`;
  assert.equal(subqLists(st, { ...SUBQ_A, title: true }), String.raw`\subq{a)}{Vitesse}{8} \begin{enumerate}[label=\roman*)] \item Donnez $v$. \end{enumerate}`);
  assert.equal(subqLists(String.raw`Avant. \begin{enumerate}[label=\alph*)] \item A \end{enumerate} \subq{a)}{}{2} B`, SUBQ_A), String.raw`Avant. \begin{enumerate}[label=\alph*)] \item A \end{enumerate} \subq{a)}{}{2} B`, "liste avant toute sous-question : inchangée");
  // Titre à accolades : la sous-question est reconnue, sa liste passe au niveau suivant.
  assert.equal(subqLists(String.raw`\subq{a)}{Rapport $\frac{a}{b}$}{8} \begin{enumerate}[label=\alph*)] \item A \end{enumerate}`, { ...SUBQ_A, title: true }), String.raw`\subq{a)}{Rapport $\frac{a}{b}$}{8} \begin{enumerate}[label=\roman*)] \item A \end{enumerate}`);
  // Une liste dans un élément : la liste de la sous-question garde son environnement (jamais « 1. » au premier niveau).
  const nested = String.raw`\subq{a)}{}{4} \begin{enumerate}\item A \begin{enumerate}\item B \end{enumerate}\end{enumerate}`;
  assert.equal(subqLists(nested, SUBQ_A), String.raw`\subq{a)}{}{4} \begin{enumerate}[label=\roman*)]\item A \begin{enumerate}\item B \end{enumerate}\end{enumerate}`);
});

test("B : la consigne de génération demande la structure de l'annale modèle (un seul niveau, énoncé intercalé, autant de questions) ; sans annale relevée, elle ne change pas", async () => {
  const { buildCourseRow } = await import("../lib/course-create");
  const { insertCourse } = await import("../db/courses-store");
  const { reloadCourses } = await import("../lib/courses");
  const { runWithCourse } = await import("../db/client");
  const { annaleShapeLines } = await import("../lib/profiles/generic");
  const { resolveExamFormat } = await import("../lib/exam-format");
  const row = buildCourseRow({ name: "Mécanique des milieux fictifs", code: "FIC-214", language: "fr" }, "owner-b");
  await insertCourse(row);
  await reloadCourses();
  assert.deepEqual(annaleShapeLines(row.id), [], "rien de relevé : consigne inchangée");
  await annaleProfile(row.id, { points: [25, 25, 25, 25], subqs: [3, 4, 3, 3] });
  await runWithCourse(row.id, () => resolveExamFormat());
  const lines = annaleShapeLines(row.id).join("\n");
  assert.match(lines, /UN SEUL niveau/);
  assert.match(lines, /JAMAIS de liste \\begin\{enumerate\} de sous-questions dans une \\subq/);
  assert.match(lines, /s'intercale entre les questions/);
  assert.match(lines, /\(3, 4, 3, 3\)/);
  // Les points de chaque exercice viennent du cadre de l'examen (nombre d'exercices demandé compris),
  // jamais d'une liste fixe de la consigne qui le contredirait.
  assert.match(lines, /Les points des \\subq d'un exercice font exactement les points de l'exercice/);
  assert.doesNotMatch(lines, /25, 25|100 au total|l'exercice k/);
  // Un format déclaré par l'étudiant l'emporte sur la longueur de l'annale : seul le niveau unique reste.
  const own = buildCourseRow({ name: "Mécanique des solides fictifs", code: "FIC-220", language: "fr", examFormat: { kind: "exercises", questionCount: 2 } }, "owner-b2");
  await insertCourse(own);
  await reloadCourses();
  await annaleProfile(own.id, { points: [25, 25, 25, 25], subqs: [3, 4, 3, 3] });
  await runWithCourse(own.id, () => resolveExamFormat());
  const declared = annaleShapeLines(own.id).join("\n");
  assert.match(declared, /UN SEUL niveau/);
  assert.doesNotMatch(declared, /\(3, 4, 3, 3\)|sous-questions que l'annale/);
  // Déclarer la même chose que l'annale (4 exercices, sa durée) ne fait pas perdre sa longueur ; une autre durée, si.
  for (const [code, durationMin, kept] of [["FIC-221", 180, true], ["FIC-222", 60, false]] as const) {
    const same = buildCourseRow({ name: `Mécanique déclarée ${code}`, code, language: "fr", examFormat: { kind: "exercises", questionCount: 4, durationMin } }, `owner-${code}`);
    await insertCourse(same);
    await reloadCourses();
    await annaleProfile(same.id, { points: [25, 25, 25, 25], subqs: [3, 4, 3, 3] });
    await runWithCourse(same.id, () => resolveExamFormat());
    assert.equal(/\(3, 4, 3, 3\)/.test(annaleShapeLines(same.id).join("\n")), kept, `${code} : ${durationMin} min`);
  }
});

// ─────────────────────────── C. barème et longueur ───────────────────────────

/** Une annale finale relevée (mise en page et structure lues dans son PDF), dont le texte ne dit aucun total. */
async function annaleProfile(course: string, structure: { points?: number[]; subqs?: number[] }, detected = 180, text = "Une barre homogène pivote. a) Donnez son moment d'inertie.") {
  const { runWithCourse } = await import("../db/client");
  const { q } = await import("../db/q");
  await runWithCourse(course, async () => {
    await q.ensureTable("sources");
    await q.ensureTable("items");
    const sid = await q.insert(`INSERT INTO sources (type, title, path, year, recency_weight) VALUES (?,?,?,?,?)`, "final", "FIC_2025_final_enonce.pdf", "refs/FIC_2025_final_enonce.pdf", 2025, 1);
    await q.insert(`INSERT INTO items (source_id, type, title, text) VALUES (?,?,?,?)`, sid, "exercise", "Exercice", text);
    await q.ensureTable("format_profile");
    await q.run(`INSERT INTO format_profile (json) VALUES (?)`, JSON.stringify({
      // Le total additionné par le modèle de la détection : jamais retenu.
      format_summary: "4 exercices rédigés", duration_min: 180, total_points: detected, has_mcq: false, scq_vs_mcq_convention: "",
      question_types: [{ type: "calc", approx_count: 4, share_pct: 100 }], sections: [], topics_emphasis: [], basis: "annales", annales_genre: "final",
      layout: { model: "FIC_2025_final_enonce.pdf", numbering: { prefix: "Exercice", style: "arabic" }, subq: { label: "a)", points: false, title: false }, page: { cover: false }, answerSpace: "none", structure },
    }));
  });
}

/** Un examen généré (lots déterministes) : points de chaque \examq, des \subq de chaque exercice, et de la base. */
async function generated(course: string, count?: number) {
  const { runWithCourse } = await import("../db/client");
  const { generateExamViaClaudeCode } = await import("../lib/exam");
  const { examsDir } = await import("../lib/paths");
  const { q } = await import("../db/q");
  return runWithCourse(course, async () => {
    const r = await generateExamViaClaudeCode({ ...(count ? { count } : {}), verify: false });
    const file = decodeURIComponent(r.url.replace(/^\/exam\//, "").replace(/\?.*$/, ""));
    const tex = fs.readFileSync(path.join(examsDir(), file.replace(/\.[a-z]+$/, ".tex")), "utf8").split(/^\\begin\{document\}/m)[1];
    const exercises = tex.split(/\\examq\{/).slice(1).map((chunk) => ({
      points: Number(/^\d+\}\{[^}]*\}\{(\d+)\}/.exec(chunk)![1]),
      subq: [...chunk.matchAll(/\\subq\{[^{}]*\}\{[^{}]*\}\{(\d+)\}/g)].map((m) => Number(m[1])).reduce((s, x) => s + x, 0),
    }));
    // La base garde l'énoncé de chaque exercice : les points de ses \subq.
    const base = (await q.all<{ statement_html: string }>(`SELECT statement_html FROM exam_questions WHERE exam_id = ? ORDER BY id`, r.id))
      .map((x) => sum([...x.statement_html.matchAll(/\\subq\{[^{}]*\}\{[^{}]*\}\{(\d+)\}/g)].map((m) => Number(m[1]))));
    return { exercises, base };
  });
}

test("C : le total et les points de chaque exercice sont ceux de l'annale modèle (4 × 25), pas le total du modèle (180) ; énoncé, base et sous-questions d'accord", async () => {
  const { buildCourseRow } = await import("../lib/course-create");
  const { insertCourse } = await import("../db/courses-store");
  const { reloadCourses } = await import("../lib/courses");
  const { runWithCourse } = await import("../db/client");
  const { readStoredProfile } = await import("../lib/exam-format");
  const { annaleExercisePoints } = await import("../lib/exam-points");
  const row = buildCourseRow({ name: "Thermodynamique des gaz fictifs", code: "FIC-215", language: "fr" }, "owner-c");
  await insertCourse(row);
  await reloadCourses();
  await annaleProfile(row.id, { points: [25, 25, 25, 25], subqs: [3, 4, 3, 3] });
  assert.equal((await runWithCourse(row.id, () => readStoredProfile()))?.total_points, 100);
  assert.deepEqual(await runWithCourse(row.id, () => annaleExercisePoints()), [25, 25, 25, 25]);
  const four = await generated(row.id, 4);
  assert.deepEqual(four.exercises.map((e) => e.points), [25, 25, 25, 25], "énoncé");
  assert.deepEqual(four.exercises.map((e) => e.subq), [25, 25, 25, 25], "sous-questions de l'énoncé");
  assert.deepEqual(four.base, [25, 25, 25, 25], "base");
  // Le nombre demandé par l'étudiant l'emporte ; le total reste celui de l'annale.
  const two = await generated(row.id, 2);
  assert.equal(two.exercises.length, 2);
  assert.equal(sum(two.exercises.map((e) => e.points)), 100);
  assert.deepEqual(two.exercises.map((e) => e.subq), two.exercises.map((e) => e.points));
});

test("C : un titre d'exercice sans points : aucun barème tiré de l'annale modèle (l'ancien chemin décide)", async () => {
  const { buildCourseRow } = await import("../lib/course-create");
  const { insertCourse } = await import("../db/courses-store");
  const { reloadCourses } = await import("../lib/courses");
  const { runWithCourse } = await import("../db/client");
  const { readStoredProfile } = await import("../lib/exam-format");
  const row = buildCourseRow({ name: "Optique fictive", code: "FIC-216", language: "fr" }, "owner-c2");
  await insertCourse(row);
  await reloadCourses();
  await annaleProfile(row.id, { subqs: [3, 4] });
  assert.equal((await runWithCourse(row.id, () => readStoredProfile()))?.total_points, 0, "ni structure chiffrée ni total imprimé : inconnu");
});

test("C : un total imprimé qui contredit la somme des titres (exercices au choix) l'emporte ; des points non entiers ne font pas de barème", async () => {
  const { buildCourseRow } = await import("../lib/course-create");
  const { insertCourse } = await import("../db/courses-store");
  const { reloadCourses } = await import("../lib/courses");
  const { runWithCourse } = await import("../db/client");
  const { readStoredProfile } = await import("../lib/exam-format");
  const { annaleExercisePoints } = await import("../lib/exam-points");
  const choice = buildCourseRow({ name: "Acoustique fictive", code: "FIC-218", language: "fr" }, "owner-c3");
  await insertCourse(choice);
  const halves = buildCourseRow({ name: "Électricité fictive", code: "FIC-219", language: "fr" }, "owner-c4");
  await insertCourse(halves);
  await reloadCourses();
  await annaleProfile(choice.id, { points: [20, 20, 20, 20], subqs: [3, 3, 3, 3] }, 180, "Exercice 1 (20 points)\nExercice 2 (20 points)\nExercice 3 (20 points)\nExercice 4 (20 points)\nTraitez trois exercices au choix sur quatre. Total : 60 points.");
  assert.notEqual((await runWithCourse(choice.id, () => readStoredProfile()))?.total_points, 80, "60 imprimés, pas les 80 des titres");
  assert.equal(await runWithCourse(choice.id, () => annaleExercisePoints()), null);
  await annaleProfile(halves.id, { points: [12.5, 12.5, 25, 50], subqs: [2, 2, 3, 4] });
  assert.equal((await runWithCourse(halves.id, () => readStoredProfile()))?.total_points, 0, "points non entiers : pas de total tiré des titres");
  assert.equal(await runWithCourse(halves.id, () => annaleExercisePoints()), null);
});

test("C : points des sous-questions ramenés à ceux de l'exercice ; une somme juste ou illisible ne change rien", async () => {
  const { alignSubqPoints, proportionalPoints } = await import("../lib/subq-points");
  assert.equal(alignSubqPoints(String.raw`\subq{1.1}{A}{15} x \subq{1.2}{B}{15} y \subq{1.3}{C}{15}`, 25), String.raw`\subq{1.1}{A}{9} x \subq{1.2}{B}{8} y \subq{1.3}{C}{8}`);
  const ok = String.raw`\subq{1.1}{A}{10} \subq{1.2}{B}{15}`;
  assert.equal(alignSubqPoints(ok, 25), ok);
  const braces = String.raw`\subq{1.1}{Vitesse $\frac{a}{b}$}{10} \subq{1.2}{B}{30}`;
  assert.equal(alignSubqPoints(braces, 25), String.raw`\subq{1.1}{Vitesse $\frac{a}{b}$}{7} \subq{1.2}{B}{18}`, "un titre à accolades compte comme un autre");
  const odd = String.raw`\subq{1.1}{Vitesse}{dix} \subq{1.2}{B}{30}`;
  assert.equal(alignSubqPoints(odd, 25), odd, "points illisibles : rien n'est touché");
  assert.deepEqual(proportionalPoints(25, [8, 7, 30]), [5, 4, 16]);
  assert.equal(sum(proportionalPoints(7, [1, 1, 1, 1, 1, 1, 1, 1])), 7);
});

test("C : structure de l'annale lue dans son PDF : points de chaque titre, sous-questions de chaque exercice", async (t) => {
  if (!poppler) return t.skip("poppler absent");
  const { surveyPages } = await import("../lib/exam-layout-survey");
  const pages = await pagesOf(ANNALE);
  for (const ps of [pages, sameRow(pages)]) assert.deepEqual(surveyPages(ps, await fontsOf(ANNALE)).structure, { points: [25, 20], subqs: [5, 4] });
});

// ─────────────────────────── D. guillemets ───────────────────────────

test("D : « » tapés et \\og … \\fg en macros sûres ; le code verbatim et un texte sans guillemet ne changent pas", async () => {
  const { safeGuillemets } = await import("../lib/exam-latex");
  assert.equal(safeGuillemets(String.raw`le \og seuil \fg{} et «~bord~» puis « coin »`), String.raw`le \guillemotleft{}~seuil~\guillemotright{} et \guillemotleft{}~bord~\guillemotright{} puis \guillemotleft{}~coin~\guillemotright{}`);
  const code = String.raw`\begin{lstlisting}
printf("« %s »", s);
\end{lstlisting} et \verb|«x»| puis «y»`;
  assert.equal(safeGuillemets(code), code.replace("«y»", String.raw`\guillemotleft{}~y~\guillemotright{}`));
  // \lstinline[options]{…} : son code reste tel quel, et le texte qui suit est bien traité.
  const inline = String.raw`\lstinline[language=C]{printf("«");} puis «y» \begin{enumerate}[label=a)] \item z \end{enumerate}`;
  assert.equal(safeGuillemets(inline), inline.replace("«y»", String.raw`\guillemotleft{}~y~\guillemotright{}`));
  const plain = String.raw`Aucun guillemet ici, \ogham reste.`;
  assert.equal(safeGuillemets(plain), plain);
});

test("D : l'exercice seul a aussi ses guillemets sûrs ; cs-202 garde son source à l'octet", async () => {
  const { renderExerciseLatex } = await import("../lib/exam-latex");
  const { runWithCourse } = await import("../db/client");
  const { DEFAULT_COURSE } = await import("../lib/courses");
  const { buildCourseRow } = await import("../lib/course-create");
  const { insertCourse } = await import("../db/courses-store");
  const { reloadCourses } = await import("../lib/courses");
  const row = buildCourseRow({ name: "Hydraulique fictive", code: "FIC-221", language: "fr" }, "owner-d");
  await insertCourse(row);
  await reloadCourses();
  const q = { id: 1, points: 10, concept: "Débit", statement_tex: String.raw`Le débit \og nominal \fg{} et « maximal ».`, solution_tex: "« Réponse »." } as unknown as Parameters<typeof renderExerciseLatex>[0];
  const other = await runWithCourse(row.id, () => renderExerciseLatex(q, "2027-01-15"));
  assert.doesNotMatch(other.slice(other.lastIndexOf("\\begin{document}")), /[«»]|\\og\b|\\fg\b/);
  assert.match(other, /\\guillemotleft\{\}~maximal~\\guillemotright\{\}/);
  const frozen = await runWithCourse(DEFAULT_COURSE, () => renderExerciseLatex(q, "2027-01-15"));
  assert.ok(frozen.includes("« maximal »") && frozen.includes(String.raw`\og nominal \fg{}`), "cs-202 : source inchangé");
});

// ─────────────────────────── E. indications ───────────────────────────

test("E : « Indications : » sur sa ligne aussi quand l'énoncé est écrit sur une seule ligne ; jamais au milieu d'une phrase", async () => {
  const { NEUTRAL_LAYOUT } = await import("../lib/exam-layout");
  const { layoutExercise } = await import("../lib/exam-layout-body");
  const layout = { ...NEUTRAL_LAYOUT, source: "annale" as const, hints: true };
  const one = layoutExercise(layout, String.raw`\subq{1.1}{T}{5} Calculez $E$. \rulelines{4} Indications : $g = 9{,}81$~m/s$^2$.`, "", 1).statement;
  assert.match(one, /\\rulelines\{4\} \\par\\medskip\\noindent\\textbf\{Indications~:\}\\par\\nobreak\\smallskip\\noindent \$g/);
  const sentence = layoutExercise(layout, String.raw`Suivez les indications : elles aident. Hint: use $g$.`, "", 1).statement;
  assert.match(sentence, /Suivez les indications : elles aident\. \\par\\medskip\\noindent\\textbf\{Hint:\}/);
  // Dans un argument (titre de sous-question, légende, cellule), un \par ne compile pas : rien n'y change.
  for (const inside of [String.raw`\subq{1.1}{Energie. Hint: conservation}{5} Calculez $E$.`, String.raw`\figcaption{Figure 1 : montage. Aide : voir le cours}`, String.raw`\begin{tabular}{l} a. Hint: x \\ \end{tabular}`]) {
    assert.doesNotMatch(layoutExercise(layout, inside, "", 1).statement, /\\par/, inside);
  }
});

// ─────────────────────────── F. de bout en bout ───────────────────────────

const LONG = "Marie-Aurélie Vandenberghe-Castellanos, Jean-Baptiste Oyelaran-Kowalczyk";

/** Un examen écrit comme le modèle l'écrit vraiment : une ligne par énoncé, légende dans le center, enumerate dans un \subq, \og … \fg, circle (1.1). */
function realisticExam() {
  const fig = (n: number, what: string) => String.raw`\begin{center}\begin{tikzpicture}[scale=1.1]\draw[thick] (0,0) circle (1.1);\fill (0,0) circle (0.05);\draw[->] (0,0) -- (1.1,0) node[right] {$R$};\draw (1.1,0) -- (1.1,-1.8);\draw[fill=gray!30] (0.85,-1.8) rectangle (1.35,-2.3);\end{tikzpicture}\figcaption{Figure ${n}: ${what}.}\end{center}`;
  const ex = (n: number, concept: string) => ({
    category: "", concept, points: 45, source_inspiration: "",
    statement_tex: [
      String.raw`Une poulie de rayon $R = 0{,}21$~m et de moment d'inertie $I = 0{,}037$~kg\,m$^2$ porte un fil inextensible enroulé, au bout duquel pend une masse $m = 1{,}3$~kg (voir Figure ${n}) ; on appelle \og régime établi \fg{} le mouvement à accélération constante.`,
      fig(n, "la poulie et la masse suspendue"),
      String.raw`\subq{${n}.1}{Accélération}{15} \begin{enumerate}[label=\alph*)] \item Donnez l'accélération de la masse en fonction de $m$, $I$, $R$ et $g$. \item Donnez sa valeur numérique. \end{enumerate} \rulelines{9}`,
      String.raw`\subq{${n}.2}{Tension}{15} Donnez la tension du fil « en régime établi ». \rulelines{9}`,
      String.raw`On remplace maintenant le fil par un ressort de raideur $k = 310$~N/m.`,
      String.raw`\subq{${n}.3}{Oscillations}{15} Donnez la pulsation des petites oscillations de la masse. \rulelines{9} Indications : $g = 9{,}81$~m/s$^2$ ; le moment d'inertie d'un disque plein vaut $\frac12 m R^2$.`,
    ].join(" "),
    solution_tex: String.raw`\textbf{${n}.1} a) $a = \frac{m g}{m + I/R^2}$. b) $a \approx 4{,}7$~m/s$^2$. \textbf{${n}.2} $T = m(g - a)$. \textbf{${n}.3} $\omega = \sqrt{k/m}$.`,
  });
  return {
    title: "Examen blanc",
    duration_min: 180,
    questions: [ex(1, "Poulie et masse suspendue au bout d'un fil inextensible enroulé"), ex(2, "Poulie"), ex(3, ""), ex(4, "Poulie et ressort")],
  };
}

test("F : de bout en bout, un contenu écrit comme le modèle l'écrit, compilé, relu en texte et en image : 4 pages comme l'annale, aucune ligne, guillemets justes, étiquettes jamais seules ni doublées", async (t) => {
  if (!poppler || !tectonic) return t.skip("tectonic ou poppler absent");
  const { surveyPages, surveyAnnalePdfs } = await import("../lib/exam-layout-survey");
  const { rasterPages } = await import("../lib/exam-layout-raster");
  const { annaleLayout } = await import("../lib/exam-layout");
  const { renderExamTex, compileExamPdf } = await import("../lib/exam-latex");
  const { examsDir } = await import("../lib/paths");
  const { assertTexSafe } = await import("../lib/tex-guard");
  const { buildCourseRow } = await import("../lib/course-create");
  const { insertCourse } = await import("../db/courses-store");
  const { reloadCourses } = await import("../lib/courses");
  const { runWithCourse } = await import("../db/client");
  const { withSubqPoints } = await import("../lib/subq-points");
  // La mise en page telle que la prod la relève (lignes réunies comme le fait son poppler).
  const pages = sameRow(await pagesOf(ANNALE));
  const surveyed = surveyPages(pages, await fontsOf(ANNALE), rasterPages(ANNALE, pages.length));
  const layout = annaleLayout(surveyed, "fr");
  assert.equal(layout.answerSpace, "none");
  const row = buildCourseRow({ name: "Mécanique du point matériel et du solide indéformable, niveau avancé", code: "FIC-217", university: "", teachers: LONG, language: "fr" } as never, "owner-f");
  await insertCourse(row);
  await reloadCourses();
  // Les points de l'annale : 25 par exercice (les \subq du modèle en disaient 45).
  const exam = realisticExam();
  exam.questions = exam.questions.map((q) => withSubqPoints({ ...q, points: 25 }));
  const tex = await runWithCourse(row.id, () => renderExamTex(exam as never, "2027-01-15", false, layout));
  assertTexSafe(tex);
  let pdf: string;
  try {
    pdf = await runWithCourse(row.id, async () => {
      fs.mkdirSync(examsDir(), { recursive: true });
      fs.writeFileSync(path.join(examsDir(), "bout-en-bout.tex"), tex);
      return path.join(examsDir(), await compileExamPdf("bout-en-bout"));
    });
  } catch (e) {
    // Seul un paquet hors du cache (machine sans réseau) saute le test ; une erreur du document échoue.
    if (/download|fetch|network|bundle|connect/i.test(String((e as Error & { detail?: string }).detail ?? (e as Error).message))) return t.skip(`paquets de tectonic hors du cache : ${(e as Error).message.slice(0, 200)}`);
    throw e;
  }
  const text = spawnSync("pdftotext", ["-layout", pdf, "-"], { encoding: "utf8" }).stdout;
  // D : des guillemets, jamais « ń » ni « ż ».
  assert.doesNotMatch(text, /[ńż]/u, "glyphes de T1 à la place de « »");
  // Dans l'ordre de lecture (sans -layout, l'étiquette « R » de la figure à droite s'intercale).
  const plain = spawnSync("pdftotext", [pdf, "-"], { encoding: "utf8" }).stdout;
  assert.doesNotMatch(plain, /[ńż]/u);
  assert.match(plain, /«\s+régime\s+établi\s+»/);
  assert.match(plain, /«\s+en\s+régime\s+établi\s+»/);
  // B : aucune étiquette seule sur sa ligne, jamais « a) » suivi de « a) ».
  const lines = text.split("\n").map((l) => l.trim());
  assert.ok(!lines.some((l) => /^(?:\(?[a-h]\)|\(?[ivx]{1,4}\))$/.test(l)), `étiquette seule :\n${lines.filter((l) => /^\(?[a-hivx]{1,4}\)$/.test(l)).join("\n")}`);
  assert.doesNotMatch(text, /\ba\)\s+a\)/, "a) puis a)");
  assert.match(text, /a\)\s+i\)\s+Donnez l[’']accélération/, "a) i) sur la même ligne");
  assert.match(text, /ii\)\s+Donnez sa valeur numérique/);
  assert.match(text, /\bc\)\s+Donnez la pulsation/, "numérotation continue a) b) c)");
  // E : « Indications : » en tête de sa ligne.
  assert.ok(lines.some((l) => /^Indications :$/.test(l)), "Indications : sur sa ligne");
  // C et longueur : une page par exercice, comme l'annale (ni lignes ni 20 pages).
  const read = await pagesOf(pdf);
  assert.equal(read.length, 4, `${read.length} pages`);
  // A, relu en image : aucune ligne de réponse dessinée.
  const again = surveyAnnalePdfs([pdf]);
  assert.equal(again?.answerSpace, "none", "le PDF produit ne montre aucune ligne de réponse");
  assert.deepEqual(again?.structure?.subqs, [3, 3, 3, 3]);
  // Les pages en image, gardées pour les regarder : CORTEX_KEEP_PAGES=<dossier>.
  const keep = process.env.CORTEX_KEEP_PAGES;
  if (keep) {
    fs.mkdirSync(keep, { recursive: true });
    spawnSync("pdftoppm", ["-png", "-r", "60", pdf, path.join(keep, "page")]);
  }
});
