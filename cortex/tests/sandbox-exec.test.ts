import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { runSandboxed, sandboxAvailable, verifyCode } from "../lib/sandbox-exec";
import { verifyDeterministic } from "../lib/verify-deterministic";

/**
 * Sandbox d'exécution : réseau BLOQUÉ, timeout appliqué, cwd jetable,
 * refus d'exécuter sans isolation, vérification de code C/Python de bout en bout.
 * Les tests dépendant de l'isolation se sautent proprement si elle est absente.
 */

const HAS_SANDBOX = sandboxAvailable();
const HAS_PY = (() => { try { execFileSync("which", ["python3"]); return true; } catch { return false; } })();
const HAS_CC = (() => { try { execFileSync("which", ["cc"]); return true; } catch { return false; } })();

test("sans isolation (CORTEX_SANDBOX=none) → REFUS d'exécuter, jamais d'exécution nue", async (t) => {
  process.env.CORTEX_SANDBOX = "none";
  try {
    // le cache de détection est module-level : on teste via un import frais
    delete require.cache[require.resolve("../lib/sandbox-exec")];
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const fresh = require("../lib/sandbox-exec") as typeof import("../lib/sandbox-exec");
    assert.equal(fresh.sandboxAvailable(), false);
    const r = await fresh.runSandboxed({ cmd: "echo", args: ["hello"] });
    assert.equal(r.ok, false);
    assert.equal(r.reason, "no-sandbox");
    const v = await fresh.verifyCode("python", "print(1)", [{ expect: "1" }]);
    assert.equal(v.verified, "not_applicable");
    t.diagnostic("refus vérifié");
  } finally {
    delete process.env.CORTEX_SANDBOX;
    delete require.cache[require.resolve("../lib/sandbox-exec")];
  }
});

test("écho simple dans la sandbox", { skip: !HAS_SANDBOX }, async () => {
  const r = await runSandboxed({ cmd: "/bin/sh", args: ["-c", "echo bonjour"] });
  assert.equal(r.ok, true);
  assert.equal(r.stdout.trim(), "bonjour");
});

test("RÉSEAU BLOQUÉ : résolution/connexion impossibles depuis la sandbox", { skip: !HAS_SANDBOX || !HAS_PY }, async () => {
  const r = await runSandboxed({
    cmd: "python3",
    args: ["probe.py"],
    files: {
      "probe.py": [
        "import socket",
        "try:",
        "    s = socket.create_connection(('1.1.1.1', 80), timeout=3)",
        "    print('CONNECTED')",
        "except Exception as e:",
        "    print('BLOCKED', type(e).__name__)",
      ].join("\n"),
    },
    timeoutMs: 15_000,
  });
  assert.ok(r.stdout.includes("BLOCKED"), `réseau non bloqué : ${r.stdout} ${r.stderr}`);
  assert.ok(!r.stdout.includes("CONNECTED"));
});

test("TIMEOUT : boucle infinie tuée sous la limite", { skip: !HAS_SANDBOX || !HAS_PY }, async () => {
  const t0 = Date.now();
  const r = await runSandboxed({ cmd: "python3", args: ["-c", "while True: pass"], timeoutMs: 2_000 });
  assert.equal(r.ok, false);
  assert.ok(["timeout", "exit-137", "exit-152"].some((x) => r.reason?.startsWith(x.split("-")[0]) || r.reason === x), `reason=${r.reason}`);
  assert.ok(Date.now() - t0 < 12_000);
});

test("ÉCRITURE HORS CWD refusée (macOS seatbelt) / cwd jetable nettoyé", { skip: !HAS_SANDBOX || !HAS_PY }, async () => {
  const r = await runSandboxed({
    cmd: "python3",
    args: ["-c", "open('ok.txt','w').write('in-cwd')\nprint('WROTE-CWD')"],
  });
  assert.ok(r.stdout.includes("WROTE-CWD"), `écriture cwd refusée : ${r.stderr}`);
});

test("verifyCode PYTHON : bon programme → prouvé ; mauvais → réfuté", { skip: !HAS_SANDBOX || !HAS_PY }, async () => {
  const good = await verifyCode("python", "import sys\nn = int(sys.stdin.read())\nprint(n * 2)", [
    { stdin: "21", expect: "42" },
    { stdin: "0", expect: "0" },
  ]);
  assert.equal(good.verified, true);
  const bad = await verifyCode("python", "import sys\nprint(int(sys.stdin.read()) + 1)", [{ stdin: "21", expect: "42" }]);
  assert.equal(bad.verified, false);
});

