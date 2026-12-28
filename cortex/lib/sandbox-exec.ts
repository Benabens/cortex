import { execFile, execFileSync, type ExecFileSyncOptions } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pythonWasmAvailable, runPythonWasm } from "./pyodide-sandbox";
import { shQuote } from "./shell-quote";

/**
 * SANDBOX D'EXÉCUTION — pour tout code non fiable (réponses « écris une
 * fonction » à vérifier, checks sympy sur des expressions issues du LLM).
 *
 * MODÈLE DE MENACE : le code exécuté vient d'une sortie de modèle (semi-fiable) ou,
 * demain, d'un utilisateur (non fiable). On veut empêcher : exfiltration/appel
 * réseau, écriture hors du répertoire jetable, consommation illimitée (CPU/temps/
 * sortie). On n'essaie PAS de résister à un exploit kernel (pas de VM).
 *
 * ISOLATION PAR PLATEFORME :
 *  - macOS  : `sandbox-exec` (Seatbelt) — profil `seatbeltProfile` : réseau ENTIÈREMENT
 *             interdit, lecture limitée aux dossiers système + l'interpréteur + le dossier
 *             jetable, écriture limitée au dossier jetable, services Mach et événements Apple
 *             refusés (un `osascript` ne pilote aucune autre app).
 *  - Linux  : `unshare -rn` (namespace réseau vide — CI GitHub ok) ; écriture
 *             bornée par le cwd jetable + ulimit taille fichier.
 *  - Les deux : `ulimit -t` (CPU), `-f` (taille fichier), timeout wall-clock
 *             SIGKILL, stdout/stderr tronqués, et un ENVIRONNEMENT construit de zéro
 *             (`sandboxEnv`) : aucune variable du serveur (clés, jetons) n'atteint le code
 *             exécuté (relecture des menaces du 27/12/2026, S-1).
 *
 * RÈGLE ABSOLUE : si AUCUNE isolation n'est disponible → on N'EXÉCUTE PAS
 * (résultat { ok:false, reason:'no-sandbox' }) — jamais d'exécution nue.
 * (Surcharge de test : CORTEX_SANDBOX=none simule l'absence d'isolation.)
 */

export type SandboxResult = {
  ok: boolean;
  /** 'no-sandbox' | 'timeout' | 'exit-<code>' | 'spawn-error' | undefined (ok) */
  reason?: string;
  stdout: string;
  stderr: string;
  exitCode: number | null;
};

export type SandboxOpts = {
  /** Commande à lancer (binaire) + args — exécutée DANS le cwd jetable. */
  cmd: string;
  args?: string[];
  stdin?: string;
  /** Fichiers à matérialiser dans le cwd jetable avant exécution. */
  files?: Record<string, string>;
  /** Wall-clock. Défaut 10 s. */
  timeoutMs?: number;
  /** Secondes CPU (ulimit -t). Défaut 10. */
  cpuSeconds?: number;
  /** Troncature stdout/stderr. Défaut 64 Ko. */
  maxOutputBytes?: number;
};

type Backend = { kind: "seatbelt" | "unshare"; wrap: (shellCmd: string, cwd: string, readDirs: string[]) => { bin: string; args: string[] } };

let _backend: Backend | null | undefined;

/** Sonde : stderr CAPTURÉ (sinon « unshare: Permission denied » sort en error à chaque boot). */
const probeOpts = (): ExecFileSyncOptions => ({ timeout: 5_000, stdio: ["ignore", "pipe", "pipe"], env: sandboxEnv(os.tmpdir()) });

/** Linux : utilisateur, réseau, PID (avec fork) et montage pour un /proc privé ; --kill-child : le SIGKILL du délai, reçu par unshare, tue aussi le code (sinon orphelin). */
const UNSHARE_FLAGS = ["-r", "-n", "-p", "-f", "--mount-proc", "--kill-child"];

/** Dossiers de binaires toujours dans le PATH du bac à sable. */
const SYSTEM_BIN_DIRS = ["/usr/local/bin", "/usr/bin", "/bin"];

