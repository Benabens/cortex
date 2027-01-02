/**
 * Annale sans titre de sous-question : une question écrite à la place du titre ne disparaît jamais
 * de la page (PHYS-114, 01/01/2027 : « a) b) c) » sans texte). Contenus inventés.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { NEUTRAL_LAYOUT, type ExamLayout } from "../lib/exam-layout";
import { layoutExercise } from "../lib/exam-layout-body";
import { withSubqPoints } from "../lib/subq-points";
import { questionsOutOfTitles } from "../lib/subq-titles";

const ANNALE: ExamLayout = { ...NEUTRAL_LAYOUT, source: "annale", subq: { label: "a)", title: false, points: false }, figures: { place: "right", caption: false }, hints: true };
const FIG = String.raw`\begin{center}\begin{tikzpicture}\draw (0,0) -- (1,1) node[right] {axe vertical};\end{tikzpicture}\figcaption{Figure 1: axes.}\end{center}`;
/** Ce qui s'imprime quand \subq ne montre que son étiquette : tout sauf l'argument du titre. */
const titles = (t: string) => [...t.matchAll(/\\subq\{[^{}]*\}\{((?:[^{}]|\{(?:[^{}]|\{[^{}]*\})*\})*)\}/g)].map((m) => m[1]);

test("question entière à la place du titre : elle passe dans le texte, accolades et formules comprises", () => {
  const long = String.raw`Calculez la vitesse $v_{\mathrm{lim}}$ du chariot, puis le vecteur $\vec{F}_{AB}$.`;
  const st = String.raw`\subq{1.1}{${long}}{5}` + "\n\\rulelines{8}\n\nOn incline le rail.\n\n" + String.raw`\subq{1.2}{Le chariot repart-il ?}{5}` + `\n${FIG}\n` + String.raw`\rulelines{8}`;
  const out = layoutExercise(ANNALE, st, "", 1).statement;
  assert.deepEqual(titles(out), ["", ""]);
  assert.ok(out.includes(long) && out.includes("Le chariot repart-il ?"), out);
  assert.ok(out.indexOf(long) < out.indexOf("On incline") && out.indexOf("On incline") < out.indexOf("repart-il"), "ordre gardé");
});

test("titre court sans point ni énoncé derrière : il est la question, même si le contexte de la suivante suit l'espace de réponse", () => {
  for (const gap of [String.raw` \rulelines{4} `, `\n${FIG}\n` + String.raw`\ansspace{3cm}`, "\n\n"]) {
    const out = questionsOutOfTitles(String.raw`\subq{1.1}{Calculez $x$}{2}${gap}On ajoute ensuite une masse. \subq{1.2}{Suite}{3} Calculez la masse.`);
    assert.equal(titles(out)[0], "", gap);
    assert.match(out, /Calculez \$x\$/);
    assert.equal(titles(out)[1], "Suite", "un vrai titre devant son énoncé disparaît toujours");
  }
});

test("vrai titre devant son énoncé, titre vide, annale à titres : rien ne change", () => {
  const st = String.raw`\subq{1.1}{Charge de $C_{1}$}{5} Calculez la charge. \rulelines{3} \subq{1.2}{}{5} Donnez le signe.`;
  assert.equal(questionsOutOfTitles(st), st);
  const asked = String.raw`\subq{1.1}{Calculez la charge totale.}{5}\rulelines{3}`;
  assert.equal(layoutExercise(NEUTRAL_LAYOUT, asked, "", 1).statement, asked);
});

test("points : une sous-question au titre à accolades compte aussi dans le total de l'exercice", () => {
  const q = withSubqPoints({ points: 10, statement_tex: String.raw`\subq{1.1}{Calculez $v_{\mathrm{lim}}$}{5} a \subq{1.2}{Fin}{15} b` });
  const pts = [...q.statement_tex.matchAll(/\}\{(\d+)\} [ab]/g)].map((m) => Number(m[1]));
  assert.equal(pts.reduce((s, p) => s + p, 0), 10, q.statement_tex);
});
