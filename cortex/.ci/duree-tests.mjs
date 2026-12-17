// Reporter node:test : durée cumulée des tests de premier niveau, par fichier,
// et fichiers en échec. Écrit un JSON { "tests/x.test.ts": { ms, tests, fail } }.
// Sert à `npm run ci:local` (bilan) et à `.ci/tests-rapides.mjs` (liste de la CI GitHub).
//   tsx --test --test-reporter=spec --test-reporter-destination=stdout \
//     --test-reporter=./.ci/duree-tests.mjs --test-reporter-destination=durees.json tests/*.test.ts
import path from "node:path";

export default async function* dureeParFichier(source) {
  const parFichier = {};
  for await (const event of source) {
    if (event.type !== "test:pass" && event.type !== "test:fail") continue;
    const { data } = event;
    if (data.nesting !== 0 || !data.file) continue;
    const fichier = path.relative(process.cwd(), data.file);
    const ligne = (parFichier[fichier] ??= { ms: 0, tests: 0, fail: 0 });
    ligne.ms += data.details?.duration_ms ?? 0;
    ligne.tests += 1;
    if (event.type === "test:fail") ligne.fail += 1;
  }
  for (const ligne of Object.values(parFichier)) ligne.ms = Math.round(ligne.ms);
  yield `${JSON.stringify(parFichier, null, 2)}\n`;
}
