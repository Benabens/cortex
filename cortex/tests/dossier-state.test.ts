/**
 * Choix d'état de la page Dossier matière (B24, D9) — fonction pure (lib/method/folder-view),
 * sans rendu ni réseau : sans cours, chargement, dossier vide (méthode ouverte ou fermée pour
 * ce compte), dossier déjà rempli (notes d'un ancien abonné à montrer malgré tout).
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { dossierState } from "../lib/method/dossier-state";

const entry = {
  path: "notes/avancement.md", type: "avancement" as const, folder: "notes" as const,
  semaine: null, updated_at: "2026-12-01 00:00:00", key: true,
};

test("dossierState : sans cours", () => {
  assert.equal(dossierState(true, "", null), "no_course");
});

test("dossierState : cours pas encore prêt ou chargement en cours — neutre, loading/erreur décident ensuite", () => {
  assert.equal(dossierState(false, "", null), "loaded");
  assert.equal(dossierState(true, "c1", null), "loaded");
});

test("dossierState : dossier vide — connecter l'assistant si la méthode est ouverte, Pro si elle est fermée", () => {
  assert.equal(dossierState(true, "c1", { notes: [], method: { allowed: true } }), "connect");
  assert.equal(dossierState(true, "c1", { notes: [], method: { allowed: false } }), "pro_locked");
});

test("dossierState : notes déjà synchronisées — on les montre, méthode ouverte ou pas (D9 : lire reste permis)", () => {
  assert.equal(dossierState(true, "c1", { notes: [entry], method: { allowed: true } }), "loaded");
  assert.equal(dossierState(true, "c1", { notes: [entry], method: { allowed: false } }), "loaded");
});
