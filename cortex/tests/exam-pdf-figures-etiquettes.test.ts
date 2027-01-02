/**
 * PDF PERDU APRÈS #217 (PHYS-114, examen 2 du 01/01/2027) : deux causes, dans le même examen.
 *  1. Figure à droite (lib/exam-layout-body) : la légende écrite DANS le center faisait courir la
 *     figure jusqu'au `\end{tikzpicture}\end{center}` d'une figure suivante ; tout l'énoncé entre
 *     les deux partait dans la boîte (« Something's wrong--perhaps a missing \item »).
 *  2. Renvois (lib/subq-numbers) : « (1.1) » était réécrit partout, y compris `circle (1.1)` d'un
 *     tikzpicture (→ `circle (a)`, « Unknown function a » ; avant #217, `circle (3.1)` : une figure
 *     fausse sans erreur).
 * Contenus FICTIFS, écrits comme le modèle les écrit (légende dans le center, énoncé sur une ligne).
 */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { NEUTRAL_LAYOUT, type ExamLayout } from "../lib/exam-layout";
import { layoutExercise } from "../lib/exam-layout-body";
import { numberExamQuestions, relabelSubquestions } from "../lib/subq-numbers";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-pdf-figures-"));
process.env.CORTEX_DATA_DIR = tmp;
after(() => {
  delete process.env.CORTEX_DATA_DIR;
  if (!process.env.KEEP_TMP) fs.rmSync(tmp, { recursive: true, force: true });
});

const ANNALE: ExamLayout = { ...NEUTRAL_LAYOUT, source: "annale", subq: { label: "a)", title: false, points: false }, figures: { place: "right", caption: false }, hints: true };

const TIKZ = (k: number) => String.raw`\begin{tikzpicture}\draw (0,0) circle (1.${k}); \node at (0,0) {$O_${k}$};\end{tikzpicture}`;
const CAP = (k: number) => String.raw`\figcaption{Figure ${k} : montage ${k}.}`;
const PARA = (w: string) => `Un anneau fin de rayon R porte une charge repartie ${w} le long de son contour, et on cherche le champ sur son axe de symetrie.`;

/** Figures combinées : légende dedans (citée ou non), dehors, aucune. */
type Cap = "in-cited" | "in" | "out" | "none";
function figure(k: number, cap: Cap): { tex: string; cite: string } {
  const c = cap === "none" ? "" : CAP(k);
  const tex = cap.startsWith("in") ? String.raw`\begin{center}${TIKZ(k)}${c}\end{center}` : String.raw`\begin{center}${TIKZ(k)}\end{center}${c}`;
  return { tex, cite: cap === "in-cited" ? ` (voir Figure ${k})` : "" };
}

/** Mots du texte, commandes et légendes retirées : ce qui ne doit ni disparaître ni changer d'ordre. */
// Le dessin est mesuré avant d'être posé : il passe devant son paragraphe dans le source (compté à part), le texte non.
const words = (t: string) => t.replace(/\\begin\{tikzpicture\}[\s\S]*?\\end\{tikzpicture\}/g, " ").replace(/\\figcaption\{[^{}]*\}|\\(?:begin|end)\{[^{}]*\}/g, " ").replace(/\\[a-zA-Z]+/g, " ").match(/\p{L}{4,}/gu) ?? [];
const count = (t: string, re: RegExp) => (t.match(re) ?? []).length;

/** Chaque minipage de figure : une seule tikzpicture, jamais un `\item` ni une sous-question. */
function assertBoxesClean(out: string) {
  for (const m of out.matchAll(/\\begin\{lrbox\}\{\\cortexfigbox\}([\s\S]*?)\\end\{lrbox\}/g)) {
    assert.equal(count(m[1], /\\begin\{tikzpicture\}/g), 1, m[1]);
    assert.doesNotMatch(m[1], /\\item|\\subq|\\begin\{enumerate\}|\\end\{center\}|\\figcaption/, m[1]);
  }
}

const CASES: Cap[] = ["in-cited", "in", "out", "none"];

