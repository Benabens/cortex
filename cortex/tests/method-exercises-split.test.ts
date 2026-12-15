/**
 * DÉCOUPAGE D'UNE FEUILLE EN EXERCICES (B15) — trouvé par la validation de la phase 5 sur une vraie banque
 * d'exercices : l'extraction du PDF rend chaque bloc indexé en une seule ligne (« …66 characters? Exercise 2 In a
 * given country… »), et les titres n'étaient reconnus qu'en tête de ligne (exercices 13, 24, 43… au lieu de 1→30).
 *
 * Verrouillé : des titres en milieu de ligne qui forment la suite 1, 2, 3… découpent la feuille ; une référence
 * (« see Exercise 1 ») au milieu d'un énoncé ne coupe rien ; une feuille bien formée garde ses titres de ligne,
 * même si un énoncé cite « l'exercice 4 » d'une autre feuille ; « Exercise 1.3 » n'est pas l'exercice 1.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { splitExercises, splitSolutions, stripInlineSolution } from "../lib/method/exercises";
import { perfBudgetMs } from "./helpers/perf-budget";

const COLLAPSED = [
  "Probability and Statistics Exercises Chapter 1 Exercise 1 How many passwords of 8 symbols can be created from 66 characters?",
  "Exercise 2 In a given country, cars have number plates composed of two letters followed by three numbers.",
  "Exercise 3 A professor has 23 maths books; as in Exercise 1, count the orderings.",
  "Exercise 4 Four people sit on the same bench.",
].join(" ");

test("titres en milieu de ligne (PDF sans retours) : la suite 1, 2, 3, 4 découpe, une référence ne coupe pas", () => {
  const parts = splitExercises(`${COLLAPSED}\n${"Exercise 5 A committee of 4 is chosen from 23."}`);
  assert.deepEqual(parts.map((p) => p.n), [1, 2, 3, 4, 5]);
  assert.equal(parts[0].label, "Exercise 1");
  assert.match(parts[0].text, /^Exercise 1 How many passwords/);
  assert.match(parts[2].text, /as in Exercise 1, count the orderings\.$/, "la référence reste dans l'énoncé 3");
  assert.doesNotMatch(parts[1].text, /Exercise 3/);
});

test("feuille bien formée : les titres de ligne gagnent, une référence en fin d'énoncé ne crée pas d'exercice", () => {
  const sheet = "Exercice 1\nCalculer P(A).\nExercice 2\nCalculer E[X].\nExercice 3\nMême question qu'à l'exercice 4 de la série 2.";
  assert.deepEqual(splitExercises(sheet).map((p) => p.n), [1, 2, 3]);
});

test("numérotation par chapitre (« Exercise 1.3 ») : aucun titre, la feuille reste d'un seul tenant, rien n'est perdu", () => {
  for (const sheet of ["Exercise 1.1 First. Exercise 1.2 Second. Exercise 1.3 Third.", "Exercise 1.1\nFirst.\nExercise 1.2\nSecond.\nExercise 1.3\nThird."]) {
    const parts = splitExercises(sheet);
    assert.equal(parts.length, 1, JSON.stringify(parts.map((p) => p.n)));
    assert.match(parts[0].text, /First[\s\S]*Second[\s\S]*Third/);
  }
});

test("milieu de ligne : deux exercices suffisent ; une référence au suivant, un en-tête « Exercises 1-30 » ou « see Problem 3 » ne coupent pas", () => {
  assert.deepEqual(splitExercises("Exercise 1 Compute P(A).\nExercise 2 Compute P(B). Exercise 3 Compute P(C).").map((p) => p.n), [1, 2, 3]);
  assert.deepEqual(splitExercises("Exercise 1 Compute P(A). Exercise 2 Compute P(B).").map((p) => p.n), [1, 2]);
  const parts = splitExercises("Exercises 1-3 Exercise 1 Count the hands (reused in Exercise 2). Exercise 2 Use the count; see Problem 3 of the book. Exercise 3 Conclude.");
  assert.deepEqual(parts.map((p) => p.n), [1, 2, 3]);
  assert.match(parts[0].text, /\(reused in Exercise 2\)\.$/, "la référence reste dans l'exercice 1");
  assert.match(parts[1].text, /^Exercise 2 Use the count; see Problem 3 of the book\.$/);
});

test("milieu de ligne : des corrigés recopiés en fin de feuille ne restent pas dans le dernier énoncé", () => {
  const parts = splitExercises("Exercise 1 Compute P(A). Exercise 2 Compute P(B). Exercise 1 (corrigé) P(A) = 1/3. Exercise 2 (corrigé) P(B) = 1/4.");
  assert.deepEqual(parts.map((p) => p.n), [1, 2]);
  assert.doesNotMatch(parts[1].text, /1\/3|1\/4/);
});

test("corrigé : découpé sur « Solution n » même sans retours à la ligne ; sans titre, rien n'est apparié par numéro", async () => {
  const collapsed = "Probability Exercises Chapter 1 Solution 1 The set has size 66^8. Solution 2 It is 26^2 × 10^3. Solution 3 There are 23! 9! 2! orders.";
  const parts = splitSolutions(collapsed);
  assert.deepEqual(parts.map((p) => p.n), [1, 2, 3]);
  assert.match(parts[0].text, /^Solution 1 The set has size 66\^8\.$/);
  assert.doesNotMatch(parts[0].text, /26\^2/, "le corrigé 1 ne contient pas le corrigé 2");
  // Énoncé recopié puis corrigé : les titres de corrigé l'emportent, le texte du corrigé n'est pas perdu.
  const mixed = "Exercice 1\nCalculer P(A).\nSolution 1\nP(A) = 1/3.\nExercice 2\nCalculer E[X].\nSolution 2\nE[X] = 2.";
  assert.deepEqual(splitSolutions(mixed).map((p) => [p.n, /= /.test(p.text)]), [[1, true], [2, true]]);
  assert.deepEqual(splitSolutions("Corrigé sans aucun titre, d'un seul tenant."), []);
  // Feuille sans titres de corrigé mais avec ceux des exercices : comme avant.
  assert.deepEqual(splitSolutions("Exercice 1\nP(A) = 1/3.\nExercice 2\nE[X] = 2.").map((p) => p.n), [1, 2]);
});

test("énoncé et corrigé d'un seul tenant, sans retours à la ligne : l'énoncé est coupé avant sa solution ; « find the solution of » ne coupe rien", async () => {
  const parts = splitExercises("Exercise 1 Compute P(A). Solution: P(A) = 1/3. Exercise 2 What is E[X]? Solution 2 E[X] = 2. Exercise 3 Find the solution of x^2 = 4. Answer the question in one line.");
  assert.deepEqual(parts.map((p) => stripInlineSolution(p.text)), [
    "Exercise 1 Compute P(A).",
    "Exercise 2 What is E[X]?",
    "Exercise 3 Find the solution of x^2 = 4. Answer the question in one line.",
  ]);
  assert.equal(stripInlineSolution("Exercice 4 Calculer Var(X). Corrigé : Var(X) = 2."), "Exercice 4 Calculer Var(X).");
});

test("corrigé : un titre de réponse isolé ou en minuscules ne remplace pas le découpage par exercice (la clé de l'exercice 2 reste la sienne)", () => {
  const byExercise = "Exercise 1\nP(A) = 1/3.\nExercise 2\nE[X] = 2.\nExercise 3\nAnswer 2: the variance is 5, so this is answer 2 times the mean.";
  assert.deepEqual(splitSolutions(byExercise, [1, 2, 3]).map((p) => p.n), [1, 2, 3]);
  assert.match(splitSolutions(byExercise, [1, 2, 3])[1].text, /E\[X\] = 2/);
  const subAnswers = "Exercice 1\nRéponse 1 : a\nRéponse 2 : b\nExercice 2\nRéponse 1 : c";
  const parts = splitSolutions(subAnswers, [1, 2]);
  assert.deepEqual(parts.map((p) => p.n), [1, 2]);
  assert.match(parts[1].text, /: c$/, "le corrigé de l'exercice 2 n'est pas la réponse b de l'exercice 1");
  assert.deepEqual(splitSolutions("Solution 1 The answer is 2. Then this is answer 2 times bigger. Solution 2 It is 5.").map((p) => p.n), [1, 2]);
  assert.match(splitSolutions("Solution 1 The answer is 2. Then this is answer 2 times bigger. Solution 2 It is 5.")[0].text, /answer 2 times bigger\.$/);
});

test("longues suites de blancs (PDF mal extrait) : découpage et coupe en temps linéaire", () => {
  const blank = (n: number) => " ".repeat(n);
  const sheet = `Exercise 1 see the exercise${blank(30_000)}x. ${blank(30_000)}Solution${blank(30_000)}\nSolution${blank(30_000)}Exercise 2 end.`;
  const t = performance.now();
  splitExercises(sheet);
  splitSolutions(sheet, [1, 2]);
  stripInlineSolution(sheet);
  assert.ok(performance.now() - t < perfBudgetMs(500), `${Math.round(performance.now() - t)} ms`);
});

/** Une page de PDF telle que l'ingestion la rangeait avant le 15/12 : tout sur une ligne (scripts/ingest.ts, `clean`). */
const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();
const BODY = "\nExercice 1. Calculer la limite.\nExercice 2. Montrer que f est continue.\nExercice 3. Conclure.";