/**
 * Environnement de TOUT processus du bac à sable, construit de zéro : rien de `process.env`
 * (clés d'API, jetons, URL de base…). HOME et TMPDIR pointent le dossier jetable (caches de
 * matplotlib, de xcrun… y atterrissent et partent avec lui) ; Python en UTF-8 quelle que soit la
 * locale de la machine. `binDirs` : dossiers des binaires résolus (interpréteur Homebrew…).
 */
export function sandboxEnv(workDir: string, binDirs: string[] = []): NodeJS.ProcessEnv {
  // Les types de Next exigent NODE_ENV dans un ProcessEnv : absent ici, exprès.
  return Object.assign({} as NodeJS.ProcessEnv, {
    PATH: Array.from(new Set([...binDirs, ...SYSTEM_BIN_DIRS])).join(":"),
    HOME: workDir,
    TMPDIR: workDir,
    MPLCONFIGDIR: workDir,
    LANG: "C.UTF-8",
    LC_ALL: "C.UTF-8",
    PYTHONUTF8: "1",
    PYTHONIOENCODING: "utf-8",
    PYTHONDONTWRITEBYTECODE: "1",
  });
}

/** Lecture permise sous Seatbelt : système, outils de développement, Homebrew. Rien sous /Users ni /private/var/folders. */
const SEATBELT_READ_DIRS = [
  "/System", "/usr", "/bin", "/sbin", "/opt/homebrew", "/private/etc", "/private/var/select",
  "/private/var/db/timezone", "/Library/Developer", "/Library/Frameworks", "/Library/Apple",
  "/Library/Preferences/Logging", "/Applications/Xcode.app", "/dev",
];
const sbplString = (s: string) => `"${s.replace(/[\\"]/g, (c) => `\\${c}`)}"`;

/**
 * Profil Seatbelt (macOS) : tout ce qui n'est pas listé ici est refusé pour le fichier, le réseau,
 * les services Mach et les événements Apple. `cwd` : dossier jetable (chemin RÉEL, /private/var/…),
 * seul endroit inscriptible ; `readDirs` : préfixes en plus (installation de l'interpréteur hors
 * Homebrew, pyenv…). Les métadonnées (stat) restent lisibles partout : la résolution de chemins
 * de dyld et de Python en a besoin, le contenu des fichiers non.
 */
export function seatbeltProfile(cwd: string, readDirs: string[] = []): string {
  const reads = Array.from(new Set([...SEATBELT_READ_DIRS, ...readDirs, cwd])).map((d) => `(subpath ${sbplString(d)})`).join(" ");
  return [
    "(version 1)",
    "(allow default)",
    "(deny network*)",
    "(deny mach-lookup)",
    "(deny appleevent-send)",
    // Environnement de DÉPART du serveur : sysctl(KERN_PROCARGS2) sur le parent le rend en clair
    // (ctypes suffit, revue sécurité du 28/12/2026). Aucun regard sur un autre processus.
    "(deny process-info*)",
    "(allow process-info* (target self))",
    // Préfixe et non nom exact : (sysctl-name "kern.procargs2") laisse passer l'appel par MIB numérique.
    '(deny sysctl-read (sysctl-name-prefix "kern.procargs"))',
    "(deny file-read*)",
    "(allow file-read-metadata)",
    `(allow file-read* (literal "/") ${reads})`,
    "(deny file-write*)",
    `(allow file-write* (subpath ${sbplString(cwd)}) (literal "/dev/null") (literal "/dev/zero") (literal "/dev/tty") (regex #"^/dev/fd/"))`,
  ].join("");
}

/** Chemin absolu d'un binaire (cherché dans le PATH du serveur), ou tel quel s'il est introuvable. */
function resolveBin(cmd: string): string {
  if (cmd.includes("/")) return cmd;
  for (const d of (process.env.PATH ?? "").split(path.delimiter)) {
    if (!d) continue;
    const p = path.join(d, cmd);
    try { fs.accessSync(p, fs.constants.X_OK); if (fs.statSync(p).isFile()) return p; } catch { /* suivant */ }
  }
  return cmd;
}

