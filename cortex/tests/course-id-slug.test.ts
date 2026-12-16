import assert from "node:assert/strict";
import { after, before, test } from "node:test";

/**
 * IDENTIFIANT D'UN COURS CRÉÉ (create_course, « Nouveau cours ») — retour d'un agent sur un vrai compte
 * (16/12) : un nom long donnait un id coupé au milieu d'un mot (« …-introduction-a-la-pro »). L'id se
 * coupe à la fin d'un mot ; un nom trop long qui a un code prend l'id du code.
 */

process.env.DB_DRIVER = "postgres";
process.env.DATABASE_URL = "pglite://memory";

import { buildCourseRow, courseIdSlug, slugify } from "../lib/course-create";
import { ensureCoursesLoaded, resetCoursesCache } from "../lib/courses";

before(async () => {
  resetCoursesCache();
  await ensureCoursesLoaded();
});

after(async () => {
  const { closePostgres } = await import("../db/driver-postgres");
  await closePostgres();
  delete process.env.DB_DRIVER;
  delete process.env.DATABASE_URL;
  resetCoursesCache();
});

const LONG = "Méthodes numériques avancées pour la physique des plasmas";

test("id d'un cours : jamais coupé au milieu d'un mot, 40 caractères au plus", () => {
  const s = courseIdSlug(LONG);
  assert.equal(s, "methodes-numeriques-avancees-pour-la");
  assert.ok(s.length <= 40);
  // Un seul mot plus long que la limite : coupé, faute de mieux (l'id reste valable).
  assert.equal(courseIdSlug("a".repeat(55)), "a".repeat(40));
  // Court : inchangé, comme slugify.
  assert.equal(courseIdSlug("Analyse III"), "analyse-iii");
});

test("création : un nom trop long avec un code prend l'id du code ; sans code, le nom coupé à la fin d'un mot", () => {
  assert.equal(buildCourseRow({ name: LONG, code: "PHYS-441" }, "usr_slug").id, "phys-441");
  assert.equal(buildCourseRow({ name: LONG }, "usr_slug").id, "methodes-numeriques-avancees-pour-la");
  // Un nom court garde son id tiré du nom, code ou pas (les URL existantes ne changent pas de règle).
  assert.equal(buildCourseRow({ name: "Analyse III", code: "MATH-203" }, "usr_slug").id, "analyse-iii");
});

test("slugify garde sa coupe à 40 caractères pour tout le reste : chemins des préparations de série, figures, kit de révision (revue du 16/12)", async () => {
  const { seriesPrepPath } = await import("../lib/method/series-prep");
  // Un titre long donnait ce chemin avant le chantier : une préparation déjà payée doit rester trouvée.
  const title = "Série 07 - Intégrales impropres et critères de convergence";
  assert.equal(slugify(title), "serie-07-integrales-impropres-et-critere");
  assert.equal(seriesPrepPath({ id: 12, title, type: "exercise" }), "series/serie-07-integrales-impropres-et-critere-preparation.md");
  assert.equal(slugify("Probabilités et statistique pour les sciences de l'ingénieur"), "probabilites-et-statistique-pour-les-sci");
});
