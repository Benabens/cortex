/**
 * PRIX DU 07/12/2026 (génération seule, CORTEX_GEN_MODE=light) : examen 12, QCM 12, exercice 2,
 * le reste inchangé. Coût mesuré : examen écrit 3,65 $ en moyenne (3,81 $ au plus), QCM 3,42 $
 * (3,56 $ au plus), sous 45 % des 12 crédits (≈ 0,914 $ net chacun). Tests sur la grille PAR
 * DÉFAUT : CREDITS_COST_JSON est retirée, sinon elle masquerait les défauts du code.
 *
 * Seams : lib/billing/credits creditCost, lib/jobs costForJob et qcmCompositionFor, lib/legal termsVersion.
 */
import assert from "node:assert/strict";
import { before, test } from "node:test";

before(() => {
  delete process.env.CREDITS_COST_JSON;
});

test("grille par défaut : examen 12, QCM 12, exercice et exercice de labo 2, le reste inchangé", async () => {
  const { creditCost } = await import("../lib/billing/credits");
  const want: Record<string, number> = {
    exam: 1200, qcm: 1200, exercise: 200, "lab-exercise": 200, prepare: 200, blueprint: 100, format: 100, assist: 50,
  };
  for (const [kind, centi] of Object.entries(want)) assert.equal(creditCost(kind), centi, kind);
});

test("taille libre : 6 crédits par tranche de 4 exercices au-delà de 8, 12 crédits par tranche de 26 points de QCM", async () => {
  const { costForJob } = await import("../lib/jobs");
  assert.equal(costForJob("exam"), 1200);
  assert.equal(costForJob("exam", JSON.stringify({ count: 8 })), 1200);
  assert.equal(costForJob("exam", JSON.stringify({ count: 9 })), 1800, "la moitié du prix de l'examen, arrondie au crédit");
  assert.equal(costForJob("exam", JSON.stringify({ count: 13 })), 2400);
  assert.equal(costForJob("qcm"), 1200, "QCM standard : 20 QCM + 3 ouvertes = 26 points");
  assert.equal(costForJob("qcm", JSON.stringify({ count: 40, openCount: 0 })), 2400);
  assert.equal(costForJob("exercise"), 200);
  assert.equal(costForJob("series"), 200, "préparation d'une feuille au tarif de la préparation");
});

test("examen payé 12 crédits qui tombe sur un format QCM : un QCM standard entier, jamais plus", async () => {
  const { costForJob, qcmCompositionFor } = await import("../lib/jobs");
  const paid = costForJob("exam");
  assert.deepEqual(qcmCompositionFor(paid, 20, 3), { count: 20, open: 3 }, "même prix : le QCM standard tient");
  assert.deepEqual(qcmCompositionFor(paid, 40, 0), { count: 26, open: 0 }, "40 QCM demandés : ramenés aux 26 points payés");
  assert.deepEqual(qcmCompositionFor(costForJob("exam", JSON.stringify({ count: 12 })), 40, 0), { count: 26, open: 0 },
    "18 crédits ne paient pas une 2ᵉ unité de 12");
});

test("CGV : la version par défaut est celle du 07/12/2026", async () => {
  const { termsVersion } = await import("../lib/legal");
  assert.equal(termsVersion({}), "2026-12-07");
  assert.equal(termsVersion({ LEGAL_TERMS_VERSION: "2026-11-25" }), "2026-11-25", "la variable Railway prime toujours");
});