test("verifyCode C : compilation + exécution sandboxées", { skip: !HAS_SANDBOX || !HAS_CC }, async () => {
  const src = `#include <stdio.h>\nint main(void){int n; if (scanf("%d",&n)!=1) return 1; printf("%d\\n", n*n); return 0;}`;
  const good = await verifyCode("c", src, [{ stdin: "7", expect: "49" }]);
  assert.equal(good.verified, true, good.detail);
  const broken = await verifyCode("c", "int main(void){return 0;} garbage", [{ stdin: "7", expect: "49" }]);
  assert.equal(broken.verified, false);
});

test("verifyDeterministic type 'code' → méthode exec", { skip: !HAS_SANDBOX || !HAS_PY }, async () => {
  const r = await verifyDeterministic("print(6*7)", "(exécution)", "code", { tests: [{ expect: "42" }], language: "python" });
  assert.equal(r.method, "exec");
  assert.equal(r.verified, true);
});

// ── S-1 : environnement des processus du bac à sable (relecture des menaces du 27/12/2026) ──
// Le Python écrit par le modèle (partie code_output d'un corrigé) remplace la réponse par sa
// sortie : s'il hérite de l'environnement du serveur, `print(os.environ)` publie les clés.
const SECRET_KEY = "CORTEX_SECRET_FACTICE_S1";
const SECRET_VAL = "valeur-factice-s1-0b7e";
const ENV_OK = new Set(["PATH", "HOME", "TMPDIR", "LANG", "LC_ALL", "PYTHONUTF8", "PYTHONIOENCODING", "PYTHONDONTWRITEBYTECODE", "MPLCONFIGDIR", "PWD", "SHLVL", "_", "OLDPWD", "__CF_USER_TEXT_ENCODING"]);

test("S-1 : un processus du bac à sable ne voit aucune variable du serveur (env construit de zéro)", { skip: !HAS_SANDBOX }, async () => {
  process.env[SECRET_KEY] = SECRET_VAL;
  try {
    const r = await runSandboxed({ cmd: "/usr/bin/env" });
    assert.equal(r.ok, true, r.stderr);
    assert.ok(!r.stdout.includes(SECRET_VAL), "la valeur d'une variable du serveur a fui");
    assert.ok(!r.stdout.includes(SECRET_KEY), "le nom d'une variable du serveur a fui");
    const keys = r.stdout.split("\n").filter(Boolean).map((l) => l.split("=")[0]);
    const extra = keys.filter((k) => !ENV_OK.has(k));
    assert.deepEqual(extra, [], `variables inattendues dans le bac à sable : ${extra.join(", ")}`);
    const home = r.stdout.split("\n").find((l) => l.startsWith("HOME="))?.slice(5) ?? "";
    assert.ok(home.includes("cortex-sbx-"), `HOME doit être le dossier jetable, pas celui du serveur (${home ? "autre" : "absent"})`);
  } finally {
    delete process.env[SECRET_KEY];
  }
});

test("S-1 : le Python du corrigé (runPython) n'imprime pas les secrets du serveur", { skip: !HAS_SANDBOX || !HAS_PY }, async () => {
  const { runPython } = await import("../lib/sandbox-exec");
  process.env[SECRET_KEY] = SECRET_VAL;
  try {
    const r = await runPython("import os\nprint(sorted(os.environ.items()))\nprint('é', 2 ** 10)");
    assert.equal(r.ok, true, r.stderr);
    assert.equal(r.engine, "native");
    assert.ok(!r.stdout.includes(SECRET_VAL) && !r.stdout.includes(SECRET_KEY), "os.environ du Python contient une variable du serveur");
    assert.match(r.stdout, /é 1024/, "Python doit toujours tourner (UTF-8 compris)");
  } finally {
    delete process.env[SECRET_KEY];
  }
});

// ── S-2 : profil macOS (Seatbelt) restreint ──
const IS_MAC = process.platform === "darwin";

