// Régénère .ci/tests-rapides.txt : les tests unitaires que la CI GitHub joue à
// chaque PR (le reste tourne dans `npm run ci:local`). Depuis le dossier cortex :
//   node .ci/tests-rapides.mjs .ci-local/<run>/durees-tests.json [budget-ms]
// Entrée : le JSON du reporter .ci/duree-tests.mjs d'un `npm run ci:local` vert.
// Retenus, du plus rapide au plus lent, jusqu'au budget (défaut 45 s mesurées sur le
// Mac, ≈ 2 min sur un runner GitHub à 2 vCPU) : les fichiers sans échec qui ne
// citent ni Postgres réel ni outil système absent du runner sans apt (poppler,
// tesseract, tectonic, client Postgres, Python…). Chaque fichier coûte en plus
// le démarrage de son processus (tsx), compté forfaitairement.
import fs from "node:fs";
import path from "node:path";

const [, , entree, budgetArg] = process.argv;
if (!entree) {
  console.error("usage : node .ci/tests-rapides.mjs <durees-tests.json> [budget-ms]");
  process.exit(2);
}
const BUDGET_MS = Number(budgetArg ?? 45_000);
const DEMARRAGE_MS = 350;
// Un fichier qui cite l'un de ces mots dépend d'un service ou d'un binaire que le
// job léger n'installe pas (ou appelle la vraie CLI claude en local).
const EXTERNE = /(?<![\w-])(pdftotext|pdftoppm|pdfinfo|tesseract|tectonic|pg_dump|pg_restore|psql|python3?|sympy|pyodide|unshare|docker|CORTEX_TEST_PG_URL|CORTEX_BENCH_PG_URL|E2E_DATABASE_URL)(?![\w-])/i;
const EXCLUS = new Set(["tests/llm-authorization.test.ts"]);

const durees = JSON.parse(fs.readFileSync(entree, "utf8"));
const candidats = Object.entries(durees)
  .filter(([f, d]) => d.fail === 0 && d.tests > 0 && !EXCLUS.has(f) && fs.existsSync(f))
  .filter(([f]) => !EXTERNE.test(fs.readFileSync(f, "utf8")))
  .map(([f, d]) => ({ f, cout: d.ms + DEMARRAGE_MS }))
  .sort((a, b) => a.cout - b.cout);

const retenus = [];
let total = 0;
for (const c of candidats) {
  if (total + c.cout > BUDGET_MS) break;
  retenus.push(c.f);
  total += c.cout;
}
retenus.sort();

const sortie = path.join(path.dirname(new URL(import.meta.url).pathname), "tests-rapides.txt");
fs.writeFileSync(
  sortie,
  [
    "# Tests unitaires joués par la CI GitHub (job ci) à chaque PR. Généré par",
    "# .ci/tests-rapides.mjs depuis les durées d'un `npm run ci:local` : ne pas éditer à la main.",
    `# ${retenus.length} fichiers sur ${Object.keys(durees).length}, ≈ ${Math.round(total / 1000)} s sur la machine de mesure.`,
    ...retenus,
    "",
  ].join("\n"),
);
console.log(`${retenus.length} fichiers retenus (≈ ${Math.round(total / 1000)} s mesurées) → ${path.relative(process.cwd(), sortie)}`);
