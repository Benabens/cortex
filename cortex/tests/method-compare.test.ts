import assert from "node:assert/strict";
import test from "node:test";

import { compareTexts, similarity } from "../lib/method/compare";

test("ignore la présentation et les numéros de page", () => {
  const result = compareTexts("  Énoncé   Principal  \n\nDeuxième LIGNE\nPage 2 of 5", "enonce principal\n deuxième ligne \n2/5");

  assert.equal(result.verdict, "identical");
  assert.equal(result.similarity, 1);
  assert.deepEqual(result.differences, []);
});

test("repère une série recyclée, ses nombres modifiés et son ajout", () => {
  const common = [
    "Exercice de probabilités",
    "On considère les variables suivantes",
    "Toutes les réponses seront justifiées",
    "Donner les étapes du raisonnement",
    "Calculer la probabilité demandée",
    "Présenter le résultat exact",
    "Puis donner une valeur approchée",
    "Interpréter le résultat obtenu",
    "On pourra utiliser une calculatrice",
    "Les événements sont indépendants",
    "La réponse doit être détaillée",
    "Conclure par une phrase complète",
  ];
  const before = [...common, "Soit X ~ Bin(10, 0.3)"].join("\n");
  const after = [...common, "Soit X ~ Bin(12, 0.4)", "Comparer avec la loi normale"].join("\n");
  const result = compareTexts(before, after);

  assert.equal(result.verdict, "edited");
  assert.deepEqual(result.differences, [
    { kind: "changed", before: "Soit X ~ Bin(10, 0.3)", after: "Soit X ~ Bin(12, 0.4)", numbers: ["10 → 12", "0.3 → 0.4"] },
    { kind: "added", before: null, after: "Comparer avec la loi normale", numbers: [] },
  ]);
});

test("classe deux textes sans rapport comme nouveaux", () => {
  const result = compareTexts(
    "Calculer la dérivée de cette fonction polynomiale puis dresser son tableau de variations.",
    "Décrire les causes historiques du conflit mondial et analyser les conséquences diplomatiques.",
  );

  assert.equal(result.verdict, "new");
  assert.ok(result.similarity < 0.2);
});

test("limite les différences retournées sans perdre leur total", () => {
  const after = Array.from({ length: 100 }, (_, index) => `Nouvelle ligne ${index + 1}`).join("\n");
  const result = compareTexts("", after, { maxDifferences: 40 });

  assert.equal(result.differences.length, 40);
  assert.equal(result.differences_total, 100);
});

test("tronque les longues lignes modifiées à 300 caractères", () => {
  const before = "a".repeat(500);
  const after = "b".repeat(500);
  const result = compareTexts(before, after);

  assert.equal(result.differences[0].before?.length, 300);
  assert.equal(result.differences[0].after?.length, 300);
  assert.ok(result.differences[0].before?.endsWith("…"));
  assert.ok(result.differences[0].after?.endsWith("…"));
});

test("gère les textes vides dans la similarité", () => {
  assert.equal(similarity("", ""), 1);
  assert.equal(similarity("a b c", ""), 0);
});