/** Préfixe d'installation d'un binaire (…/bin/python3 → …), lisible dans le bac à sable macOS. */
function installPrefix(bin: string): string | null {
  if (!path.isAbsolute(bin)) return null;
  let real = bin;
  try { real = fs.realpathSync(bin); } catch { /* chemin tel quel */ }
  const prefix = path.dirname(path.dirname(real));
  return prefix === "/" || prefix === path.dirname(prefix) ? null : prefix;
}

function detectBackend(): Backend | null {
  if (_backend !== undefined) return _backend;
  if (process.env.CORTEX_SANDBOX === "none") return (_backend = null);
  try {
    if (process.platform === "darwin") {
      execFileSync("/usr/bin/sandbox-exec", ["-p", "(version 1)(allow default)", "/usr/bin/true"], probeOpts());
      _backend = {
        kind: "seatbelt",
        wrap: (shellCmd, cwd, readDirs) => ({
          bin: "/usr/bin/sandbox-exec",
          args: ["-p", seatbeltProfile(cwd, readDirs), "/bin/sh", "-c", shellCmd],
        }),
      };
      return _backend;
    }
    // Linux : namespace réseau vide, non privilégié
    // Binaire de l'isolation résolu dans le PATH du serveur ; l'enfant, lui, n'a que sandboxEnv.
    // -n : réseau vide. -p -f --mount-proc : espace de PID neuf et /proc à lui, sinon
    // /proc/<pid du serveur>/environ (même uid) rend l'environnement de départ du serveur.
    // Sondé avec les MÊMES drapeaux : s'ils sont refusés, pas de bac à sable (refus d'exécuter).
    const unshare = resolveBin("unshare");
    execFileSync(unshare, [...UNSHARE_FLAGS, "true"], probeOpts());
    _backend = {
      kind: "unshare",
      wrap: (shellCmd) => ({ bin: unshare, args: [...UNSHARE_FLAGS, "/bin/sh", "-c", shellCmd] }),
    };
    return _backend;
  } catch (e) {
    // Attendu chez l'hébergeur (unshare refusé) : décision documentée (ARCHITECTURE.md
    // § Isolation), UNE ligne info avec la cause, jamais un niveau error.
    const err = e as { stderr?: Buffer | string; message?: string; code?: string };
    const cause = (err.stderr ? String(err.stderr) : err.code ?? err.message ?? "").trim().split("\n")[0].slice(0, 160);
    console.log(`[sandbox] sandbox indisponible : exécution de code désactivée (vérification par exécution → not_applicable)${cause ? ` — ${cause}` : ""}`);
    _backend = null;
    return null;
  }
}

/** L'isolation est-elle disponible sur cette machine ? */
export function sandboxAvailable(): boolean {
  return detectBackend() !== null;
}

