/**
 * DÉCOUPAGE PAR PARTIE (chantier semaine-parties) — seams : `lib/method/parts` (module pur : partie, plan des
 * parties, couverture) et `checkNote` (en-tête et nom de fichier). Le raccord avec get_semester_overview est
 * verrouillé dans method-agents.test.ts (vrai client MCP). Matières et contenus inventés.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { checkNote, NOTE_SCHEMA_DOC } from "../lib/method/note-format";
import { comparePart, coverage, parsePart, parsePartsPlan, partFromPath } from "../lib/method/parts";

const defaults = { matiere: "CS-200", mtime: "2026-12-05 10:30:00", today: "2026-12-19" };
const ok = (r: ReturnType<typeof checkNote>) => {
  assert.ok(!("problem" in r), "problem" in r ? `${r.problem.code}: ${r.problem.message}` : "");
  return r as Exclude<typeof r, { problem: unknown }>;
};

test("parsePart : « 2b », « 5C », « 3 » sont des parties (minuscules) ; le reste non", () => {
  assert.equal(parsePart("2b"), "2b");
  assert.equal(parsePart(" 5C "), "5c");
  assert.equal(parsePart("3"), "3");
  for (const bad of ["", "b2", "2bb", "semaine 2", "123", "2b3", "-", "x"]) assert.equal(parsePart(bad), null, bad);
});

test("comparePart : 1a < 1b < 2 < 2a < 10a ; l'ordre est numérique puis alphabétique", () => {
  const sorted = ["10a", "2a", "1b", "2", "1a"].sort(comparePart);
  assert.deepEqual(sorted, ["1a", "1b", "2", "2a", "10a"]);
});

test("partFromPath : déduit une partie du nom d'un fichier de cours, sans deviner ailleurs", () => {
  assert.equal(partFromPath("cours-2b.md", "cours"), "2b");
  assert.equal(partFromPath("cours/2b-limites.md", "cours"), "2b");
  assert.equal(partFromPath("cours/partie-3a-derivees.md", "cours"), "3a");
  assert.equal(partFromPath("notes/partie-4.md", "autre"), "4", "préfixe explicite « partie- » : un chiffre seul suffit");
  assert.equal(partFromPath("cours/chapitre-1c.md", "cours"), "1c");
  // Pas de partie : numéro de semaine, nom libre, autre type de fichier, lettre trop loin.
  // Revue : « 3d » (3D graphics) et « 2e » (2e édition) ne sont pas des parties ; les lettres a-c du découpage courant le sont.
  assert.equal(partFromPath("cours/2c-integrales.md", "cours"), "2c");
  for (const [p, t] of [["cours/3d-graphics.md", "cours"], ["cours/2e-edition.md", "cours"], ["cours-s05.md", "cours"], ["cours/2-intro.md", "cours"], ["fiches/2b.md", "fiche"], ["series/serie-2b.md", "serie"], ["cours/zoo.md", "cours"], ["cours/2z-x.md", "cours"]] as const) {
    assert.equal(partFromPath(p, t), null, p);
  }
});

test("parsePartsPlan : « 1a:1, 1b:1, 2a:2 » en parties → semaines ; une entrée illisible est ignorée", () => {
  const plan = parsePartsPlan("1a:1, 1b:1; 2a:2\n2B : 3 junk 3:x");
  assert.deepEqual([...plan!.entries()], [["1a", 1], ["1b", 1], ["2a", 2], ["2b", 3]]);
  assert.equal(parsePartsPlan(""), null);
  assert.equal(parsePartsPlan("rien d'utile"), null);
  assert.equal(parsePartsPlan(undefined), null);
});

test("coverage : plan 1a:1,1b:1,2a:2,2b:3, semaine 5, notes jusqu'à 2b → couverte semaine 3, retard 2", () => {
  const plan = parsePartsPlan("1a:1,1b:1,2a:2,2b:3");
  assert.deepEqual(coverage({ plan, coveredPart: "2b", currentWeek: 5 }), { covered_week: 3, behind_parts: 0, expected_part: "2b" });
});

test("coverage : en retard en parties — plan jusqu'à 3a:4, semaine 5, notes jusqu'à 2a → 2 parties de retard", () => {
  const plan = parsePartsPlan("1a:1,1b:1,2a:2,2b:3,3a:4,3b:6");
  assert.deepEqual(coverage({ plan, coveredPart: "2a", currentWeek: 5 }), { covered_week: 2, behind_parts: 2, expected_part: "3a" });
});

test("coverage : deux parties la même semaine — la semaine n'est couverte que quand toutes le sont (plus de contradiction avec les parties)", () => {
  const plan = parsePartsPlan("1a:1,1b:1,2a:2");
  assert.deepEqual(coverage({ plan, coveredPart: "1a", currentWeek: 1 }), { covered_week: 0, behind_parts: 1, expected_part: "1b" });
  assert.deepEqual(coverage({ plan, coveredPart: "1b", currentWeek: 1 }), { covered_week: 1, behind_parts: 0, expected_part: "1b" });
});

test("parsePartsPlan : « 123a:4 » n'est pas lu « 23a:4 » ; une semaine hors 1-20 est ignorée", () => {
  assert.deepEqual([...parsePartsPlan("123a:4, 1a:1, 2a:99, 3a:0")!.entries()], [["1a", 1]]);
});

test("coverage : sans plan, jamais un faux chiffre (aucune semaine, aucun retard)", () => {
  assert.deepEqual(coverage({ plan: null, coveredPart: "2b", currentWeek: 5 }), { covered_week: null, behind_parts: null, expected_part: null });
});

test("coverage : partie absente du plan → pas de semaine devinée, mais les parties prévues après elle comptent", () => {
  const plan = parsePartsPlan("1a:1,2a:2,3a:4");
  assert.deepEqual(coverage({ plan, coveredPart: "1b", currentWeek: 5 }), { covered_week: null, behind_parts: 2, expected_part: "3a" });
});

test("coverage : aucune note avec partie, ou semaine du semestre inconnue → rien", () => {
  const plan = parsePartsPlan("1a:1,1b:2");
  assert.deepEqual(coverage({ plan, coveredPart: null, currentWeek: 5 }), { covered_week: null, behind_parts: null, expected_part: null });
  assert.deepEqual(coverage({ plan, coveredPart: "1a", currentWeek: null }), { covered_week: 1, behind_parts: null, expected_part: null });
});

test("en-tête : « partie: 2b » est acceptée sans avertissement et rendue", () => {
  const r = ok(checkNote("cours/limites.md", "---\nmatiere: CS-200\ntype: cours\npartie: 2b\nmaj: 2026-12-01\n---\n# Limites", defaults));
  assert.equal(r.header.partie, "2b");
  assert.equal(r.header.semaine, null);
  assert.deepEqual(r.warnings, []);
});

test("en-tête : « semaine: 2b » est toléré comme une partie, sans avertissement", () => {
  const r = ok(checkNote("notes/avancement.md", "---\ntype: avancement\nsemaine: 2b\n---\n# Avancement", defaults));
  assert.equal(r.header.partie, "2b");
  assert.equal(r.header.semaine, null);
  assert.deepEqual(r.warnings, []);
});

test("en-tête : une semaine numérique garde son sens ; semaine et partie peuvent coexister", () => {
  const w = ok(checkNote("notes/avancement.md", "---\ntype: avancement\nsemaine: 3\n---\n", defaults));
  assert.deepEqual([w.header.semaine, w.header.partie, w.warnings], [3, null, []]);
  const both = ok(checkNote("notes/avancement.md", "---\ntype: avancement\nsemaine: 3\npartie: 2a\n---\n", defaults));
  assert.deepEqual([both.header.semaine, both.header.partie, both.warnings], [3, "2a", []]);
});

test("en-tête : « chapitre: 4 » est un alias de partie ; une valeur illisible est un avertissement, la partie est alors déduite du nom", () => {
  assert.equal(ok(checkNote("cours/x.md", "---\nchapitre: 4\n---\n", defaults)).header.partie, "4");
  const bad = ok(checkNote("cours/2b-limites.md", "---\npartie: banane\n---\n", defaults));
  assert.equal(bad.header.partie, "2b", "repli sur le nom du fichier");
  assert.equal(bad.warnings.length, 1);
  assert.equal(bad.warnings[0].code, "header_invalid");
});

test("nom de fichier : sans en-tête, cours-2b.md donne la partie 2b ; l'en-tête l'emporte ; hors cours, rien", () => {
  assert.equal(ok(checkNote("cours-2b.md", "# Cours 2b", defaults)).header.partie, "2b");
  assert.equal(ok(checkNote("cours-2b.md", "---\npartie: 3a\n---\n", defaults)).header.partie, "3a");
  assert.equal(ok(checkNote("series/serie-2b.md", "# Série", defaults)).header.partie, null);
});

test("le schéma documenté parle de la partie", () => {
  assert.match(NOTE_SCHEMA_DOC, /partie: <part/);
});
