import assert from "node:assert/strict";
import { test } from "node:test";
import { readableName } from "../lib/ux/file-name";

test("nom lisible : sans dossier, extension, code du cours ni tirets bas ; l'année dite à part n'est pas répétée", () => {
  assert.equal(readableName("DEMO-101_final_2025", { courseCode: "DEMO-101", year: 2025 }), "Final");
  assert.equal(readableName("DEMO-101_lecture_notes.md", { courseCode: "DEMO-101" }), "Lecture notes");
  assert.equal(readableName("refs/partiel-orvelle-2021.pdf", { courseCode: "PHYS-101", year: 2021 }), "Partiel orvelle");
  assert.equal(readableName("cs202_midterm_2023.pdf", { courseCode: "CS-202", year: 2023 }), "Midterm");
  assert.equal(readableName("serie-1.pdf"), "Serie 1");
});

test("nom lisible : garde les traits d'union de chiffres et de sigles, ne touche pas un vrai titre", () => {
  assert.equal(readableName("Final_Exam_2024-2025_with_solutions", { year: 2024 }), "Final Exam 2024-2025 with solutions");
  assert.equal(readableName("CS-202", { courseCode: "CS-202" }), "CS-202");
  assert.equal(readableName("Loi semi-définie positive"), "Loi semi-définie positive");
  // Un nom réduit à l'année ou au code reste tel quel plutôt que vide.
  assert.equal(readableName("2023.pdf", { year: 2023 }), "2023");
});

test("nom lisible : un nom décomposé (macOS, « e » + accent) est recomposé", () => {
  assert.equal(readableName("Se\u0301rie_3_corrige\u0301.pdf"), "S\u00e9rie 3 corrig\u00e9");
  assert.equal(readableName("De\u0301riv\u00e9es partielles"), "D\u00e9riv\u00e9es partielles");
});
