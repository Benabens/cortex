/** CONSOLE ADMIN — mise en forme : écarts (points pour un taux, % sinon) et graduations rondes. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { formatDelta, formatValue, niceTicks } from "../lib/admin/present";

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
  assert.equal(formatValue("rate", 0.5), "50 %".replace(" ", " "));
});

test("graduations rondes, zéro compris", () => {
  assert.deepEqual(niceTicks([0, 30, 60]), [0, 20, 40, 60]);
  assert.deepEqual(niceTicks([0, 0, 0]), [0, 1]);
  assert.deepEqual(niceTicks([-12, 40]), [-20, 0, 20, 40]);
  assert.deepEqual(niceTicks([0, 0.5, 1]), [0, 0.25, 0.5, 0.75, 1]);
});