test("figure à droite : légende dedans citée / non citée, dehors, aucune ; deux figures dans un exercice, chaque combinaison ; sur une ligne ou non", () => {
  for (const a of CASES)
    for (const b of CASES)
      for (const sep of [" ", "\n"]) {
        const f1 = figure(1, a), f2 = figure(2, b);
        const st = [PARA("lineairement" + f1.cite), f1.tex, String.raw`\subq{1.1}{}{4}`, PARA("uniformement"), String.raw`\begin{enumerate}[label=\alph*)] \item Calculer la charge totale. \item Calculer le potentiel.\end{enumerate}`, PARA("autrement" + f2.cite), f2.tex, String.raw`\subq{1.2}{}{4} Conclure.`].join(sep);
        const out = layoutExercise(ANNALE, st, "", 1).statement;
        const label = `${a}/${b}/${sep === " " ? "ligne" : "lignes"}`;
        assertBoxesClean(out);
        assert.equal(count(out, /\\begin\{tikzpicture\}/g), 2, label);
        assert.deepEqual(words(out), words(st), label);
        if (a === "in-cited") assert.match(out, /\\figcaption\{Figure 1\}/, label);
        if (a === "in") assert.doesNotMatch(out, /Figure 1/, label);
      }
});

test("plusieurs tikzpicture dans un même center : jamais mis à droite, le center reste tel quel", () => {
  const st = `${PARA("ici")}\n\\begin{center}${TIKZ(1)}\\quad${TIKZ(2)}\\end{center}\nSuite du texte.`;
  const out = layoutExercise(ANNALE, st, "", 1).statement;
  assert.ok(out.includes(String.raw`\begin{center}${TIKZ(1)}\quad${TIKZ(2)}\end{center}`), out);
  assert.doesNotMatch(out, /cortexfigbox/);
});

test("figure dans une liste, et figure du corrigé : boîtes propres, corrigé sans figure à droite", () => {
  const st = String.raw`\begin{enumerate}[label=\alph*)] \item ${PARA("dans la liste")} \begin{center}${TIKZ(1)}${CAP(1)}\end{center} \item Calculer $E$ (Figure 1).\end{enumerate}`;
  const so = String.raw`On trace : \begin{center}${TIKZ(2)}${CAP(2)}\end{center} puis on conclut.`;
  const { statement, solution } = layoutExercise(ANNALE, st, so, 1);
  assertBoxesClean(statement);
  assert.deepEqual(words(statement), words(st));
  assert.equal(count(statement, /\\item\b/g), 2);
  assert.doesNotMatch(solution, /cortexfigbox/);
  assert.match(solution, /circle \(1\.2\)/);
});

test("étiquettes : rien n'est réécrit dans une tikzpicture, une formule, un code, ni les options (circle, coordonnées, arc, rayon)", () => {
  const st = [
    String.raw`\subq{1.1}{}{4} Calculer $V$ pour $r = (1.1)\,R$ et \[ x = (1.2) \]`,
    String.raw`\begin{center}\begin{tikzpicture}[scale=1.1] \draw[->] (0,0) circle (1.1); \draw (1.1,0) -- (0,1.2); \draw (0,0) arc (0:90:1.1); \draw (2,0) circle[radius=1.2]; \node at (1.1,1.2) {question 1.2};\end{tikzpicture}\end{center}`,
    String.raw`\begin{verbatim}x = (1.1)\end{verbatim} \begin{align} y &= (1.2) \end{align} \(z = (1.1)\) $$w = (1.2)$$`,
    String.raw`\subq{1.2}{}{4} D'après la question 1.1 et (1.1), conclure.`,
  ].join("\n");
  for (const label of ["a)", "(a)", "i)"] as const) {
    const out = relabelSubquestions(st, "", 1, label).statement;
    for (const keep of [String.raw`circle (1.1)`, String.raw`(1.1,0) -- (0,1.2)`, String.raw`arc (0:90:1.1)`, String.raw`circle[radius=1.2]`, String.raw`[scale=1.1]`, String.raw`at (1.1,1.2)`,
      String.raw`$V$ pour $r = (1.1)\,R$`, String.raw`x = (1.2) \]`, String.raw`x = (1.1)\end{verbatim}`, String.raw`y &= (1.2)`, String.raw`\(z = (1.1)\)`, String.raw`$$w = (1.2)$$`])
      assert.ok(out.includes(keep), `${label} : ${keep} perdu\n${out}`);
    const b = label === "i)" ? "ii" : "b";
    const a = label === "i)" ? "i" : "a";
    assert.ok(out.includes(`{question ${label === "(a)" ? "(b)" : `${b})`}}`), `${label} : nœud TikZ derrière un mot de renvoi\n${out}`);
    assert.ok(out.includes(`question ${label === "(a)" ? "(a)" : `${a})`} et (${a}), conclure`), `${label} : renvois en prose\n${out}`);
  }
});

