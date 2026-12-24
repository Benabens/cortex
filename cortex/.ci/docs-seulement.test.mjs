import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { estDocumentation, seulementDocs } from './docs-seulement.mjs';

test('documentation : docs/, cortex/docs/ et les .md de premier niveau', () => {
  for (const f of [
    'docs/perf/BOUCLE-MOTEUR.md',
    'docs/admin/capture.png',
    'cortex/docs/MCP.md',
    'cortex/docs/examlayout/us-mcq-releve.json',
    'cortex/docs/gabarits/epfl.png',
    'README.md',
    'ARCHITECTURE.md',
    'cortex/e2e/RAPPORT-CHARGE.md',
    'cortex/.ci/README.md',
    '.railway/README.md',
  ]) {
    assert.equal(estDocumentation(f), true, f);
  }
});

test('code : ce que lisent le code ou les tests reste du code', () => {
  for (const f of [
    'DEPLOY.md', // tests/pg-dump-version.test.ts
    'cortex/docs/annuaires/chatgpt-plugin/plugin.json', // tests/chatgpt-plugin.test.ts
    'cortex/lib/method/playbook/common.md',
    'cortex/scripts/review-demo/notes/README.md',
    'cortex/tests/fixtures/cours/notes.md',
    'cortex/lib/program.ts',
    '.github/workflows/ci.yml',
    'cortex/.ci/tests-rapides.txt',
    'cortex/public/logo.png',
    'Dockerfile',
    '',
  ]) {
    assert.equal(estDocumentation(f), false, f || '(vide)');
  }
});

test('seulementDocs : vrai seulement si tout est documentation, faux sur une liste vide', () => {
  assert.equal(seulementDocs(['docs/a.md', 'README.md']), true);
  assert.equal(seulementDocs(['docs/a.md', 'cortex/lib/program.ts']), false);
  assert.equal(seulementDocs([]), false);
  assert.equal(seulementDocs(['', '  ']), false);
});

test('ligne de commande : lit les chemins sur stdin, écrit docs=true|false', () => {
  const script = fileURLToPath(new URL('./docs-seulement.mjs', import.meta.url));
  const run = (input) => spawnSync(process.execPath, [script], { input, encoding: 'utf8' });
  assert.equal(run('docs/a.md\nREADME.md\n').stdout.trim(), 'docs=true');
  assert.equal(run('docs/a.md\ncortex/lib/x.ts\n').stdout.trim(), 'docs=false');
  assert.equal(run('').stdout.trim(), 'docs=false');
});
