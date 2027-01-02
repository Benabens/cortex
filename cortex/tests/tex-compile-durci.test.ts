/**
 * Compilation LaTeX durcie — relecture des menaces du 27/12/2026 (S-4, S-5).
 *
 * S-4 : la garde (lib/tex-guard) ne lisait que le PREMIER état du .tex ; les réparations de
 *       compileExamPdf le réécrivaient ensuite sans la repasser. `\in\nombre{}put{…}` passe la
 *       garde, et repairFrenchMacros (qui efface `\nombre{}`) en fait `\input{…}`.
 * S-5 : tectonic sans `--untrusted` compilait quand même ; pdflatex sans `-no-shell-escape`
 *       explicite ; le compilateur héritait de tout l'environnement du serveur.
 *
 * De FAUX compilateurs (CORTEX_TEX_BIN, essayé en premier) notent ce qu'ils reçoivent. Le vrai
 * tectonic de la machine peut passer après eux : les assertions ne portent que sur les faux et
 * sur le .tex resté sur le disque.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, afterEach, test } from "node:test";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-tex-durci-"));
process.env.CORTEX_DATA_DIR = path.join(tmp, "data");
const bins = path.join(tmp, "bins");
fs.mkdirSync(bins, { recursive: true });
after(() => { delete process.env.CORTEX_DATA_DIR; fs.rmSync(tmp, { recursive: true, force: true }); });
afterEach(() => { delete process.env.CORTEX_TEX_BIN; });

const SECRET_KEY = "CORTEX_SECRET_FACTICE_S5";
const SECRET_VAL = "valeur-factice-s5-41c2";

/** Faux compilateur : `--help` (mentionne --untrusted ou non), sinon note args + environnement et échoue à la ligne `line`. */
function fakeCompiler(name: string, opts: { untrusted: boolean; line: number }): { bin: string; argsLog: string; envLog: string } {
  const bin = path.join(bins, name);
  const argsLog = path.join(bins, `${name}.args`);
  const envLog = path.join(bins, `${name}.env`);
  fs.writeFileSync(bin, [
    "#!/bin/sh",
    `if [ "$1" = "--help" ]; then echo "Usage: tectonic [OPTIONS] <INPUT>"; ${opts.untrusted ? `echo "      --untrusted   Untrusted input"; ` : ""}exit 0; fi`,
    `for a in "$@"; do printf '%s\\036' "$a" >> "${argsLog}"; done; printf '\\n' >> "${argsLog}"`,
    // Noms des variables seulement (jamais de valeur dans un journal), plus un témoin de fuite.
    `env | cut -d= -f1 | sort > "${envLog}"`,
    `env | grep -q "${SECRET_VAL}" && echo LEAK_VALUE >> "${envLog}"`,
    `for a in "$@"; do tex="$a"; done`,
    `echo "error: $tex:${opts.line}: Undefined control sequence" >&2`,
    "exit 1",
  ].join("\n") + "\n", { mode: 0o755 });
  process.env.CORTEX_TEX_BIN = bin;
  return { bin, argsLog, envLog };
}

const compileCalls = (argsLog: string) => (fs.existsSync(argsLog) ? fs.readFileSync(argsLog, "utf8").split("\n").filter(Boolean).map((l) => l.split("\u001e").filter(Boolean)) : []);

async function writeTex(base: string, body: string): Promise<string> {
  const { examsDir } = await import("../lib/paths");
  fs.mkdirSync(examsDir(), { recursive: true });
  const abs = path.join(examsDir(), `${base}.tex`);
  fs.writeFileSync(abs, ["\\documentclass{article}", "\\begin{document}", body, "\\end{document}", ""].join("\n"));
  return abs;
}

