/**
 * LE PLAYBOOK (B2) — ce que l'assistant de l'étudiant lit au début de chaque séance.
 *
 * Verrouillé : chaque rôle a le contenu minimal de la spec (mission, ce qu'il lit en premier, ce qu'il
 * écrit en dernier, ce qu'il ne fait jamais, à qui il passe la main) ; les 8 principes et les 8 formats
 * y sont ; tout nom d'outil cité existe dans le registre (une consigne qui appelle un outil absent fait
 * échouer l'assistant chez l'étudiant) ; aucun établissement nommé hors préréglages et exemples de plateformes.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { journalEntry, rankedRules } from "../lib/method/error-log";
import { ROLES, nightTaskText, playbookFor, presetFor } from "../lib/method/playbook";
import { TOOLS } from "../lib/mcp/registry";

const DIR = path.join(process.cwd(), "lib", "method", "playbook");
const files = fs.readdirSync(DIR).filter((f) => f.endsWith(".md"));

/** Identifiants snake_case du playbook qui ne sont pas des outils (champs de sortie, noms de fichiers). */
const NOT_TOOLS = new Set(["night_task", "to_pull", "base_hash", "next_offset", "upload_url", "confirmation_token", "cortex_course", "genere_par", "journal_entry", "error_log", "what_comes_up", "onboarding_steps_done"]);

test("chaque rôle a le contenu minimal de la spec, et le compte rendu standard est commun", () => {
  for (const role of ROLES) {
    const text = playbookFor(role);
    for (const part of ["**Mission**", "**Never**"]) assert.ok(text.includes(part), `${role} : ${part}`);
    if (role !== "onboarding") assert.match(text, /\*\*Read first\*\*/, `${role} : lit en premier`);
    assert.match(text, /\*\*Write last\*\*/, `${role} : écrit en dernier`);
    assert.match(text, /\*\*Hand over\*\*/, `${role} : passe la main`);
    assert.match(text, /\*\*Done\*\*: …\n\*\*Next\*\*: …\n\*\*Blockers\*\*/, `${role} : compte rendu fait · suite · bloquants`);
  }
});

test("les 8 principes et les 8 formats de révision, avec leur « quand »", () => {
  const common = fs.readFileSync(path.join(DIR, "common.md"), "utf8");
  assert.equal([...common.matchAll(/^\d\. \*\*/gm)].length, 8);
  const formats = fs.readFileSync(path.join(DIR, "formats.md"), "utf8");
  assert.equal([...formats.matchAll(/^\d\. \*\*/gm)].length, 8);
  assert.equal([...formats.matchAll(/\*When\*/g)].length, 8);
  assert.match(playbookFor("lecture"), /revision formats/);
});

test("tout outil cité par le playbook existe dans le registre", () => {
  const tools = new Set(TOOLS.map((t) => t.name));
  for (const f of files) {
    const text = fs.readFileSync(path.join(DIR, f), "utf8");
    for (const [id] of text.matchAll(/\b[a-z]+(?:_[a-z]+)+\b/g)) {
      assert.ok(tools.has(id) || NOT_TOOLS.has(id), `${f} cite « ${id} », absent du registre`);
    }
  }
});

test("aucun établissement nommé dans les consignes générales ; préréglage par alias, sans sa ligne d'alias", () => {
  const presetsDir = path.join(DIR, "presets");
  const presets = fs.readdirSync(presetsDir).filter((f) => f.endsWith(".md"));
  assert.ok(presets.length > 0);
  for (const p of presets) {
    const aliases = /^aliases:\s*(.+)$/m.exec(fs.readFileSync(path.join(presetsDir, p), "utf8"))![1].split(",").map((a) => a.trim()).filter(Boolean);
    // Le nom d'un établissement ne vit que dans son préréglage.
    for (const f of files) {
      const text = fs.readFileSync(path.join(DIR, f), "utf8").toLowerCase();
      for (const a of aliases) assert.ok(!text.includes(a), `${f} nomme « ${a} » (préréglage ${p})`);
    }
    const got = presetFor(`  ${aliases[0].toUpperCase()}  `);
    assert.equal(got?.id, p.replace(/\.md$/, ""));
    assert.doesNotMatch(got!.text, /^aliases:/m);
  }
  assert.equal(presetFor(undefined), null);
  assert.equal(presetFor("Université de Nulle-Part"), null);
  assert.ok(nightTaskText().length > 100);
});

test("journal d'erreurs : la ligne de reveal_solution n'a pas de règle (⇒ ?), le playbook fait écrire la règle avant de la coller", () => {
  const line = journalEntry({ day: "2026-12-02", sheet: { title: "Serie 1" }, n: 2, wrote: "0.6", expected: "0.4", rule: "" });
  assert.match(line, /⇒ \? \(×1\)$/);
  assert.deepEqual(rankedRules(line), [], "telle quelle, la ligne ne compte pas dans le journal");
  assert.match(playbookFor("exercises"), /“⇒ \?”[^.]*rule[^.]*with the student/i, "le playbook dit de remplacer ⇒ ? par la règle");
});
