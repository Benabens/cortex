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
import { splitExercises } from "../lib/method/exercises";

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

test("numérotation par chapitre (« Exercise 1.3 ») : pas lue comme l'exercice 1 ni 13", () => {
  const parts = splitExercises("Exercise 1.1 First. Exercise 1.2 Second. Exercise 1.3 Third.");
  assert.ok(!parts.some((p) => p.n === 13 || p.n === 12), JSON.stringify(parts.map((p) => p.n)));
});

test("corrigé : découpé sur « Solution n » même sans retours à la ligne ; sans titre, rien n'est apparié par numéro", async () => {
  const { splitSolutions } = await import("../lib/method/exercises");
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
