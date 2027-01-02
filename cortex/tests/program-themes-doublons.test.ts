/**
 * THÈMES DÉDOUBLÉS (01/01/2027). Une préparation relancée sans nouveau document a fait passer un cours de 11 à
 * 20 thèmes : les notions nouvelles, plus les anciennes « gardées » (#172) qui disaient la même chose sous un
 * autre nom ou un autre découpage ; le statut « vu » de l'étudiant restait sur les anciennes.
 *
 * Voulu, sans aucun appel de plus au modèle :
 *  1. une notion renommée ou redécoupée est rapprochée de la nouvelle par ses PREUVES (exercices d'annale,
 *     séries, exercices de série, sections), le nom n'étant qu'un indice ; découpe en deux et réunion de deux ;
 *  2. l'historique suit (maîtrise, tentatives, échéance, faiblesses, exercices rattachés) ;
 *  3. une notion sans aucun équivalent reste (#172) ; rapprochement incertain : gardée, et dit ;
 *  4. les poids font 100, aucun ancien ne garde de poids ;
 *  5. un cours déjà dédoublé se répare à sa prochaine préparation ;
 *  6. deux préparations de suite aux réponses différentes donnent les mêmes thèmes et le même historique.
 * Postgres réel : tests/program-themes-doublons-pg.test.ts.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { FAKE_MODEL_ENV, createCourse, startFakeModel } from "./helpers/themes-doublons";
import { assertDoubledCourseRepaired, assertRenamedAndResplitFollowed, assertStableAcrossPreparations } from "./helpers/themes-doublons-asserts";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-themes-doublons-"));
process.env.CORTEX_DATA_DIR = tmp;
process.env.MAX_COURSES_CREATED_PER_HOUR = "unlimited";

let model: Awaited<ReturnType<typeof startFakeModel>>;
before(async () => { model = await startFakeModel(); });
after(() => {
  model.close();
  for (const k of ["CORTEX_DATA_DIR", "MAX_COURSES_CREATED_PER_HOUR", ...FAKE_MODEL_ENV]) delete process.env[k];
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("points 1, 2, 4 : notions renommées, réunies, découpées → rapprochées par leurs preuves, historique repris, poids à 100", async () => {
  await assertRenamedAndResplitFollowed(await createCourse(), model);
});

test("point 6 : A → B → A sur le même corpus : même nombre de thèmes, même historique", async () => {
  await assertStableAcrossPreparations(await createCourse(), model);
});

test("point 5 : un cours déjà dédoublé se répare à la préparation suivante", async () => {
  await assertDoubledCourseRepaired(await createCourse(), model);
});

test("rapprochement par les preuves (pur) : renommage, découpe, réunion ; oubli et rapprochement incertain gardés", async () => {
  const { successions } = await import("../lib/program-supports");
  const one = (prev: { label: string; keys: string[] }, fresh: { label: string; keys: string[]; anchored?: boolean }[]) => successions([prev], fresh)[0];
  // Renommée sans aucun mot commun : mêmes preuves.
  assert.deepEqual(one({ label: "Particules chargées en champ magnétique", keys: ["series:2#2", "annale:1#1"] }, [{ label: "Mouvement d'une charge dans E et B", keys: ["series:2#2", "annale:1#1"] }]), { label: "Particules chargées en champ magnétique", to: ["Mouvement d'une charge dans E et B"], sure: true });
  // Découpée en deux : chaque nouvelle vient tout entière de l'ancienne.
  assert.deepEqual(one({ label: "Théorème de Gauss", keys: ["series:3#2", "series:3#3", "annale:1#3", "annale:2#4"] }, [
    { label: "Flux : sphère", keys: ["series:3#2", "annale:1#3"] }, { label: "Flux : cylindre", keys: ["series:3#3", "annale:2#4"] }, { label: "Autre", keys: ["series:1#1"] },
  ]).to, ["Flux : sphère", "Flux : cylindre"]);
  // Réunie : deux anciennes dans une nouvelle.
  const merged = successions([{ label: "Conducteurs : projectiles", keys: ["series:2#3", "annale:1#4"] }, { label: "Ordres de grandeur", keys: ["series:3#1", "annale:2#3"] }],
    [{ label: "Conducteurs en équilibre et ordres de grandeur", keys: ["series:2#3", "annale:1#4", "series:3#1", "annale:2#3"] }]);
  assert.deepEqual(merged.map((s) => [s.to, s.sure]), [[["Conducteurs en équilibre et ordres de grandeur"], true], [["Conducteurs en équilibre et ordres de grandeur"], true]]);
  // Réunion inégale, sans mot commun : la nouvelle est faite des deux anciennes.
  const unequal = successions([{ label: "Théorème de Gauss", keys: ["series:3#2", "chapter:1:1#2", "annale:1#3"] }, { label: "Flux : cylindre", keys: ["series:3#3", "annale:2#4"] }],
    [{ label: "Distributions symétriques", keys: ["series:3#2", "chapter:1:1#2", "annale:1#3", "series:3#3", "annale:2#4"] }]);
  assert.deepEqual(unequal.map((s) => s.sure), [true, true]);
  // #172 : une notion oubliée dont les repères sont rangés sous une notion qui garde son nom n'est pas « réunie ».
  const absorbed = one({ label: "PDE: heat equation", keys: ["series:2#3", "chapter:6#2"] }, [{ label: "ODE solved by Fourier series", anchored: true, keys: ["series:2#1", "chapter:6#1", "series:2#3", "chapter:6#2", "annale:1#3", "annale:2#2"] }]);
  assert.equal(absorbed.sure, false, "rapprochement incertain : la notion est gardée");
  assert.deepEqual(absorbed.to, ["ODE solved by Fourier series"]);
  // Même cas quand la notion qui garde son nom cite le chapitre et la série EN BLOC : un bloc n'est pas « fait » d'une section.
  assert.equal(one({ label: "PDE: heat equation", keys: ["series:2#3", "chapter:6#2"] }, [{ label: "ODE solved by Fourier series", anchored: true, keys: ["series:2", "chapter:6", "annale:1#3"] }]).sure, false);
  // Un mot commun (« loi ») sur une seule preuve partagée ne réunit rien.
  assert.equal(one({ label: "Loi de Faraday", keys: ["series:4#2"] }, [{ label: "Loi d'Ohm et circuits", keys: ["series:4#2", "series:5#1", "series:5#2", "annale:1#1"] }]).sure, false);
  // Aucun équivalent : aucun rapprochement.
  assert.deepEqual(one({ label: "Distributions", keys: ["series:2#2"] }, [{ label: "Line integrals", keys: ["series:1#1"] }]).to, []);
  // Une preuve commune isolée ne suffit pas.
  assert.deepEqual(one({ label: "A", keys: ["series:1#1", "series:1#2", "series:1#3", "series:1#4"] }, [{ label: "B", keys: ["series:1#1", "series:2#1", "series:2#2", "series:2#3"] }]).to, []);
  // Le nom reste un indice : le renommage de #216 sans preuve connue.
  assert.deepEqual(one({ label: "Conservative fields and potentials", keys: [] }, [{ label: "Potential fields", keys: ["series:1"] }]), { label: "Conservative fields and potentials", to: ["Potential fields"], sure: true });
});
