/**
 * SÉLECTEUR DE COURS — la liste où l'on change de cours (barre latérale, feuille iPhone, page Mes cours) :
 * ordre par prochain final, filtre tolérant, échéance en jours, adresse qui porte le cours choisi.
 *
 * Seam : les fonctions pures de lib/ux/course-list. Cours fictifs.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { courseAfterArchive, courseHref, daysToFinal, filterCourses, sortCourses } from "../lib/ux/course-list";

const NOW = new Date("2026-12-21T15:00:00+01:00");
const c = (id: string, name: string, short: string, examDate: string | null = null) => ({ id, name, short, code: short, examDate });
const ids = (list: { id: string }[]) => list.map((x) => x.id);

test("tri : prochain final d'abord, puis finals passés, puis sans date par ordre alphabétique", () => {
  const list = [
    c("sans-z", "Zoologie", "BIO-1"),
    c("passe", "Analyse I", "MATH-1", "2026-06-20"),
    c("loin", "Optique", "PHYS-2", "2027-02-02"),
    c("sans-e", "Économie", "ECO-1"),
    c("proche", "Réseaux", "COM-2", "2027-01-12"),
    c("jour-j", "Logique", "CS-1", "2026-12-21"),
  ];
  const before = ids(list);
  assert.deepEqual(ids(sortCourses(list, NOW)), ["jour-j", "proche", "loin", "passe", "sans-e", "sans-z"]);
  assert.deepEqual(ids(list), before, "la liste reçue n'est pas modifiée");
});

test("échéance : des jours de calendrier à Zurich, quelle que soit l'heure", () => {
  assert.equal(daysToFinal("2026-12-21", NOW), 0);
  assert.equal(daysToFinal("2026-12-22", new Date("2026-12-21T23:50:00+01:00")), 1);
  assert.equal(daysToFinal("2026-12-22", new Date("2026-12-22T00:10:00+01:00")), 0);
  assert.equal(daysToFinal("2027-01-19", NOW), 29);
  assert.equal(daysToFinal("2026-12-01", NOW), -20);
  assert.equal(daysToFinal(null, NOW), null);
  assert.equal(daysToFinal("bientôt", NOW), null);
});

test("filtre : nom ou code, sans accents, sans casse, code tapé sans tiret, plusieurs mots", () => {
  const list = [
    c("proba", "Probabilités et statistiques", "MATH-232"),
    c("os", "Computer systems", "CS-202"),
    c("vision", "Numerical Methods for Visual Computing", "CS-328"),
  ];
  assert.deepEqual(ids(filterCourses(list, "PROBABILITES")), ["proba"]);
  assert.deepEqual(ids(filterCourses(list, "cs202")), ["os"]);
  assert.deepEqual(ids(filterCourses(list, "cs 202")), ["os"]);
  assert.deepEqual(ids(filterCourses(list, "visual cs-328")), ["vision"]);
  assert.deepEqual(ids(filterCourses(list, "   ")), ["proba", "os", "vision"]);
  assert.deepEqual(ids(filterCourses(list, "chimie")), []);
});

test("adresse : le cours choisi remplace l'ancien, ce qui n'appartenait qu'à l'ancien cours disparaît", () => {
  assert.equal(courseHref("/examens", "", "algo"), "/examens?course=algo");
  assert.equal(courseHref("/examens", "?course=os&job=12&vue=liste", "algo"), "/examens?course=algo&vue=liste");
  assert.equal(courseHref("/entrainement", "?prefill=Mutex&course=os", "algo"), "/entrainement?course=algo");
  assert.equal(courseHref("/programme", "?chapitre=3", "a b&c"), "/programme?course=a+b%26c");
});

test("adresse : une page qui montre un document de l'ancien cours renvoie à la liste du nouveau", () => {
  assert.equal(courseHref("/mock/12", "?course=os", "algo"), "/examens?course=algo");
  assert.equal(courseHref("/sources/locale", "?course=os&p=slides%2F1.pdf", "algo"), "/sources?course=algo");
  assert.equal(courseHref("/semestre/serie", "?course=os&sheet=4", "algo"), "/semestre/serie?course=algo");
});

test("archiver le cours ouvert passe au cours dont le final est le plus proche ; en archiver un autre ne change rien", () => {
  const list = [c("a", "Analyse", "M-1"), c("b", "Bases", "C-1", "2027-02-01"), c("d", "Droit", "D-1", "2027-01-15")];
  assert.equal(courseAfterArchive(list, "a", "a", NOW), "d");
  assert.equal(courseAfterArchive(list, "d", "d", NOW), "b");
  assert.equal(courseAfterArchive(list, "b", "a", NOW), "a");
  assert.equal(courseAfterArchive([list[0]], "a", "a", NOW), "", "plus aucun cours actif");
});