/** Exécute une commande dans le bac à sable. Ne lève jamais : tout échec → ok:false. */
export async function runSandboxed(opts: SandboxOpts): Promise<SandboxResult> {
  const backend = detectBackend();
  if (!backend) return { ok: false, reason: "no-sandbox", stdout: "", stderr: "", exitCode: null };

  const timeoutMs = opts.timeoutMs ?? 10_000;
  const cpu = Math.max(1, Math.floor(opts.cpuSeconds ?? 10));
  const maxOut = opts.maxOutputBytes ?? 64 * 1024;
  // Chemin RÉEL : Seatbelt compare les chemins résolus (/var → /private/var sous macOS).
  const cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "cortex-sbx-")));
  try {
    for (const [name, content] of Object.entries(opts.files ?? {})) {
      const p = path.join(cwd, path.basename(name)); // pas de traversée
      fs.writeFileSync(p, content);
    }
    // limites POSIX : CPU, taille de fichier (64 Mo), descripteurs. (-v mémoire virtuelle
    // n'est pas fiable sur macOS → on s'appuie sur CPU+temps+sortie tronquée.)
    const cmd = resolveBin(opts.cmd);
    const inner = `cd ${shQuote(cwd)} && ulimit -t ${cpu} -f 131072 -n 64 2>/dev/null; exec ${shQuote(cmd)} ${(opts.args ?? []).map(shQuote).join(" ")}`;
    const prefix = installPrefix(cmd);
    const { bin, args } = backend.wrap(inner, cwd, prefix ? [prefix] : []);
    const env = sandboxEnv(cwd, path.isAbsolute(cmd) ? [path.dirname(cmd)] : []);

    return await new Promise<SandboxResult>((resolve) => {
      const child = execFile(bin, args, { timeout: timeoutMs, killSignal: "SIGKILL", maxBuffer: maxOut, cwd, env }, (err, stdout, stderr) => {
        const out = String(stdout ?? "").slice(0, maxOut);
        const errOut = String(stderr ?? "").slice(0, maxOut);
        if (!err) return resolve({ ok: true, stdout: out, stderr: errOut, exitCode: 0 });
        const e = err as NodeJS.ErrnoException & { killed?: boolean; code?: number | string; signal?: string };
        if (e.killed || e.signal === "SIGKILL") return resolve({ ok: false, reason: "timeout", stdout: out, stderr: errOut, exitCode: null });
        if (typeof e.code === "number") return resolve({ ok: false, reason: `exit-${e.code}`, stdout: out, stderr: errOut, exitCode: e.code });
        return resolve({ ok: false, reason: "spawn-error", stdout: out, stderr: String(e.message ?? errOut).slice(0, maxOut), exitCode: null });
      });
      if (opts.stdin !== undefined) {
        child.stdin?.write(opts.stdin);
      }
      child.stdin?.end();
    });
  } finally {
    try { fs.rmSync(cwd, { recursive: true, force: true }); } catch { /* nettoyage best-effort */ }
  }
}

export type CodeTest = { stdin?: string; expect: string; args?: string[] };
export type CodeRunReport = { verified: true | false | "not_applicable"; detail: string };

function findBin(cands: string[]): string | null {
  for (const c of cands) {
    try { execFileSync("which", [c], { timeout: 3_000 }); return resolveBin(c); } catch { /* absent */ }
  }
  return null;
}

const norm = (s: string) => s.replace(/\r\n/g, "\n").trimEnd();

/**
 * Vérifie un code candidat (C ou Python) contre des cas de test stdin→stdout,
 * ENTIÈREMENT en sandbox (compilation comprise). Doute/environnement manquant
 * → 'not_applicable' (jamais de faux prouvé).
 */
export async function verifyCode(language: "c" | "python", source: string, tests: CodeTest[]): Promise<CodeRunReport> {
  if (!tests.length) return { verified: "not_applicable", detail: "aucun cas de test" };
  const nativeSandbox = sandboxAvailable();
  if (!nativeSandbox && !(language === "python" && pythonWasmAvailable())) {
    return { verified: "not_applicable", detail: "sandbox indisponible — exécution refusée" };
  }

  if (language === "c") {
    const cc = findBin([process.env.CORTEX_CC ?? "", "cc", "gcc", "clang"].filter(Boolean));
    if (!cc) return { verified: "not_applicable", detail: "aucun compilateur C" };
    // compile PUIS exécute dans le MÊME cwd jetable (un runSandboxed par test, binaire recompilé —
    // simple et hermétique ; le coût gcc ~100 ms est négligeable devant un appel LLM)
    for (const [i, t] of tests.entries()) {
      const r = await runSandboxed({
        cmd: "/bin/sh",
        args: ["-c", `${shQuote(cc)} -O0 -w main.c -o prog 2>compile.err && ./prog ${(t.args ?? []).map(shQuote).join(" ")} || { cat compile.err >&2; exit 41; }`],
        files: { "main.c": source },
        stdin: t.stdin,
        timeoutMs: 15_000,
      });
      if (!r.ok && r.reason === "no-sandbox") return { verified: "not_applicable", detail: "sandbox indisponible" };
      if (!r.ok && r.reason === "timeout") return { verified: false, detail: `test ${i + 1} : timeout` };
      if (!r.ok) return { verified: false, detail: `test ${i + 1} : ${r.stderr.slice(0, 200) || r.reason}` };
      if (norm(r.stdout) !== norm(t.expect)) {
        return { verified: false, detail: `test ${i + 1} : sortie « ${norm(r.stdout).slice(0, 80)} » ≠ attendu « ${norm(t.expect).slice(0, 80)} »` };
      }
    }
    return { verified: true, detail: `${tests.length} test(s) C passés en sandbox` };
  }

  let engine: PythonRunResult["engine"] = null;
  for (const [i, t] of tests.entries()) {
    const r = await runPython(source, { stdin: t.stdin, args: t.args, timeoutMs: 10_000 });
    if (!r.ok && r.reason === "unavailable") return { verified: "not_applicable", detail: r.stderr.slice(0, 200) || "sandbox indisponible" };
    if (!r.ok && r.reason === "timeout") return { verified: false, detail: `test ${i + 1} : timeout` };
    if (!r.ok) return { verified: false, detail: `test ${i + 1} : ${r.stderr.slice(0, 200) || r.reason}` };
    if (norm(r.stdout) !== norm(t.expect)) {
      return { verified: false, detail: `test ${i + 1} : sortie « ${norm(r.stdout).slice(0, 80)} » ≠ attendu « ${norm(t.expect).slice(0, 80)} »` };
    }
    engine = r.engine;
  }
  return { verified: true, detail: `${tests.length} test(s) Python passés ${engine === "wasm" ? "en WebAssembly isolé" : "en sandbox"}` };
}

