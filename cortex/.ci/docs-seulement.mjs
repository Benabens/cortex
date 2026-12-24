// Une PR (ou un push sur main) qui ne touche que de la documentation ne relance pas les
// étapes du job `ci` (minutes GitHub Actions comptées, décision de Ben du 23/12/2026).
// Le job démarre quand même et réussit vite : c'est le check REQUIS par la protection de
// main, il doit toujours rendre un résultat (un filtre `paths:` au niveau du workflow le
// laisserait « en attente » pour toujours et bloquerait la fusion).
//
// Usage : liste des chemins modifiés (relatifs à la racine du dépôt) sur l'entrée standard,
// un par ligne → écrit `docs=true` ou `docs=false` sur la sortie standard.
//
// Règle prudente : un fichier n'est « documentation » que s'il est rangé là où aucun code
// ni aucun test ne le lit. Les .md de cortex/lib (playbook de la méthode), de cortex/scripts
// (compte de démo) et DEPLOY.md (lu par tests/pg-dump-version.test.ts) restent du code, comme
// cortex/docs/annuaires/chatgpt-plugin (lu par tests/chatgpt-plugin.test.ts).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const LUS_PAR_LES_TESTS = ['DEPLOY.md', 'cortex/docs/annuaires/chatgpt-plugin/'];

export function estDocumentation(fichier) {
  const f = fichier.trim().replace(/^\.\//, '');
  if (!f) return false;
  if (LUS_PAR_LES_TESTS.some((p) => (p.endsWith('/') ? f.startsWith(p) : f === p))) return false;
  if (f.startsWith('docs/') || f.startsWith('cortex/docs/')) return true;
  if (!f.endsWith('.md')) return false;
  const dossier = path.posix.dirname(f);
  return ['.', 'cortex', 'cortex/e2e', 'cortex/.ci', '.railway', '.github'].includes(dossier);
}

/** Vrai seulement si la liste est non vide et ne contient que de la documentation. */
export function seulementDocs(fichiers) {
  const liste = fichiers.map((f) => f.trim()).filter(Boolean);
  return liste.length > 0 && liste.every(estDocumentation);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const entree = fs.readFileSync(0, 'utf8');
  console.log(`docs=${seulementDocs(entree.split('\n'))}`);
}
