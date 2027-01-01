/**
 * ANNALE MODÈLE (lib/exam-layout-model) : la mise en page de l'examen blanc vient de l'ÉNONCÉ le
 * plus récent du genre préparé (final ou partiel), sinon du plus récent de l'autre genre ; jamais
 * d'un corrigé. Noms de fichiers FICTIFS.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { modelAnnales, modelFirst, type AnnaleMeta } from "../lib/exam-layout-model";

const FILES = [
  "XYZ-101_2014_final_qcm.pdf",
  "XYZ-101_2025_examen_enonce.pdf",
  "XYZ-101_2025_examen_solution.pdf",
  "XYZ-101_2026_midterm_enonce.pdf",
];

test("final préparé : l'énoncé final le plus récent d'abord, jamais le corrigé, le partiel après les finals", () => {
  assert.deepEqual(modelAnnales(FILES, "final"), [
    "XYZ-101_2025_examen_enonce.pdf",
    "XYZ-101_2014_final_qcm.pdf",
    "XYZ-101_2026_midterm_enonce.pdf",
  ]);
});

test("partiel préparé : le partiel d'abord, même plus ancien qu'un final", () => {
  assert.equal(modelAnnales(FILES, "midterm")[0], "XYZ-101_2026_midterm_enonce.pdf");
});

test("un final 2026 ajouté devient le modèle", () => {
  assert.equal(modelAnnales([...FILES, "XYZ-101_2026_examen_enonce.pdf"], "final")[0], "XYZ-101_2026_examen_enonce.pdf");
});

test("genre inconnu : les finals d'abord ; sans année, après les datées", () => {
  assert.deepEqual(modelAnnales(["Exam.pdf", "Midterm 2024.pdf", "Final Exam 2019.pdf"], null), ["Final Exam 2019.pdf", "Exam.pdf", "Midterm 2024.pdf"]);
});

test("même année : ordre écrit et stable (numéro d'épreuve, puis nom), quel que soit l'ordre d'entrée", () => {
  const a = ["Final Exam 2024 B.pdf", "Final Exam 2024 A.pdf"];
  assert.deepEqual(modelAnnales(a, "final"), ["Final Exam 2024 A.pdf", "Final Exam 2024 B.pdf"]);
  assert.deepEqual(modelAnnales([...a].reverse(), "final"), ["Final Exam 2024 A.pdf", "Final Exam 2024 B.pdf"]);
  // Deux partiels de la même année : le dernier passé (Midterm 2) d'abord.
  assert.deepEqual(modelAnnales(["Midterm 1 2024.pdf", "Midterm 2 2024.pdf"], "midterm"), ["Midterm 2 2024.pdf", "Midterm 1 2024.pdf"]);
});

test("que des corrigés : ils se relèvent encore, les plus récents d'abord (le relevé ne les nomme jamais modèle)", () => {
  assert.deepEqual(modelAnnales(["Corrigé 2024.pdf", "Final 2025 solutions.pdf"], "final"), ["Final 2025 solutions.pdf", "Corrigé 2024.pdf"]);
});

test("un rendu de projet (« final-project ») n'est pas une épreuve : jamais le modèle quand une annale existe", () => {
  assert.deepEqual(modelAnnales(["final-project-2026.pdf", "Final Exam 2024.pdf"], "final"), ["Final Exam 2024.pdf"]);
});

test("extraits à imiter : l'annale modèle d'abord, puis la même règle (genre et année des lignes), les corrigés après les énoncés", () => {
  const rows = [
    { path: "refs/Midterm 2026.pdf", type: "midterm", year: 2026 },
    { path: "refs/Final 2025 solutions.pdf", type: "final", year: 2025 },
    { path: "refs/Final 2024.pdf", type: "final", year: 2024 },
    { path: "refs/Final 2025.pdf", type: "final", year: 2025 },
  ];
  assert.deepEqual(modelFirst(rows, "Final 2025.pdf", "final").map((r) => r.path), [
    "refs/Final 2025.pdf", "refs/Final 2024.pdf", "refs/Midterm 2026.pdf", "refs/Final 2025 solutions.pdf",
  ]);
  // Les noms du cours : la ligne de 2026 que la base range en partiel passe après les finals.
  const course = COURSE.map((f) => ({ path: `refs/${f}`, type: DB.get(f)!.kind!, year: DB.get(f)!.year }));
  assert.equal(modelFirst(course, null, "final")[0].path, "refs/final-2025-avino.pdf");
  assert.equal(modelFirst(course, null, "midterm")[0].path, "refs/test-blanc-octobre-2026-avino.pdf");
});

// ---- Le genre et l'année de la BASE d'abord (sources.type, sources.year), le nom à défaut ----
const COURSE = [
  "final-2025-avino.pdf",
  "final-2025-avino-solution.pdf",
  "mi-semestre-octobre-2025-avino.pdf",
  "test-blanc-octobre-2026-avino.pdf",
  "mi-semestre-octobre-2024-avino.pdf",
  "phys-114-final-2017.pdf",
  "phys-201a-2020.pdf",
  "phys-201a-2022.pdf",
];
/** Ce que la base dit de chaque fichier (le choix de l'étudiant, sinon l'import). */
const DB = new Map<string, AnnaleMeta>([
  ["final-2025-avino.pdf", { kind: "final", year: 2025 }],
  ["final-2025-avino-solution.pdf", { kind: "final", year: 2025 }],
  ["mi-semestre-octobre-2025-avino.pdf", { kind: "midterm", year: 2025 }],
  ["test-blanc-octobre-2026-avino.pdf", { kind: "midterm", year: 2026 }],
  ["mi-semestre-octobre-2024-avino.pdf", { kind: "midterm", year: 2024 }],
  ["phys-114-final-2017.pdf", { kind: "final", year: 2017 }],
  ["phys-201a-2020.pdf", { kind: "final", year: 2020 }],
  ["phys-201a-2022.pdf", { kind: "final", year: 2022 }],
]);