test("passage de la place 1 à la place 3 : la figure garde ses valeurs, la prose suit", () => {
  const given = (n: number) => ({
    category: "x", concept: `ex ${n}`,
    statement_tex: String.raw`\subq{1.1}{}{4} Voir la question 1.2 et (1.2). \begin{tikzpicture}\draw (0,0) circle (1.1); \draw (1.2,0) -- (0,1.1); \node at (0,1) {$(1.1)$};\end{tikzpicture} $a = (1.2)$` + "\n" + String.raw`\subq{1.2}{}{4} Fin.`,
    solution_tex: String.raw`\textbf{1.1} $q = (1.1)$ nC. \textbf{1.2} Fin.`,
  });
  const [, , third] = numberExamQuestions([given(1), given(2), given(3)]);
  assert.ok(third.statement_tex.includes(String.raw`circle (1.1); \draw (1.2,0) -- (0,1.1); \node at (0,1) {$(1.1)$}`), third.statement_tex);
  assert.ok(third.statement_tex.includes(String.raw`$a = (1.2)$`), third.statement_tex);
  assert.match(third.statement_tex, /\\subq\{3\.1\}.*question 3\.2 et \(3\.2\)/);
  assert.ok(third.solution_tex.includes(String.raw`\textbf{3.1} $q = (1.1)$ nC. \textbf{3.2}`), third.solution_tex);
});

test("figures : « Figure 1 » d'une formule ou d'un code n'est pas renumérotée, la prose et la légende si", () => {
  const q = (n: number) => ({ category: "x", concept: `f${n}`, statement_tex: String.raw`\begin{center}\begin{tikzpicture}\draw (0,0)--(1,0);\end{tikzpicture}\figcaption{Figure 1 : montage.}\end{center} Voir Figure 1. \begin{verbatim}Figure 1\end{verbatim}`, solution_tex: "" });
  const [, second] = numberExamQuestions([q(1), q(2)]);
  assert.match(second.statement_tex, /\\figcaption\{Figure 2 : montage\.\}/);
  assert.match(second.statement_tex, /Voir Figure 2\./);
  assert.match(second.statement_tex, /\\begin\{verbatim\}Figure 1\\end\{verbatim\}/);
});

test("compile sous tectonic : deux figures légendées dedans, citées ou non, énoncé sur une ligne, circle (1.1), exercice en place 2 (sauté sans tectonic)", async (t) => {
  const { compileExamPdf, renderExamTex, texAvailable } = await import("../lib/exam-latex");
  if (!texAvailable() || spawnSync("pdftotext", ["-v"]).error) return t.skip("tectonic ou pdftotext absent");
  const { createGabaritCourses, DATE } = await import("./helpers/gabarits");
  const { runWithCourse } = await import("../db/client");
  const { examsDir } = await import("../lib/paths");
  const ids = await createGabaritCourses();
  const f1 = figure(1, "in-cited"), f2 = figure(2, "in");
  const st = [String.raw`\subq{1.1}{}{4}`, PARA("lineairement" + f1.cite), f1.tex, String.raw`\begin{enumerate}[label=\alph*)] \item Calculer la charge. \item Calculer le potentiel.\end{enumerate}`, PARA("autrement"), f2.tex, String.raw`\subq{1.2}{}{4} Reprendre la question 1.1 et conclure.`].join(" ");
  const spec = { title: "Examen fictif", duration_min: 120, questions: numberExamQuestions([
    { category: "General", concept: "Premier", points: 25, statement_tex: String.raw`\subq{1.1}{}{25} Calculer $x$.`, solution_tex: "$x = 1$." },
    { category: "General", concept: "Anneau", points: 25, statement_tex: st, solution_tex: String.raw`\textbf{1.1} Comme au dessin, \begin{center}${TIKZ(3)}\end{center} $q = (1.1)$.` },
  ]) };
  const text = await runWithCourse(ids.neutralFr, async () => {
    const tex = await renderExamTex(spec as never, DATE, true, ANNALE);
    fs.mkdirSync(examsDir(), { recursive: true });
    fs.writeFileSync(path.join(examsDir(), "figures.tex"), tex);
    await compileExamPdf("figures");
    assert.equal(fs.readFileSync(path.join(examsDir(), "figures.tex"), "utf8").match(/circle \(1\.[123]\)/g)?.length, 3, "aucune figure retirée par les réparations");
    return execFileSync("pdftotext", [path.join(examsDir(), "figures.pdf"), "-"]).toString();
  });
  assert.match(text, /Figure 1/);
  assert.match(text, /question a\)/);
  for (const w of ["lineairement", "autrement", "potentiel", "conclure"]) assert.ok(text.includes(w), `${w} absent du PDF`);
});

