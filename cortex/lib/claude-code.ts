import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { effortWhenUnset } from "./llm/config";

/**
 * Localise le binaire `claude`. Le serveur Node peut ne pas avoir le même PATH
 * que le shell interactif (ou `claude` peut être un alias) → on cherche aussi
 * aux emplacements d'install classiques. Surchargeable via CORTEX_CLAUDE_BIN.
 */
/** Chemin du binaire `claude` s'il existe (env, emplacements connus, ou PATH), sinon null. */
export function claudeBinPath(): string | null {
  const fromEnv = process.env.CORTEX_CLAUDE_BIN;
  if (fromEnv && fs.existsSync(fromEnv)) return fromEnv;
  const home = os.homedir();
  const candidates = [
    path.join(home, ".local/bin/claude"),
    path.join(home, ".claude/local/claude"),
    "/opt/homebrew/bin/claude",
    "/usr/local/bin/claude",
    "/usr/bin/claude",
    "/opt/node22/bin/claude",
  ];
  for (const c of candidates) {
    try { if (fs.existsSync(c)) return c; } catch { /* ignore */ }
  }
  for (const d of (process.env.PATH ?? "").split(path.delimiter)) {
    if (!d) continue;
    try { const p = path.join(d, "claude"); if (fs.existsSync(p)) return p; } catch { /* ignore */ }
  }
  return null;
}

function resolveClaudeBin(): string {
  return claudeBinPath() ?? "claude"; // dernier recours : laisser le PATH résoudre
}

/**
 * Pont vers le CLI `claude` en mode headless (`claude -p`).
 *
 * Provider de développement local : utilise la session du CLI, sans clé API.
 * Pour ça on retire `ANTHROPIC_API_KEY` de l'environnement
 * du sous-processus → le CLI retombe sur son auth OAuth locale.
 *
 * Marche quand l'app tourne sur une machine où `claude` est installé ET connecté
 * (`claude` lancé une fois → credentials dans ~/.claude). Sinon → erreur claire.
 */

export class ClaudeCodeError extends Error {
  code?: string;
  constructor(message: string, code?: string) {
    super(message);
    this.name = "ClaudeCodeError";
    this.code = code;
  }
}

export type RunOpts = {
  prompt: string;
  /** 'opus' | 'sonnet' | 'haiku' | id complet. Défaut opus (meilleure vision). */
  model?: string;
  /** Dossiers supplémentaires que l'outil Read peut lire (au-delà du cwd). */
  addDirs?: string[];
  timeoutMs?: number;
  /** Annulation coopérative (kill du sous-processus). */
  signal?: AbortSignal;
  /** Mode banc seulement (CORTEX_CLAUDE_CODE_LEAN=1) : prompt système passé à part. */
  system?: string;
  /** Mode banc seulement : profondeur de réflexion du site (absente : celle que l'API prendrait, lib/llm/config effortWhenUnset). */
  effort?: string;
};

export type RunResult = {
  /** Texte final (champ `result` du JSON du CLI). */
  text: string;
  /** Tokens consommés si le CLI les rapporte (métriques/cache). */
  usage?: { inputTokens?: number; outputTokens?: number; cacheReadTokens?: number; cacheWriteTokens?: number };
  /** Id réellement servi (clé de `modelUsage` qui a le plus produit) ; absent sur un vieux CLI. */
  model?: string;
};

/** Modèle réellement utilisé d'après `modelUsage` du CLI : celui qui a produit le plus de sortie. */
function servedModel(modelUsage: unknown): string | undefined {
  if (!modelUsage || typeof modelUsage !== "object") return undefined;
  let best: { id: string; out: number } | undefined;
  for (const [id, u] of Object.entries(modelUsage as Record<string, { outputTokens?: unknown }>)) {
    const out = numberOrUndef(u?.outputTokens) ?? 0;
    if (!best || out > best.out) best = { id, out };
  }
  return best?.id;
}

/**
 * Mode banc (CORTEX_CLAUDE_CODE_LEAN=1, posé par scripts/bench) : sans lui, `claude -p` ajoute
 * ≈ 87 k tokens d'entrée par appel (prompt de Claude Code, CLAUDE.md, mémoire, MCP), soit 0,28 $
 * au tarif API pour répondre « OK » (mesuré le 15/11) : le coût du banc ne mesurait plus le moteur.
 * Ici le harnais tombe à ≈ 2,4 k tokens, le système du moteur passe en prompt système (mis en cache
 * comme en prod) et l'effort du site est respecté comme par l'API.
 */