test("S-4 : une réparation qui ferait apparaître une primitive interdite est refusée, le .tex n'est pas réécrit", async () => {
  const { compileExamPdf } = await import("../lib/exam-latex");
  const { findTexHazards } = await import("../lib/tex-guard");
  const body = "Soit $x\\in\\nombre{}put{fichier-hors-dossier}$.";
  // Le corps passe la garde tel quel : c'est la réparation qui fabrique \input.
  assert.ok(!findTexHazards(body).includes("\\input"), "prémisse : la garde accepte le source d'origine");
  const abs = await writeTex("s4", body);
  fakeCompiler("fake-tectonic-s4", { untrusted: true, line: 3 });
  await assert.rejects(compileExamPdf("s4"), (e: Error) => e.name === "TexHazardError" && /\\input/.test(e.message));
  const onDisk = fs.readFileSync(abs, "utf8");
  assert.doesNotMatch(onDisk, /\\input\b/, "le .tex réparé avec \\input a été écrit (donc compilé)");
  assert.deepEqual(findTexHazards(onDisk).filter((h) => h === "\\input"), []);
});

test("S-4 : une réparation sans danger passe toujours (le \\og sans babel est remplacé)", async () => {
  const { compileExamPdf } = await import("../lib/exam-latex");
  const abs = await writeTex("s4-ok", "Il dit \\og bonjour \\fg{} ici.");
  const fake = fakeCompiler("fake-tectonic-s4-ok", { untrusted: true, line: 3 });
  await compileExamPdf("s4-ok").catch(() => null); // sans vrai moteur derrière, l'échec final est attendu
  assert.ok(compileCalls(fake.argsLog).length >= 2, "la réparation a été tentée puis recompilée");
  // « tapé sous T1 sort en ń : la réparation écrit les guillemets par leur macro.
  const repaired = fs.readFileSync(abs, "utf8");
  assert.match(repaired, /\\guillemotleft\{\}~bonjour~\\guillemotright\{\}/);
  assert.doesNotMatch(repaired, /\\og\b|\\fg\b|[«»]/);
});

test("S-5 : tectonic sans --untrusted n'est jamais lancé sur le source", async () => {
  const { compileExamPdf } = await import("../lib/exam-latex");
  await writeTex("s5-untrusted", "Bonjour.");
  const fake = fakeCompiler("fake-tectonic-ancien", { untrusted: false, line: 3 });
  const err = await compileExamPdf("s5-untrusted").then(() => null, (e: Error) => e);
  assert.deepEqual(compileCalls(fake.argsLog), [], "le tectonic sans --untrusted a compilé le source");
  if (err) assert.doesNotMatch(err.message, /fichier-hors-dossier/);
});

test("S-5 : pdflatex reçoit -no-shell-escape explicite", async () => {
  const { compileExamPdf } = await import("../lib/exam-latex");
  await writeTex("s5-pdflatex", "Bonjour.");
  const fake = fakeCompiler("fake-pdflatex", { untrusted: false, line: 3 });
  await compileExamPdf("s5-pdflatex").catch(() => null);
  const calls = compileCalls(fake.argsLog);
  assert.ok(calls.length >= 1, "le faux pdflatex a été lancé");
  for (const args of calls) assert.ok(args.includes("-no-shell-escape"), `arguments : ${args.join(" ")}`);
});

test("S-5 : le compilateur ne reçoit pas l'environnement du serveur", async () => {
  const { compileExamPdf } = await import("../lib/exam-latex");
  await writeTex("s5-env", "Bonjour.");
  const fake = fakeCompiler("fake-tectonic-env", { untrusted: true, line: 3 });
  process.env[SECRET_KEY] = SECRET_VAL;
  try {
    await compileExamPdf("s5-env").catch(() => null);
  } finally {
    delete process.env[SECRET_KEY];
  }
  const names = fs.readFileSync(fake.envLog, "utf8").split("\n").filter(Boolean);
  assert.ok(!names.includes("LEAK_VALUE"), "la valeur d'une variable du serveur a atteint le compilateur");
  assert.ok(!names.includes(SECRET_KEY), "le nom d'une variable du serveur a atteint le compilateur");
  assert.ok(names.includes("PATH") && names.includes("HOME"), "PATH et HOME restent (cache tectonic, binaires TeX)");
});