export type PythonRunResult = {
  ok: boolean;
  /**
   * 'unavailable' : rien n'a pu juger le code (aucune isolation, pas de Python, runtime
   * WebAssembly qui ne démarre pas, capacité refusée par le garde WebAssembly). Ni preuve
   * ni reproche : l'appelant garde sa réponse non vérifiée.
   */
  reason?: "unavailable" | "timeout" | "error";
  stdout: string;
  stderr: string;
  engine: "native" | "wasm" | null;
};

/**
 * Exécute un programme Python dans la meilleure isolation disponible : le bac à sable noyau
 * (avec l'interpréteur de la machine), sinon Pyodide si CORTEX_PYTHON_WASM=1, sinon rien.
 */
export async function runPython(
  source: string,
  opts: { stdin?: string; args?: string[]; timeoutMs?: number; cpuSeconds?: number; maxOutputBytes?: number } = {},
): Promise<PythonRunResult> {
  const timeoutMs = opts.timeoutMs ?? 10_000;
  const py = sandboxAvailable() ? findBin([process.env.CORTEX_PYTHON ?? "", "python3", "python"].filter(Boolean)) : null;
  if (py) {
    const r = await runSandboxed({ cmd: py, args: ["main.py", ...(opts.args ?? [])], files: { "main.py": source }, stdin: opts.stdin, timeoutMs, cpuSeconds: opts.cpuSeconds, maxOutputBytes: opts.maxOutputBytes });
    const reason = r.ok ? undefined : r.reason === "timeout" ? "timeout" : r.reason?.startsWith("exit-") ? "error" : "unavailable";
    return { ok: r.ok, reason, stdout: r.stdout, stderr: r.stderr, engine: "native" };
  }
  if (!pythonWasmAvailable()) {
    return { ok: false, reason: "unavailable", stdout: "", stderr: sandboxAvailable() ? "python indisponible" : "sandbox indisponible — exécution refusée", engine: null };
  }
  const r = await runPythonWasm(source, { stdin: opts.stdin, args: opts.args, timeoutMs, maxOutputBytes: opts.maxOutputBytes });
  const reason = r.ok ? undefined
    : r.reason === "timeout" ? "timeout"
    : r.reason === "execution-error" || r.reason === "memory-limit" ? "error"
    : "unavailable";
  return { ok: r.ok, reason, stdout: r.stdout, stderr: r.stderr || (reason === "unavailable" ? `WebAssembly : ${r.reason}` : ""), engine: "wasm" };
}
