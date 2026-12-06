/** Palette ⌘K et raccourcis de la console : ce qu'on trouve en tapant, où mène chaque commande, la séquence « g ». */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buildCommands, filterCommands, goTarget, type Command } from "../lib/admin/commands";

const base = { pathname: "/admin/revenus", search: "p=7d&cmp=prev", tools: [{ label: "Stripe", href: "https://dashboard.stripe.com" }], presets: [{ id: "inscriptions", title: "Inscriptions par jour" }] };
const hrefOf = (c: Command | undefined) => (c && "href" in c.run ? c.run.href : null);

test("taper filtre sans accents ni casse, le début du libellé d'abord", () => {
  const cmds = buildCommands(base);
  const found = filterCommands(cmds, "retent");
  assert.equal(found[0]?.label, "Rétention");
  assert.equal(filterCommands(cmds, "SANTE")[0]?.label, "Santé");
  assert.deepEqual(filterCommands(cmds, "zzz"), []);
  assert.equal(filterCommands(cmds, "").length, cmds.length);
  // Plusieurs mots : tous doivent se trouver.
  assert.equal(filterCommands(cmds, "periode 90")[0]?.label, "Période : 90 derniers jours");
});

test("une page garde la période et la comparaison ; une période garde le reste de l'URL", () => {
  const cmds = buildCommands(base);
  assert.equal(hrefOf(cmds.find((c) => c.label === "Cockpit")), "/admin?p=7d&cmp=prev");
  assert.equal(hrefOf(cmds.find((c) => c.label === "Période : 90 derniers jours")), "/admin/revenus?p=90d&cmp=prev");
  assert.equal(hrefOf(cmds.find((c) => c.label === "Période : 30 derniers jours")), "/admin/revenus?cmp=prev", "30 j est le défaut, absent de l'URL");
  assert.equal(hrefOf(cmds.find((c) => c.label === "Requête : Inscriptions par jour")), "/admin/donnees?exemple=inscriptions");
  assert.equal(cmds.find((c) => c.label === "Stripe")?.run.kind, "external");
});

test("pas de commande de période sur une page sans barre de période", () => {
  const cmds = buildCommands({ ...base, pathname: "/admin/donnees", search: "" });
  assert.equal(cmds.some((c) => c.group === "Période"), false);
  assert.equal(buildCommands({ ...base, pathname: "/admin/comptes/u1", search: "" }).some((c) => c.group === "Période"), false);
});

test("« g » puis une lettre mène à la page, dans la seconde et demie seulement", () => {
  assert.equal(goTarget({ key: "g", at: 1000 }, "d", 1500), "/admin/donnees");
  assert.equal(goTarget({ key: "g", at: 1000 }, "c", 1200), "/admin");
  assert.equal(goTarget({ key: "g", at: 1000 }, "d", 3000), null);
  assert.equal(goTarget({ key: "x", at: 1000 }, "d", 1100), null);
  assert.equal(goTarget(null, "d", 1100), null);
  assert.equal(goTarget({ key: "g", at: 1000 }, "z", 1100), null);
});

test("chaque page a sa propre lettre après G", async () => {
  const { ADMIN_NAV } = await import("../lib/admin/nav");
  const keys = ADMIN_NAV.map((n) => n.key);
  assert.equal(new Set(keys).size, keys.length, keys.join(", "));
});

