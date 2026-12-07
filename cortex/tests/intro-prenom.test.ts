/** Prénom de l'intro (/bienvenue) : Google le livre parfois en minuscules (« Salut benjamin. »). */
import assert from "node:assert/strict";
import { test } from "node:test";
import { capitalizeFirstName, firstNameOf } from "@/lib/onboarding/first-name";

test("majuscule à l'initiale de chaque partie, le reste intact", () => {
  assert.equal(capitalizeFirstName("benjamin"), "Benjamin");
  assert.equal(capitalizeFirstName("jean-pierre"), "Jean-Pierre");
  assert.equal(capitalizeFirstName("marie claire"), "Marie Claire");
  assert.equal(capitalizeFirstName("élodie"), "Élodie");
  assert.equal(capitalizeFirstName("d'arcy"), "D'Arcy");
  assert.equal(capitalizeFirstName("McKenzie"), "McKenzie");
  assert.equal(capitalizeFirstName("JEAN-pierre"), "JEAN-Pierre");
  assert.equal(capitalizeFirstName("Benjamin"), "Benjamin");
});

test("prénom affiché = premier mot du nom, capitalisé ; null sans nom", () => {
  assert.equal(firstNameOf("benjamin abensur"), "Benjamin");
  assert.equal(firstNameOf("  jean-pierre dupont "), "Jean-Pierre");
  assert.equal(firstNameOf(""), null);
  assert.equal(firstNameOf("   "), null);
  assert.equal(firstNameOf(null), null);
  assert.equal(firstNameOf(undefined), null);
  assert.equal(firstNameOf("a".repeat(60))?.length, 40);
});
