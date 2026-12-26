/**
 * FORMAT DES NOTES, VERSION TOLÉRANTE (chantier sync-format) — seam : `checkNote` / `normalizeNotePath`
 * (lib/method/note-format), module pur. Matières et contenus inventés.
 *   2. tout sous-dossier sain est accepté (type « autre ») ;
 *   3. README.md de n'importe quel dossier = type readme, sans avertissement ;
 *   4. l'en-tête YAML est facultatif : type, matière, semaine et date sont déduits.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { checkNote, normalizeNotePath, NOTE_SCHEMA_DOC, NOTE_TYPES } from "../lib/method/note-format";

const ok = (r: ReturnType<typeof checkNote>) => {
  assert.ok(!("problem" in r), "problem" in r ? `${r.problem.code}: ${r.problem.message}` : "");
  return r as Exclude<typeof r, { problem: unknown }>;
};
const defaults = { matiere: "CS-200", mtime: "2026-12-05 10:30:00", today: "2026-12-19" };

test("point 2 : un sous-dossier libre est accepté (entrainement-asm/README.md), type readme", () => {
  const r = ok(checkNote("entrainement-asm/README.md", "# Entraînement assembleur\n", defaults));
  assert.equal(r.path, "entrainement-asm/README.md");
  assert.equal(r.header.type, "readme");
  const free = ok(checkNote("entrainement-asm/exo1.md", "# Exo 1\n", defaults));
  assert.equal(free.header.type, "autre", "un fichier d'un dossier libre = autre");
});

test("point 2 : les refus de sécurité restent (.., absolu, caché, caractères interdits, profondeur, binaire, taille, non-markdown)", () => {
  for (const bad of ["../x.md", "/etc/x.md", "C:/x.md", "libre/.cache/x.md", ".prive/x.md", "libre/a<b.md", "a/b/c/d/e.md"]) {
    const r = normalizeNotePath(bad);
    assert.ok("problem" in r && r.problem.code === "path_invalid", bad);
  }
  const pdf = normalizeNotePath("libre/x.pdf");
  assert.ok("problem" in pdf && pdf.problem.code === "not_markdown");
  const bin = checkNote("libre/x.md", "\u0000\u0001\u0002\u0003\u0004", defaults);
  assert.ok("problem" in bin && bin.problem.code === "binary");
  const big = checkNote("libre/x.md", "a".repeat(201 * 1024), defaults);
  assert.ok("problem" in big && big.problem.code === "too_large");
});

test("point 2 : à la racine, tout .md est accepté (README.md = readme, le reste = autre)", () => {
  assert.equal(ok(checkNote("README.md", "# CS-200", defaults)).header.type, "readme");
  assert.equal(ok(checkNote("brouillon.md", "# idées", defaults)).header.type, "autre");
});

test("point 3 : README.md de annales/ et series/ avec « type: readme » passe sans avertissement ; sans en-tête, type readme", () => {
  const head = (type: string) => `---\nmatiere: CS-200\ntype: ${type}\nsemaine: -\nmaj: 2026-12-01\n---\n\n# Annales\n`;
  for (const p of ["annales/README.md", "series/README.md", "cours/README.md", "fiches/README.md", "notes/README.md"]) {
    const r = ok(checkNote(p, head("readme"), defaults));
    assert.equal(r.header.type, "readme", p);
    assert.deepEqual(r.warnings, [], `${p} : aucun avertissement`);
    assert.equal(ok(checkNote(p, "# sans en-tête", defaults)).header.type, "readme", `${p} sans en-tête`);
  }
});

test("point 3 : la liste des types de NOTE_SCHEMA_DOC est celle de NOTE_TYPES (sauf conflit), serie et annale comprises", () => {
  const line = NOTE_SCHEMA_DOC.split("\n").find((l) => l.startsWith("type:")) ?? "";
  for (const t of NOTE_TYPES.filter((x) => x !== "conflit")) assert.ok(line.includes(t), `${t} dans « ${line} »`);
  assert.match(NOTE_SCHEMA_DOC, /optional/i, "l'en-tête est dit facultatif");
});

test("point 4 : sans en-tête, type déduit du chemin, matière du cours, semaine aucune, maj = mtime", () => {
  const cases: Array<[string, string]> = [
    ["cours/cours-s3.md", "cours"], ["notes/cours-s03.md", "cours"], ["cours-s4.md", "cours"],
    ["series/prep-serie2.md", "preparation"], ["prep-final.md", "preparation"], ["series/serie2-preparation.md", "preparation"],
    ["series/serie2.md", "serie"], ["annales/final-2024.md", "annale"], ["fiches/bayes.md", "fiche"], ["cours/chap1.md", "cours"],
    ["notes/avancement.md", "avancement"], ["notes/journal-erreurs.md", "journal-erreurs"],
    ["entrainement-asm/exo.md", "autre"], ["notes/idees.md", "autre"],
  ];
  for (const [p, type] of cases) {
    const r = ok(checkNote(p, "# Titre\ntexte", defaults));
    assert.deepEqual(r.header, { matiere: "CS-200", type, semaine: null, partie: null, maj: "2026-12-05" }, p);
    assert.deepEqual(r.warnings, [], `${p} : un en-tête absent n'est pas un avertissement`);
  }
});

test("point 4 : sans mtime, maj = le jour courant", () => {
  const r = ok(checkNote("fiches/x.md", "# x", { matiere: "CS-200", today: "2026-12-19" }));
  assert.equal(r.header.maj, "2026-12-19");
  assert.match(ok(checkNote("fiches/x.md", "# x")).header.maj, /^\d{4}-\d{2}-\d{2}$/, "même sans rien : un jour valide");
});

test("point 4 : en-tête incomplet = champs manquants déduits ; en-tête présent garde la priorité", () => {
  const r = ok(checkNote("fiches/x.md", "---\ntype: serie\n---\n# x", defaults));
  assert.deepEqual(r.header, { matiere: "CS-200", type: "serie", semaine: null, partie: null, maj: "2026-12-05" });
  assert.equal(r.warnings.length, 1, "type différent de l'habituel pour fiches/ : avertissement conservé");
  const full = ok(checkNote("fiches/x.md", "---\nmatiere: AUTRE\ntype: fiche\nsemaine: 4\nmaj: 2026-11-30\n---\n# x", defaults));
  assert.deepEqual(full.header, { matiere: "AUTRE", type: "fiche", semaine: 4, partie: null, maj: "2026-11-30" });
  assert.deepEqual(full.warnings, []);
});

test("point 4 : une valeur invalide ne refuse plus le fichier : valeur déduite + avertissement", () => {
  const r = ok(checkNote("fiches/x.md", "---\nmatiere: CS-200\ntype: gribouillis\nsemaine: la troisième\nmaj: hier\n---\n# x", defaults));
  assert.deepEqual(r.header, { matiere: "CS-200", type: "fiche", semaine: null, partie: null, maj: "2026-12-05" });
  assert.deepEqual(r.warnings.map((w) => w.code), ["header_invalid", "header_invalid", "header_invalid"]);
  assert.match(r.warnings.map((w) => w.message).join("\n"), /type[\s\S]*semaine[\s\S]*maj/);
  const conflit = ok(checkNote("fiches/x.md", "---\nmatiere: CS-200\ntype: conflit\n---\n# x", defaults));
  assert.equal(conflit.header.type, "fiche", "« conflit » ne s'écrit pas à la main");
});

test("rétrocompatibilité : l'ancien en-tête complet donne le même résultat qu'avant", () => {
  const r = ok(checkNote("notes/avancement.md", "---\nmatiere: PROB-1\ntype: avancement\nsemaine: 7\nmaj: 2026-12-01T10:00\n---\n\n# Avancement\n", defaults));
  assert.deepEqual(r, { path: "notes/avancement.md", header: { matiere: "PROB-1", type: "avancement", semaine: 7, partie: null, maj: "2026-12-01" }, warnings: [] });
  const unusual = ok(checkNote("notes/ce-qui-tombe.md", "---\nmatiere: P\ntype: fiche\nsemaine: -\nmaj: 2026-12-01\n---\n", defaults));
  assert.deepEqual(unusual.warnings.map((w) => w.code), ["header_invalid"]);
});