test("résultat cité sans le mot « question » : « trouvée en 2.3 » suit, une valeur avec unité ou dans une formule jamais", () => {
  const q = (statement_tex: string) => ({ statement_tex, solution_tex: "" });
  const [, moved] = numberExamQuestions([
    q(String.raw`\subq{1.1}{a}{5} x`),
    q(String.raw`\subq{1.1}{a}{5} Calculez q. \subq{1.2}{b}{5} La charge $q$ trouvée en 1.1, puis la masse obtenue en 1.1 s, et $trouvée en 1.1$. Found in 1.2.`),
  ]);
  assert.ok(moved.statement_tex.includes('trouvée en 2.1, puis la masse obtenue en 1.1 s, et $trouvée en 1.1$. Found in 2.2.'), moved.statement_tex);
  assert.match(relabelSubquestions(moved.statement_tex, "", 2, "a)").statement, /trouvée en a\),/);
});

test("figure à droite : l'étiquette d'une sous-question sans titre reste sur la ligne du texte ; avec titre, rien ne bouge", () => {
  const st = String.raw`\subq{1.1}{a}{5} ${PARA("partout")} ${figure(1, "in").tex} Fin.`;
  const out = layoutExercise(ANNALE, st, "", 1).statement;
  assert.match(out, /\\vspace\{0pt\}\\subq\{a\)\}\{a\}\{5\}Un anneau/);
  const titled = layoutExercise({ ...ANNALE, subq: { ...ANNALE.subq, title: true } }, st, "", 1).statement;
  assert.match(titled, /^\\subq\{a\)\}\{a\}\{5\}\\par/);
});

test("filet de sécurité : la mise en page de l'annale ne compile pas → figures centrées, puis gabarit par défaut ; le PDF sort (sauté sans tectonic)", async (t) => {
  if (spawnSync("tectonic", ["--version"]).error) return t.skip("tectonic absent");
  const { buildExamArtifact, layoutAttempts } = await import("../lib/exam-latex");
  const { examsDir } = await import("../lib/paths");
  const { runWithCourse } = await import("../db/client");
  const { buildCourseRow } = await import("../lib/course-create");
  const { insertCourse } = await import("../db/courses-store");
  const { ensureCoursesLoaded, reloadCourses } = await import("../lib/courses");
  const { q } = await import("../db/q");
  await ensureCoursesLoaded();
  const row = buildCourseRow({ name: "Optique fictive", code: "FIC-330", language: "fr" }, "owner-repli");
  await insertCourse(row);
  await reloadCourses();
  assert.deepEqual(layoutAttempts(NEUTRAL_LAYOUT), [NEUTRAL_LAYOUT], "sans annale : un seul gabarit");
  await runWithCourse(row.id, async () => {
    for (const x of ["sources", "items", "format_profile"]) await q.ensureTable(x);
    const sid = await q.insert(`INSERT INTO sources (type, title, path, year, recency_weight) VALUES (?,?,?,?,?)`, "final", "f-2025.pdf", "refs/f-2025.pdf", 2025, 1);
    await q.insert(`INSERT INTO items (source_id, type, title, text) VALUES (?,?,?,?)`, sid, "exercise", "Exercice", "Une lentille mince. a) Calculez sa distance focale.");
    await q.run(`INSERT INTO format_profile (json) VALUES (?)`, JSON.stringify({
      format_summary: "exercices", duration_min: 180, total_points: 100, has_mcq: false, scq_vs_mcq_convention: "", question_types: [{ type: "calc", approx_count: 4, share_pct: 100 }], sections: [], topics_emphasis: [], basis: "annales", annales_genre: "final",
      layout: { model: "f-2025.pdf", numbering: { prefix: "Exercice", style: "arabic" }, page: { paper: "letter", cover: false }, subq: { label: "a)", title: false, points: false }, figures: { place: "right", caption: false }, answerSpace: "none" },
    }));
    // `\cortexfigbox` n'existe qu'avec la figure à droite : la redéfinir ne casse QUE cette mise en page.
    const spec = { title: "x", questions: [{ concept: "Lentille", points: 25, category: "x", statement_tex: String.raw`\ifdefined\cortexfigbox\commandeinconnue\fi \subq{1.1}{a}{25} ${PARA("partout")} ${figure(1, "in").tex}`, solution_tex: "Fin." }] };
    const r = await buildExamArtifact(spec as never, 77, "2027-01-15");
    assert.equal(r.kind, "pdf", r.texError);
    assert.ok(fs.existsSync(path.join(examsDir(), "exam-77.pdf")) && fs.existsSync(path.join(examsDir(), "exam-77-corrige.pdf")));
    assert.match(fs.readFileSync(path.join(examsDir(), "exam-77.tex"), "utf8"), /letterpaper/, "premier repli : toujours la mise en page de l'annale, figures centrées");
  });
});