test("titres de série courants, PDF sur une ligne (test d'installation du 14/12) : 3 exercices et 3 corrigés partout", () => {
  for (const title of ["Analyse I, Série 1", "Analyse I, Série 1 : Suites", "Série 4 — Dérivées partielles", "Série 2\nProf. A. Exemple\nSemestre d'automne", "Série 1 (suites)"]) {
    for (const text of [oneLine(title + BODY), title + BODY]) {
      assert.deepEqual(splitExercises(text).map((p) => p.n), [1, 2, 3], `énoncé « ${text.slice(0, 40)} »`);
    }
  }
  for (const title of ["Série 1, corrigé", "Série 1 — Solutions", "Corrigé de la série 1", "Série 1 (corrigé)", "Solutions, série 1 : Suites"]) {
    for (const text of [oneLine(title + BODY), title + BODY]) {
      const parts = splitSolutions(text, [1, 2, 3]);
      assert.deepEqual(parts.map((p) => p.n), [1, 2, 3], `corrigé « ${text.slice(0, 40)} »`);
      assert.match(parts[1].text, /^Exercice 2\. Montrer que f est continue\.$/);
    }
  }
});

test("repli sur une ligne : une référence après un mot (« Voir Exercice 2 de… », « as in Exercise 1, … ») ne coupe toujours rien", () => {
  // Le premier titre suit un mot : seul le repli le trouve ; la référence en minuscules après lui ne coupe pas.
  const sheet = oneLine("Série 3 : Intégrales Exercice 1. Calculer I. Voir Exercice 2 de la série 2 pour la méthode. Exercice 2. Calculer J, as in Exercise 1, then conclude. Exercice 3. Comparer I et J.");
  const parts = splitExercises(sheet);
  assert.deepEqual(parts.map((p) => p.n), [1, 2, 3]);
  assert.match(parts[0].text, /Voir Exercice 2 de la série 2 pour la méthode\.$/);
  // Des références seules, même en suite, ne font pas une feuille.
  assert.equal(splitExercises(oneLine("Notes de cours. Comme dans Exercice 1, on pose x. Puis comme dans Exercice 2, on conclut.")).length, 1);
});