const LEAN_SYSTEM = "Suis exactement les consignes du message.";
/** Drapeaux de durcissement passés à CHAQUE appel (cf. runClaudeCodeRaw). */
const HARDENING_ARGS = ["--strict-mcp-config", "--disable-slash-commands", "--no-session-persistence"];
function leanArgs(opts: RunOpts): string[] {
  return [
    "--tools", "Read",
    "--safe-mode",
    "--system-prompt", opts.system?.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, " ") || LEAN_SYSTEM,
    "--effort", opts.effort ?? effortWhenUnset(opts.model ?? "opus"),
  ];
}

/** Lance `claude -p` et renvoie le texte final (champ `result` du JSON). */
export async function runClaudeCode(opts: RunOpts): Promise<string> {
  return (await runClaudeCodeRaw(opts)).text;
}

/** Comme runClaudeCode, mais renvoie aussi l'usage rapporté par le CLI. */
export function runClaudeCodeRaw(opts: RunOpts): Promise<RunResult> {
  const { model = "opus", addDirs = [], timeoutMs = 180_000, signal } = opts;
  // Le texte extrait des PDF (cours génériques) contient parfois des OCTETS NULS / contrôles que
  // spawn refuse en argument (« must be a string without null bytes ») → on les retire du prompt.
  const prompt = opts.prompt.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, " ");
  const args = [
    "-p", prompt,
    "--output-format", "json",
    "--allowedTools", "Read",
    "--model", model,
    // Toujours (pas seulement au banc) : le prompt porte du texte de cours déposé par un
    // utilisateur. Sans ces drapeaux, `claude -p` charge les serveurs MCP de la machine (dont le
    // MCP cortex) et leurs outils, les commandes personnalisées, et écrit la session sur le disque
    // (relecture des menaces du 27/12/2026, S-3 ; drapeaux vérifiés dans `claude --help`).
    ...HARDENING_ARGS,
    ...(process.env.CORTEX_CLAUDE_CODE_LEAN === "1" ? leanArgs(opts) : []),
  ];
  for (const d of addDirs) args.push("--add-dir", d);

  // Sans clé API dans l'env enfant, le CLI utilise sa session OAuth locale.
  const env = { ...process.env };
  delete env.ANTHROPIC_API_KEY;
  delete env.ANTHROPIC_AUTH_TOKEN;

  return new Promise<RunResult>((resolve, reject) => {
    if (signal?.aborted) {
      return reject(new ClaudeCodeError("Appel Claude Code annulé.", "ABORTED"));
    }
    let child;
    try {
      child = spawn(resolveClaudeBin(), args, { env, cwd: process.cwd() });
    } catch (e: any) {
      return reject(new ClaudeCodeError(String(e?.message ?? e)));
    }

    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new ClaudeCodeError("Claude Code a mis trop de temps (timeout).", "TIMEOUT"));
    }, timeoutMs);
    const onAbort = () => {
      clearTimeout(timer);
      child.kill("SIGKILL");
      reject(new ClaudeCodeError("Appel Claude Code annulé.", "ABORTED"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    const done = (fn: () => void) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      fn();
    };

    child.on("error", (e: any) => {
      if (e?.code === "ENOENT") {
        done(() => reject(new ClaudeCodeError(
          "CLI `claude` introuvable. Installe-le et authentifie-le (lance `claude` une fois), ou configure un autre fournisseur LLM.",
          "UNAVAILABLE"
        )));
      } else {
        done(() => reject(new ClaudeCodeError(String(e?.message ?? e))));
      }
    });
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("close", (code) => {
      if (code !== 0) {
        const hint = /api key|credit balance|authentication|oauth|login/i.test(stderr)
          ? " (vérifie que tu es connecté : lance `claude` une fois, puis réessaie)"
          : "";
        return done(() => reject(new ClaudeCodeError((stderr.trim() || `claude a quitté (code ${code})`) + hint)));
      }
      try {
        const j = JSON.parse(stdout);
        if (j.is_error) return done(() => reject(new ClaudeCodeError(String(j.result ?? "Erreur Claude Code"))));
        const usage = j.usage && typeof j.usage === "object"
          ? {
            inputTokens: numberOrUndef(j.usage.input_tokens), outputTokens: numberOrUndef(j.usage.output_tokens),
            // Cache de prompt : rapporté par le CLI, absent des vieilles versions. La réflexion est
            // comprise dans output_tokens (facturée comme sortie).
            ...(numberOrUndef(j.usage.cache_read_input_tokens) !== undefined ? { cacheReadTokens: j.usage.cache_read_input_tokens } : {}),
            ...(numberOrUndef(j.usage.cache_creation_input_tokens) !== undefined ? { cacheWriteTokens: j.usage.cache_creation_input_tokens } : {}),
          }
          : undefined;
        const model = servedModel(j.modelUsage);
        done(() => resolve({ text: String(j.result ?? ""), usage, ...(model ? { model } : {}) }));
      } catch {
        done(() => reject(new ClaudeCodeError("Sortie de Claude Code illisible (JSON attendu).")));
      }
    });
  });
}

function numberOrUndef(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}
