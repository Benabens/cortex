/**
 * NUMÉROS DES SOUS-QUESTIONS (11/12/2026) : `\subq{N.k}`, N = place de l'exercice dans l'examen.
 * Prod du 11/12, CS-202 : l'exercice 4 portait 1.1, 1.2… et l'exercice 5 portait 6.1, 6.2…, le
 * numéro écrit par le modèle, qui rédige chaque exercice sans connaître sa place. Le rendu ne
 * renumérotait pas CS-202 (texte byte-identique) : c'est l'enregistrement qui numérote, pour tous
 * les cours et tous les chemins de génération.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { numberSubquestions } from "../lib/subq-numbers";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-subq-numeros-"));
process.env.CORTEX_DATA_DIR = tmp;
process.env.MAX_COURSES_CREATED_PER_HOUR = "unlimited";
// Aucun vrai modèle : un appel oublié échoue tout de suite au lieu de lancer le CLI.
process.env.LLM_PROVIDER = "claude-code";
process.env.CORTEX_CLAUDE_BIN = "/usr/bin/false";

before(async () => {
  delete process.env.CORTEX_USER;
  const { ensureCoursesLoaded } = await import("../lib/courses");
  await ensureCoursesLoaded();
  // La base de cs-202 (historique) n'est pas créée d'office dans un dossier de données vide.
  const { runWithCourse } = await import("../db/client");
  const { q } = await import("../db/q");
  const { TABLES } = await import("../db/tables");
  await runWithCourse("cs-202", async () => { for (const t of TABLES) await q.ensureTable(t.name); });
});

after(() => {
  for (const k of ["CORTEX_DATA_DIR", "MAX_COURSES_CREATED_PER_HOUR", "CORTEX_TEST_STUB_BATCH", "LLM_PROVIDER", "CORTEX_CLAUDE_BIN"]) delete process.env[k];
  fs.rmSync(tmp, { recursive: true, force: true });
});

const ex = (category: string, concept: string, labels: string[]) => ({
  category,
  concept,
  points: 10,
  statement_tex: labels.map((l, k) => String.raw`\subq{${l}}{Partie ${k + 1}}{5} Calcule le délai (1.2 ms par trame). Reprends ta réponse à la question ${labels[0]}.`).join("\n"),
  solution_tex: labels.map((l) => String.raw`\textbf{${l}} Réponse ; voir (${labels[0]}).`).join("\n") + String.raw`
\begin{tikzpicture}\draw (0,-1.1)--(1.1,2);\end{tikzpicture}`,
});

test("renumérotation : N.k d'après la place, énoncé et corrigé avec la même table ; les nombres du texte ne bougent pas", () => {
  const q = numberSubquestions(ex("OS", "Disque", ["6.1", "6.2", "6.3"]), 5);
  assert.deepEqual([...q.statement_tex.matchAll(/\\subq\{([^}]+)\}/g)].map((m) => m[1]), ["5.1", "5.2", "5.3"]);
  assert.match(q.statement_tex, /à la question 5\.1\./, "une citation suit sa sous-question");
  assert.match(q.statement_tex, /1\.2 ms/, "un nombre du texte reste tel quel");
  assert.deepEqual([...q.solution_tex.matchAll(/\\textbf\{([^}]+)\}/g)].map((m) => m[1]), ["5.1", "5.2", "5.3"]);
  assert.match(q.solution_tex, /voir \(5\.1\)/);
  assert.match(q.solution_tex, /\(0,-1\.1\)--\(1\.1,2\)/, "coordonnées TikZ intactes");
  // Étiquettes en désordre ou espacées par le modèle : rang k dans l'énoncé.
  const odd = numberSubquestions({ statement_tex: String.raw`\subq{ 2 . 3 }{a}{1} x \subq{2.7}{b}{1} y`, solution_tex: String.raw`\subq{2.7}{b}{1} y` }, 1);
  assert.equal(odd.statement_tex, String.raw`\subq{1.1}{a}{1} x \subq{1.2}{b}{1} y`);
  assert.equal(odd.solution_tex, String.raw`\subq{1.2}{b}{1} y`);
  // Échange (1.x ↔ 2.x) : une étiquette réécrite n'est jamais relue.
  const swap = numberSubquestions({ statement_tex: String.raw`\subq{2.1}{a}{1} \subq{1.1}{b}{1}`, solution_tex: String.raw`Question 2.1 puis Question 1.1.` }, 1);
  assert.equal(swap.solution_tex, "Question 1.1 puis Question 1.2.");
  // Déjà juste : rien ne change (même objet).
  const ok = ex("C", "Pointeurs", ["3.1", "3.2"]);
  assert.equal(numberSubquestions(ok, 3), ok);
});

test("examen CS-202 (cas de la prod) : l'exercice 4 écrit en 1.x et le 5 en 6.x sortent en 4.x et 5.x, en base et dans le PDF", async () => {
  const { runWithCourse } = await import("../db/client");
  const { persistExam } = await import("../lib/exam");
  const { examsDir } = await import("../lib/paths");
  const { q } = await import("../db/q");
  await runWithCourse("cs-202", async () => {
    // Ordre de génération ≠ ordre de l'examen (tri par catégorie : Networking, OS, C, Project).
    const spec = {
      title: "CS-202 test",
      questions: [
        ex("C", "Pointeurs", ["1.1", "1.2"]), // 4ᵉ dans l'examen
        ex("Networking", "TCP", ["1.1", "1.2"]),
        ex("OS", "Ordonnanceur", ["2.1"]),
        ex("Project", "Lab", ["6.1", "6.2", "6.3"]), // 5ᵉ
        ex("OS", "Disque", ["3.1", "3.2"]),
      ],
    };
    const report = { results: spec.questions.map((_, index) => ({ index, verdict: "ok", verified: index === 3 ? 1 : 0 })), ok: 1, fixed: 0, regenerated: 0, removed: 0, unverified: 0, flagged: 0 };
    const r = await persistExam(spec as never, report as never);
    const rows = await q.all<{ concept: string; statement_html: string; solution_html: string; verified: number | null }>(
      `SELECT concept, statement_html, solution_html, verified FROM exam_questions WHERE exam_id = ? ORDER BY id`, r.id,
    );
    assert.deepEqual(rows.map((x) => x.concept), ["TCP", "Ordonnanceur", "Disque", "Pointeurs", "Lab"], "rangés dans l'ordre de l'examen");
    rows.forEach((row, i) => {
      for (const m of row.statement_html.matchAll(/\\subq\{(\d+)\.\d+\}/g)) assert.equal(Number(m[1]), i + 1, `${row.concept} : ${m[0]}`);
      for (const m of row.solution_html.matchAll(/\\textbf\{(\d+)\.\d+\}/g)) assert.equal(Number(m[1]), i + 1, `corrigé ${row.concept} : ${m[0]}`);
    });
    assert.match(rows[3].statement_html, /\\subq\{4\.1\}.*\n\\subq\{4\.2\}/);
    assert.match(rows[4].statement_html, /\\subq\{5\.1\}.*\n\\subq\{5\.2\}.*\n\\subq\{5\.3\}/);
    assert.equal(rows[4].verified, 1, "le rapport de vérification suit son exercice");
    // Le .tex rendu (CS-202 n'est pas renuméroté au rendu) : chaque \examq{N} porte des \subq{N.k}.
    const file = decodeURIComponent(r.url.replace(/^\/exam\//, "").replace(/\?.*$/, ""));
    const tex = fs.readFileSync(path.join(examsDir(), file.replace(/\.[a-z]+$/, ".tex")), "utf8").split(/^\\begin\{document\}/m)[1];
    assertNumbered(tex);
  });
});

test("génération complète (lots, sans vérification) : chaque exercice écrit \\subq{1.1}, l'examen sort numéroté d'après la place, en base aussi", async () => {
  process.env.CORTEX_TEST_STUB_BATCH = "1";
  const { runWithCourse } = await import("../db/client");
  const { generateExamViaClaudeCode, examQuestions } = await import("../lib/exam");
  const { examsDir } = await import("../lib/paths");
  // « ml » : lots sans architecte (cs-202 passe par l'architecte, qui appelle le modèle).
  await runWithCourse("ml", async () => {
    const r = await generateExamViaClaudeCode({ count: 5, verify: false });
    const file = decodeURIComponent(r.url.replace(/^\/exam\//, "").replace(/\?.*$/, ""));
    const tex = fs.readFileSync(path.join(examsDir(), file.replace(/\.[a-z]+$/, ".tex")), "utf8").split(/^\\begin\{document\}/m)[1];
    assertNumbered(tex, "ml");
    const rows = await examQuestions(r.id, 50);
    assert.equal(rows.length, 5);
    rows.forEach((row, i) => assert.match(row.statementHtml, new RegExp(String.raw`\\subq\{${i + 1}\.1\}`), `exercice ${i + 1} en base`));
  });
});

/** Chaque \examq{N} du corps n'a que des \subq{N.k}, k = 1, 2… */
function assertNumbered(body: string, what = "") {
  const parts = body.split(/\\examq\{(\d+)\}/).slice(1);
  assert.ok(parts.length >= 4, `${what} : exercices trouvés`);
  for (let i = 0; i < parts.length; i += 2) {
    const n = parts[i];
    const subs = [...parts[i + 1].matchAll(/\\subq\{([^}]+)\}/g)].map((m) => m[1]);
    assert.ok(subs.length, `${what} exercice ${n} : au moins une sous-question`);
    assert.deepEqual(subs, subs.map((_, k) => `${n}.${k + 1}`), `${what} exercice ${n}`);
  }
}