test("final préparé : le final 2025, pas le document de 2026 que la base range en partiel", () => {
  assert.equal(modelAnnales(COURSE, "final", DB)[0], "final-2025-avino.pdf");
  // Sans la base, le nom seul : un document au genre inconnu passe après les finals connus, même plus récent.
  assert.equal(modelAnnales(COURSE, "final")[0], "final-2025-avino.pdf");
});

test("partiel préparé : le document de 2026 que la base range en partiel ; au nom seul, le partiel connu", () => {
  assert.equal(modelAnnales(COURSE, "midterm", DB)[0], "test-blanc-octobre-2026-avino.pdf");
  assert.equal(modelAnnales(COURSE, "midterm")[0], "mi-semestre-octobre-2025-avino.pdf");
});

test("un final 2026 ajouté devient le modèle", () => {
  const db = new Map(DB).set("final-2026-avino.pdf", { kind: "final", year: 2026 });
  assert.equal(modelAnnales([...COURSE, "final-2026-avino.pdf"], "final", db)[0], "final-2026-avino.pdf");
});

test("base sans type ni année : repli sur le nom", () => {
  const empty = new Map(COURSE.map((f) => [f, { kind: null, year: null } as AnnaleMeta]));
  assert.deepEqual(modelAnnales(COURSE, "final", empty), modelAnnales(COURSE, "final"));
  // L'année de la base l'emporte sur celle du nom, son genre aussi.
  const moved = new Map<string, AnnaleMeta>([["phys-114-final-2017.pdf", { kind: null, year: 2027 }]]);
  assert.equal(modelAnnales(COURSE, "final", moved)[0], "phys-114-final-2017.pdf");
});

test("genre inconnu après le genre demandé connu, même plus récent ; que des inconnus : le plus récent", () => {
  assert.deepEqual(modelAnnales(["notes-2026.pdf", "Final 2020.pdf"], "final"), ["Final 2020.pdf", "notes-2026.pdf"]);
  assert.deepEqual(modelAnnales(["phys-201a-2020.pdf", "phys-201a-2022.pdf"], "final"), ["phys-201a-2022.pdf", "phys-201a-2020.pdf"]);
});