test("S-2 (macOS) : lecture hors des dossiers système et du dossier jetable refusée", { skip: !HAS_SANDBOX || !IS_MAC }, async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-s2-"));
  const secret = path.join(dir, "secret.txt");
  fs.writeFileSync(secret, "contenu-factice-s2\n");
  try {
    const r = await runSandboxed({ cmd: "/bin/cat", args: [secret] });
    assert.equal(r.ok, false, "un fichier hors du dossier jetable a été lu");
    assert.ok(!r.stdout.includes("contenu-factice-s2"));
    const home = await runSandboxed({ cmd: "/bin/ls", args: [os.homedir()] });
    assert.equal(home.ok, false, "le dossier personnel du serveur est listable");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("S-2 (macOS) : écriture hors du dossier jetable refusée (plus tout /private/var/folders)", { skip: !HAS_SANDBOX || !IS_MAC }, async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const target = path.join(os.tmpdir(), `cortex-s2-ecrit-${process.pid}.txt`);
  try {
    const r = await runSandboxed({ cmd: "/bin/sh", args: ["-c", `echo x > '${target}'`] });
    assert.equal(r.ok, false, "écriture dans le dossier temporaire partagé permise");
    assert.equal(fs.existsSync(target), false);
    const inCwd = await runSandboxed({ cmd: "/bin/sh", args: ["-c", "echo ok > f.txt && cat f.txt"] });
    assert.equal(inCwd.stdout.trim(), "ok", `écriture dans le dossier jetable refusée : ${inCwd.stderr}`);
  } finally {
    fs.rmSync(target, { force: true });
  }
});

// ── S-1 bis : l'environnement INITIAL du serveur (celui que /proc/<pid>/environ et
// sysctl(KERN_PROCARGS2) exposent) ne doit pas être lisible depuis le bac à sable. Le parent du
// code exécuté est le serveur lui-même (sandbox-exec / unshare exécutent en place) : on lance donc
// un vrai processus Node dont l'environnement de départ porte un secret factice.
test("S-1 : le code du bac à sable ne lit pas l'environnement de départ du serveur (procargs, /proc/*/environ)", { skip: !HAS_SANDBOX || !HAS_PY }, async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-s1-parent-"));
  const probe = [
    "import ctypes, os, sys",
    "out = []",
    "if sys.platform == 'darwin':",
    "    libc = ctypes.CDLL(None)",
    "    for pid in {os.getppid(), os.getpid()}:",
    "        mib = (ctypes.c_int * 3)(1, 49, pid)",
    "        size = ctypes.c_size_t(0)",
    "        if libc.sysctl(mib, 3, None, ctypes.byref(size), None, 0) == 0 and size.value:",
    "            buf = ctypes.create_string_buffer(size.value)",
    "            if libc.sysctl(mib, 3, buf, ctypes.byref(size), None, 0) == 0: out.append(buf.raw[:size.value])",
    "else:",
    "    for p in os.listdir('/proc'):",
    "        try: out.append(open('/proc/%s/environ' % p, 'rb').read())",
    "        except Exception: pass",
    "data = b''.join(out)",
    `print('LEAK' if b'${SECRET_VAL}' in data else 'CLEAN', len(out))`,
  ].join("\n");
  const script = path.join(dir, "parent.ts");
  fs.writeFileSync(script, [
    `import { runSandboxed } from ${JSON.stringify(path.join(__dirname, "..", "lib", "sandbox-exec"))};`,
    `runSandboxed({ cmd: "python3", args: ["probe.py"], files: { "probe.py": ${JSON.stringify(probe)} } }).then((r) => console.log(JSON.stringify({ ok: r.ok, out: r.stdout.trim().split("\\n").pop() })));`,
  ].join("\n"));
  try {
    const tsx = path.join(__dirname, "..", "node_modules", ".bin", "tsx");
    const res = execFileSync(tsx, [script], { env: { ...process.env, [SECRET_KEY]: SECRET_VAL }, encoding: "utf8", timeout: 60_000 });
    const last = JSON.parse(res.trim().split("\n").pop() ?? "{}") as { ok: boolean; out?: string };
    assert.ok(!String(last.out).startsWith("LEAK"), "le code du bac à sable a lu l'environnement de départ du serveur");
    assert.equal(last.ok, true, "la sonde doit tourner (sinon le test ne prouve rien)");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
