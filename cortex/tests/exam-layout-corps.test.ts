/**
 * CORPS D'UN EXERCICE à la façon de l'annale (lib/exam-layout-body) : étiquettes et renvois des
 * sous-questions, figures à droite, « Indications ». Pur : aucun PDF, aucun modèle. Contenus FICTIFS.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { NEUTRAL_LAYOUT, type ExamLayout } from "../lib/exam-layout";
import { layoutExercise } from "../lib/exam-layout-body";

const ANNALE: ExamLayout = {
  ...NEUTRAL_LAYOUT,
  subq: { label: "a)", title: false, points: false },
  figures: { place: "right", caption: false },
  hints: true,
};
const body = (statement: string, n = 1, solution = "") => layoutExercise(ANNALE, statement, solution, n);

/** Accolades équilibrées (hors `\{` `\}`) : sinon « Too many }'s » et le PDF est perdu. */
function balanced(t: string): boolean {
  let d = 0;
  for (let i = 0; i < t.length; i++) {
    if (t[i] === "\\") { i++; continue; }
    if (t[i] === "{") d++;
    if (t[i] === "}" && --d < 0) return false;
  }
  return d === 0;
}

test("défaut : le corps ne change pas, à l'octet près", () => {
  const st = String.raw`\subq{1.1}{Vitesse}{4} Calculer $v$. Indications : la question 1.1 sert.` + "\n" + String.raw`\begin{center}\begin{tikzpicture}\draw (0,0)--(1,0);\end{tikzpicture}\end{center}`;
  assert.deepEqual(layoutExercise(NEUTRAL_LAYOUT, st, "sol 1.1", 1), { statement: st, solution: "sol 1.1" });
});

test("« Indications : » en tête de ligne passe en gras ; « \\textbf{Hint: …} » entier reste tel quel, accolades justes", () => {
  const fr = body("Texte.\nIndications : utiliser l'énergie.").statement;
  assert.match(fr, /\\textbf\{Indications~:\}\\par\\nobreak\\smallskip\\noindent utiliser/);
  const en = body(String.raw`Text.` + "\n" + String.raw`\textbf{Hint: use the chain rule.}`).statement;
  assert.ok(balanced(en), en);
  assert.ok(en.includes(String.raw`\textbf{Hint: use the chain rule.}`), en);
  const de = body(String.raw`\textbf{Hinweise}: Energie.`).statement;
  assert.ok(balanced(de), de);
  assert.match(de, /\\textbf\{Hinweise:\}\\par\\nobreak\\smallskip\\noindent Energie/);
});

test("renvoi à une sous-question d'un AUTRE exercice : « question 1.2 » devient « question 1~b) »", () => {
  const { statement, solution } = body(String.raw`\subq{3.1}{}{5} En reprenant la question 1.2, calculer $x$.`, 3, "Comme aux questions 1.2 et 2.3, puis la question 3.1.");
  assert.match(statement, /\\subq\{a\)\}/);
  assert.match(statement, /question 1~b\), calculer/);
  assert.match(solution, /questions 1~b\) et 2~c\), puis la question a\)/);
});

test("une valeur en tête de ligne n'est pas une étiquette : « 1.2 kg » reste « 1.2 kg »", () => {
  const st = String.raw`\subq{1.1}{}{3} La masse vaut` + "\n" + "1.2 kg au départ.\n" + String.raw`\subq{1.2}{}{3} Puis ?`;
  const out = body(st).statement;
  assert.match(out, /\n1\.2 kg au départ/);
  assert.match(out, /\\subq\{b\)\}/);
});

test("figure à droite : le paragraphe qui la précède à côté ; jamais une fin de liste dans la minipage ; un commentaire % n'avale rien", () => {
  const fig = String.raw`\begin{center}\begin{tikzpicture}\draw (0,0) circle (1);\end{tikzpicture}\end{center}`;
  const para = "Une bille de masse m roule sans glisser sur un rail circulaire de rayon R, partant du repos.";
  const right = body(`${para}\n${fig}`).statement;
  assert.match(right, /\\begin\{minipage\}\[t\]\{\\cortextextw\}\\vspace\{0pt\}Une bille/);
  assert.match(right, /\\begin\{lrbox\}\{\\cortexfigbox\}\\begin\{tikzpicture\}/);
  // Dans une liste, le texte qui suit s'arrête avant \end{itemize}.
  const inList = body(String.raw`\begin{itemize}\item Voir :` + "\n" + fig + "\n" + `${para}\\end{itemize}`).statement;
  const side = /\\begin\{minipage\}\[t\]\{\\cortextextw\}([\s\S]*?)\\end\{minipage\}/.exec(inList)?.[1] ?? "";
  assert.ok(!side.includes(String.raw`\end{itemize}`), inList);
  assert.ok(inList.trimEnd().endsWith(String.raw`\end{itemize}`), inList);
  // Un paragraphe qui finit par un commentaire : \end{minipage} reste sur sa propre ligne.
  const commented = body(`${para} % repère\n${fig}`).statement;
  assert.match(commented, /% repère\n\\end\{minipage\}/);
});

test("une image centrée (\\includegraphics) va aussi à droite", () => {
  const para = "Le schéma ci-contre montre un pendule de longueur L accroché au plafond d'un wagon qui accélère.";
  const out = body(`${para}\n` + String.raw`\begin{center}\includegraphics[width=0.5\linewidth]{pendule.png}\end{center}`).statement;
  assert.match(out, /\\begin\{lrbox\}\{\\cortexfigbox\}\\includegraphics\[width=0\.5\\linewidth\]\{pendule\.png\}\\end\{lrbox\}\\cortexcols/);
});
