/**
 * La catégorie choisie par l'étudiant décide du type d'un support, le nom du fichier ne sert plus
 * qu'à l'année (audit ingestion du 16/11/2026) : un cours « Final review 2023 » déposé en Cours
 * devenait une annale 2023, comptée comme telle et base du format ; une note PDF devenait
 * « exercise ». Le vrai script d'ingestion, sur un cours fictif.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { textPdf } from "./helpers/pdf";
import { ingest, newCourse } from "./helpers/ingest-course";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-ingest-categorie-"));
process.env.CORTEX_DATA_DIR = tmp;
process.env.MAX_COURSES_CREATED_PER_HOUR = "unlimited";

after(() => {
  delete process.env.CORTEX_DATA_DIR;
  delete process.env.MAX_COURSES_CREATED_PER_HOUR;
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("le dossier de catégorie décide du type ; seules les vraies annales comptent comme annales", async () => {
  const c = await newCourse("Orvelle catégories");
  const put = (rel: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(c.contentRoot, rel)), { recursive: true });
    fs.writeFileSync(path.join(c.contentRoot, rel), textPdf(text));
  };
  put("lectures/Final_review_2023.pdf", "Révision des ondes de Orvelle");
  put("notes/Zusammenfassung.pdf", "Zusammenfassung der Orvelle-Wellen");
  put("series/Final_practice_2022.pdf", "Exercices d'entraînement");
  fs.writeFileSync(path.join(c.refsDir, "final-2021.pdf"), textPdf("Final 2021, exercice 1"));

  const r = ingest(c.id);
  assert.equal(r.status, 0, r.output);
  const { runWithCourse } = await import("../db/client");
  const { q } = await import("../db/q");
  const { pastExamCount } = await import("../lib/sources");
  const types = await runWithCourse(c.id, () => q.all<{ path: string; type: string }>(`SELECT path, type FROM sources ORDER BY path`));
  assert.deepEqual(Object.fromEntries(types.map((t) => [t.path, t.type])), {
    "lectures/Final_review_2023.pdf": "course_pdf",
    "notes/Zusammenfassung.pdf": "note",
    "refs/final-2021.pdf": "final",
    "series/Final_practice_2022.pdf": "serie",
  });
  assert.equal(await runWithCourse(c.id, () => pastExamCount()), 1);
});

test("sans dossier de catégorie, le même classifieur que l'import : un projet « final » n'est pas une annale", async () => {
  const c = await newCourse("Orvelle sans catégorie");
  fs.mkdirSync(path.join(c.contentRoot, "misc"), { recursive: true });
  fs.writeFileSync(path.join(c.contentRoot, "misc", "final-project-2024.pdf"), textPdf("Consignes du projet"));
  fs.writeFileSync(path.join(c.contentRoot, "misc", "Klausur_WS2023.pdf"), textPdf("Aufgabe 1"));
  const r = ingest(c.id);
  assert.equal(r.status, 0, r.output);
  const { runWithCourse } = await import("../db/client");
  const { q } = await import("../db/q");
  const rows = await runWithCourse(c.id, () => q.all<{ path: string; type: string; year: number | null }>(`SELECT path, type, year FROM sources ORDER BY path`));
  assert.deepEqual(rows.map((x) => [x.path, x.type, x.year]), [
    ["misc/Klausur_WS2023.pdf", "final", 2023],
    ["misc/final-project-2024.pdf", "exercise", null],
  ]);
});

test("annales au nom collé (« OrgaMachinesMidterm2024.pdf ») : reconnues par l'ingestion, comptées midterm / final", async () => {
  const c = await newCourse("Orvelle noms collés");
  const put = (rel: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(c.contentRoot, rel)), { recursive: true });
    fs.writeFileSync(path.join(c.contentRoot, rel), textPdf(text));
  };
  put("series/OrgaMachinesMidterm2024.pdf", "Midterm 2024, exercice 1");
  put("series/OrgaMachinesFinal2024.pdf", "Final 2024, exercice 1");
  put("misc/ArchiMidterm2023.pdf", "Midterm 2023, exercice 1");
  put("misc/ArchiFinal2023.pdf", "Final 2023, exercice 1");
  put("misc/FinalProject2024.pdf", "Consignes du projet");
  const r = ingest(c.id);
  assert.equal(r.status, 0, r.output);
  const { runWithCourse } = await import("../db/client");
  const { q } = await import("../db/q");
  const rows = await runWithCourse(c.id, () => q.all<{ path: string; type: string; year: number | null }>(`SELECT path, type, year FROM sources ORDER BY path`));
  assert.deepEqual(rows.map((x) => [x.path, x.type, x.year]), [
    ["misc/ArchiFinal2023.pdf", "final", 2023],
    ["misc/ArchiMidterm2023.pdf", "midterm", 2023],
    ["misc/FinalProject2024.pdf", "exercise", null],
    // Rangés dans series/ par l'étudiant : le dossier de catégorie décide (règle existante, voir le premier test),
    // quel que soit le nom. Ce n'est pas la cause des noms collés ; voir la PR.
    ["series/OrgaMachinesFinal2024.pdf", "serie", null],
    ["series/OrgaMachinesMidterm2024.pdf", "serie", null],
  ]);
  // Le même classement à l'import d'un dossier (classifyFile) : refs/midterm, refs/final, sans dépendre de series/.
  const { classifyFile } = await import("../lib/import-folder");
  assert.deepEqual(classifyFile("OrgaMachinesMidterm2024.pdf"), { bucket: "refs", type: "midterm", year: 2024 });
  assert.deepEqual(classifyFile("series/OrgaMachinesFinal2024.pdf"), { bucket: "refs", type: "final", year: 2024 });
  assert.equal((await runWithCourse(c.id, async () => (await import("../lib/sources")).pastExamCount())), 2);
});

test("annales « mi-semestre » : l'ingestion les type midterm (année lue), « semestre » et « intranet » restent des exercices", async () => {
  const c = await newCourse("Orvelle mi-semestre");
  fs.mkdirSync(path.join(c.contentRoot, "misc"), { recursive: true });
  const put = (name: string, text: string) => fs.writeFileSync(path.join(c.contentRoot, "misc", name), textPdf(text));
  put("mi-semestre-octobre-2024-avino.pdf", "Mi-semestre 2024, exercice 1");
  put("mi-semestre-octobre-2025-enonce.pdf", "Mi-semestre 2025, exercice 1");
  put("final-semestre-automne.pdf", "Notes de fin de semestre");
  put("intranet-2024.pdf", "Guide de l'intranet");
  const r = ingest(c.id);
  assert.equal(r.status, 0, r.output);
  const { runWithCourse } = await import("../db/client");
  const { q } = await import("../db/q");
  const rows = await runWithCourse(c.id, () => q.all<{ path: string; type: string; year: number | null }>(`SELECT path, type, year FROM sources ORDER BY path`));
  assert.deepEqual(rows.map((x) => [x.path, x.type, x.year]), [
    ["misc/final-semestre-automne.pdf", "exercise", null],
    ["misc/intranet-2024.pdf", "exercise", null],
    ["misc/mi-semestre-octobre-2024-avino.pdf", "midterm", 2024],
    ["misc/mi-semestre-octobre-2025-enonce.pdf", "midterm", 2025],
  ]);
  assert.equal(await runWithCourse(c.id, async () => (await import("../lib/sources")).pastExamCount()), 2);
});
