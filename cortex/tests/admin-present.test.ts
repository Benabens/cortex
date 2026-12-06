/** CONSOLE ADMIN — mise en forme : écarts (points pour un taux, % sinon) et graduations rondes. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { counted, formatDelta, formatValue, niceTicks, formatDuration } from "../lib/admin/present";

const sp = (s: string) => s.replace(/\s/g, " ");

test("écart : points pour un taux, pourcentage sinon, « nouveau » depuis zéro", () => {
  assert.equal(formatDelta("rate", 0.5, 1)?.text, "−50 pts");
  assert.equal(formatDelta("rate", 0.42, 0.4)?.text, "+2 pts");
  assert.equal(formatDelta("rate", 0.415, 0.4)?.text, "+1,5 pt");
  assert.equal(sp(formatDelta("money", 60, 30)!.text), "+100 %");
  assert.equal(formatDelta("money", 60, 30)?.tone, "up");
  assert.equal(formatDelta("count", 3, 0)?.tone, "new");
  assert.equal(formatDelta("count", 0, 0)?.text, "±0 %");
  assert.equal(formatDelta("count", 1, null), null);
  // Marge négative qui remonte : hausse, sur la valeur absolue.
  assert.equal(formatDelta("money", -5, -10)?.tone, "up");
});

test("valeurs : tiret quand rien n'est mesurable", () => {
  assert.equal(formatValue("rate", null), "—");
  // Montant au centime, toujours deux décimales : les colonnes s'alignent (« 63,50 $ » sous « 0,00 $ »).
  assert.equal(sp(formatValue("money", 63.5)), "63,50 $");
  assert.equal(sp(formatValue("money", 0)), "0,00 $");
  assert.equal(sp(formatValue("money", 1234, true)), "1 234 $", "graduation d'axe : compacte, sans centimes");
  assert.equal(sp(formatValue("money", 2.5, true)), "2,50 $");
  assert.equal(sp(formatValue("money", 300, true)), "300 $", "graduation ronde : pas de « ,00 »");
  assert.match(sp(formatValue("money", -20, true)), /^[−-]20 \$$/);
  assert.equal(formatValue("rate", 0.5), "50 %".replace(" ", " "));
});

test("graduations rondes, zéro compris", () => {
  assert.deepEqual(niceTicks([0, 30, 60]), [0, 20, 40, 60]);
  assert.deepEqual(niceTicks([0, 0, 0]), [0, 1]);
  assert.deepEqual(niceTicks([-12, 40]), [-20, 0, 20, 40]);
  assert.deepEqual(niceTicks([0, 0.5, 1]), [0, 0.25, 0.5, 0.75, 1]);
  // Un axe qui passe sous zéro ne doit pas afficher « −0 » (le cumul des pas flottants frôle 0 par en dessous).
  assert.ok(niceTicks([-0.3, 0.1]).every((v) => !Object.is(v, -0)));
});

test("un axe de comptes n'a que des graduations entières (jamais « 3 » pour 2,5)", () => {
  assert.deepEqual(niceTicks([0, 10], { integer: true }), [0, 5, 10]);
  assert.deepEqual(niceTicks([0, 3], { integer: true }), [0, 1, 2, 3]);
  assert.deepEqual(niceTicks([0, 0], { integer: true }), [0, 1]);
  assert.ok(niceTicks([0, 13], { integer: true }).every(Number.isInteger));
});

test("un compte suivi de son nom accordé : singulier jusqu'à 1, pluriel dès 2", () => {
  assert.equal(counted(0, "génération", "générations"), "0 génération");
  assert.equal(counted(1, "génération", "générations"), "1 génération");
  assert.equal(counted(10, "génération", "générations"), "10 générations");
  assert.equal(sp(counted(1234, "compte", "comptes")), "1 234 comptes");
});

test("durée lisible : secondes, minutes, heures, jours ; jamais de fausse précision", () => {
  assert.deepEqual(
    [12_000, 59_000, 90_000, 45 * 60_000, 2.5 * 3_600_000, 26 * 3_600_000, 9 * 86_400_000].map(formatDuration),
    ["12 s", "59 s", "2 min", "45 min", "2,5 h", "1 j", "9 j"],
  );
  assert.equal(formatDuration(-5), "0 s");
});
