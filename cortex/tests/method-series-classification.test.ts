/**
 * QU'EST-CE QU'UNE SÉRIE D'EXERCICES (B15-B18) — trouvé en prod le 02/12/2026 : le point du semestre proposait
 * « FICHES — révision », « Checklist — taper une URL » ou « Algo Viz — visualisations interactives » comme
 * prochaine série et poussait prepare_series (payant) dessus. Le type d'ingestion `exercise` est le type
 * fourre-tout d'un document inconnu : il dit « matière à exercices » pour la génération, pas « série ».
 *
 * Verrouillé : une série est un document d'énoncés numérotés ; un corrigé, une fiche, une checklist, une
 * visualisation, un résumé ne le sont jamais ; un document rangé comme série (dossier séries, catégorie
 * déclarée par l'assistant) le reste même quand l'extraction du PDF a perdu ses titres ; un document de type
 * inconnu ou une page web n'en est une qu'avec au moins deux énoncés numérotés. Aucun nom de cours ni
 * d'établissement : les mots sont ceux des documents, en plusieurs langues. Le classement à l'ajout range
 * les supports d'étude hors des séries.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { classifyFile } from "../lib/import-folder";
import { isExerciseSheet } from "../lib/method/exercises";

const doc = (type: string, title: string, path: string) => ({ type, title, path });

test("une fiche, une checklist, une visualisation ne sont jamais des séries, quel que soit leur type stocké", () => {
  const notSheets = [
    doc("exercise", "FICHES — révision CS-233", "fiches/index.html"),
    doc("exercise", "Checklist — taper une URL → quels paquets ?", "exercices/checklist_url_to_packets.html"),
    doc("exercise", "Algo Viz — visualisations interactives", "ressources/algo_viz.html"),
    doc("serie", "Série 5 — Feature transformation — VISU", "site/exercise-feature-transform.html"),
    doc("serie", "Cheat sheet — week 4", "series/cheat_sheet_w4.pdf"),
    doc("serie", "Overview — base de connaissances", "series/overview.pdf"),
    doc("serie", "Zusammenfassung Kapitel 2", "series/zusammenfassung_kap2.pdf"),
    doc("serie", "Résumé du cours 3", "series/resume_cours3.pdf"),
  ];
  // Même avec des titres d'exercices dans le texte : le nom dit ce qu'est le document.
  const text = "Exercise 1 Compute the gradient.\nExercise 2 Draw the boundary.\nExercise 3 Explain.";
  for (const s of notSheets) assert.equal(isExerciseSheet(s, text), false, s.title);
});

test("un corrigé n'est pas une série", () => {
  assert.equal(isExerciseSheet(doc("serie", "IML_Exercise_10__2026_solution", "series/IML_Exercise_10__2026_solution.pdf"), "Exercise 1 ...\nExercise 2 ..."), false);
  assert.equal(isExerciseSheet(doc("serie", "linear_classifiers_pnp_w_soln", "series/linear_classifiers_pnp_w_soln.pdf"), "1. a) b)"), false, "« soln »");
});

test("une série rangée comme telle (PDF) le reste, même sans titres après extraction", () => {
  const collapsed = "CS-233 Theoretical Exercise 1. Logistic regression can be used to a) predict tomorrow's temperature. 2. Which of the following statements are true: a) Linear regression cannot be used for classification.";
  assert.equal(isExerciseSheet(doc("serie", "linear_classifiers_pnp_w", "series/linear_classifiers_pnp_w.pdf"), collapsed), true);
  assert.equal(isExerciseSheet(doc("serie", "Übungsblatt 3", "series/Uebungsblatt_3.pdf"), "Aufgabe 1 Zeigen Sie...\nAufgabe 2 Berechnen Sie..."), true);
});

test("un document de type inconnu ou une page web n'est une série qu'avec au moins deux énoncés numérotés", () => {
  const sheet = "Exercice 1 : Résoudre 2x + 1 = 7.\nExercice 2 : Calculer 6 × 7.\nExercice 3 : Dériver x².";
  assert.equal(isExerciseSheet(doc("exercise", "TD 4 algèbre", "misc/td4.pdf"), sheet), true);
  assert.equal(isExerciseSheet(doc("serie", "Problem set 2", "series/pset2.html"), "Question 1 What is a heap? Question 2 Prove that a heap has height log n."), true);
  // Une seule page d'exercice interactive (corrigé pas à pas, schéma vierge) : pas une série.
  assert.equal(isExerciseSheet(doc("exercise", "Exercise 6 — fork, exit, wait", "exercices/fork_exit_wait_exercise.html"), "Exercise 6 — fork, exit, wait. Step 1: the parent forks."), false);
  assert.equal(isExerciseSheet(doc("serie", "SVM — comment on trace la frontière", "site/exercise-svm-boundary.html"), "Exercise 1 Move the slider."), false);
  assert.equal(isExerciseSheet(doc("exercise", "Ford-Fulkerson — Exo 5a (Final 2014)", "ressources/ford_fulkerson_5a.html"), "Augmenting paths, residual graph."), false);
  // Un support de cours au type inconnu, sans énoncés : pas une série.
  assert.equal(isExerciseSheet(doc("exercise", "Handbook", "misc/handbook.pdf"), "Chapter 1 Introduction. Chapter 2 Methods."), false);
});

test("seuls les types de feuille comptent", () => {
  assert.equal(isExerciseSheet(doc("course_pdf", "Lecture 3", "lectures/l3.pdf"), "Exercise 1 ...\nExercise 2 ..."), false);
});

test("à l'ajout : une visualisation, une fiche ou une checklist ne sont pas rangées en séries ; une série l'est", () => {
  for (const name of ["site/exercise-feature-transform-visu.html", "Algo_viz.html", "fiches/fiche_revision.pdf", "Checklist_exercices.pdf", "exercise_visualisation.html"]) {
    assert.notEqual(classifyFile(name).bucket, "series", name);
  }
  // Le reste du rangement ne bouge pas : des notes de chapitre restent un support de cours (parcours e2e d'import).
  assert.equal(classifyFile("chapitre-1/notes-0.txt").bucket, "lectures");
  assert.equal(classifyFile("scans/notes-2.txt").bucket, "notes");
  assert.equal(classifyFile("Serie_3_2026.pdf").bucket, "series");
  assert.equal(classifyFile("IML_Exercise_10__2026_.pdf").bucket, "series");
});
