/**
 * CE QUI TOMBE, LOT 1 : DES CHIFFRES JUSTES (27/12/2026).
 *
 * Constat en prod : un type présent dans 6 épreuves sur 8 était annoncé « 1 fois ». Avant ce correctif,
 * l'index gardait UN énoncé par (genre, année) : deux examens différents de la même année n'en faisaient
 * qu'un, un blanc de la même année avalait le final ; l'année venait du nom de fichier seul ; aucun prof
 * par annale ; `times_in_exams` comptait des exercices, pas des épreuves.
 *
 * Voulu, sans appel de plus au modèle : une épreuve = une session (énoncé + corrigé, deux versions du même
 * examen = 1 ; deux examens différents le même jour = 2), année = date de la page de garde, prof lu sur la
 * page de garde (même appel d'indexation), sinon dans le nom de fichier, sinon inconnu ; par type :
 * épreuves touchées, chez mon prof, part des points, occurrences avec page ; blancs à part ; exercices
 * repris à l'identique détectés sur le texte. Une seule source pour la page, get_study_plan et
 * ce-qui-tombe.md. Cours et annales fictifs, CLI « claude » factice. Postgres réel : tests/ce-qui-tombe-pg.test.ts.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { FAKE_CLAUDE_ENV, startFakeClaude } from "./helpers/programme-index";
import { answer, assertRightNumbers, createCourse } from "./helpers/ce-qui-tombe";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-ce-qui-tombe-"));
process.env.CORTEX_DATA_DIR = tmp;
process.env.MAX_COURSES_CREATED_PER_HOUR = "unlimited";

let fake: { close: () => void };
before(async () => {
  fake = await startFakeClaude(tmp, answer);
  delete process.env.CORTEX_USER;
  const { ensureCoursesLoaded } = await import("../lib/courses");
  await ensureCoursesLoaded();
});

after(() => {
  fake.close();
  for (const k of ["CORTEX_DATA_DIR", "MAX_COURSES_CREATED_PER_HOUR", ...FAKE_CLAUDE_ENV]) delete process.env[k];
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("deux versions d'un examen, corrigé, blanc, deux profs, exo recyclé, année du fichier ≠ date réelle : les mêmes chiffres justes partout", async () => {
  await assertRightNumbers(await createCourse());
});
