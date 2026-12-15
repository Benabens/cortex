/**
 * Une série d'exercices en PDF garde ses retours à la ligne à l'ingestion (test d'installation du 14/12 : chaque
 * page était recollée sur une ligne, « Analyse I, Série 1 : Suites Exercice 1 … », et le découpage ne trouvait
 * qu'un exercice). Le vrai script d'ingestion, sur un PDF d'une page écrit à la main (pas de tectonic en CI).
 * Un polycopié, lui, reste sur une ligne par page : son découpage en chapitres n'a pas changé.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { tinyPdf } from "./helpers/tiny-pdf";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-ingest-serie-"));
process.env.CORTEX_DATA_DIR = tmp;
process.env.MAX_COURSES_CREATED_PER_HOUR = "unlimited";

after(() => {
  delete process.env.CORTEX_DATA_DIR;
  delete process.env.MAX_COURSES_CREATED_PER_HOUR;
  fs.rmSync(tmp, { recursive: true, force: true });
});

const LINES = ["Analyse I, Serie 1 : Suites", "Exercice 1. Calculer la limite.", "Exercice 2. Montrer que f est continue.", "Exercice 3. Conclure."];

test("série en PDF : les lignes de la page sont gardées, la feuille se découpe en 3 exercices ; un polycopié reste sur une ligne", async () => {
  delete process.env.CORTEX_USER;
  const { ensureCoursesLoaded, reloadCourses, coursePaths } = await import("../lib/courses");
  await ensureCoursesLoaded();
  const { buildCourseRow } = await import("../lib/course-create");
  const { insertCourse } = await import("../db/courses-store");
  const row = buildCourseRow({ name: "Analyse fictive", language: "fr" }, "owner");
  await insertCourse(row);
  await reloadCourses();
  const root = coursePaths(row.id).contentRoot;
  fs.mkdirSync(path.join(root, "series"), { recursive: true });
  fs.mkdirSync(path.join(root, "lectures"), { recursive: true });
  fs.writeFileSync(path.join(root, "series", "serie-01.pdf"), tinyPdf(LINES));
  fs.writeFileSync(path.join(root, "lectures", "poly.pdf"), tinyPdf(["Polycopie", "Une ligne.", "Une autre ligne."]));

  const r = spawnSync(path.join(process.cwd(), "node_modules", ".bin", "tsx"), ["scripts/ingest.ts", `--course=${row.id}`], { env: { ...process.env, CORTEX_COURSE: row.id }, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr || r.stdout);

  const { runWithCourse } = await import("../db/client");
  const { q } = await import("../db/q");
  const texts = await runWithCourse(row.id, () => q.all<{ path: string; text: string }>(`SELECT s.path, i.text FROM items i JOIN sources s ON s.id = i.source_id ORDER BY i.id`));
  const serie = texts.find((t) => t.path.endsWith("serie-01.pdf"))!.text;
  assert.equal(serie, LINES.join("\n"));
  const { splitExercises } = await import("../lib/method/exercises");
  assert.deepEqual(splitExercises(serie).map((p) => p.n), [1, 2, 3]);
  assert.equal(texts.find((t) => t.path.endsWith("poly.pdf"))!.text, "Polycopie Une ligne. Une autre ligne.");
});
