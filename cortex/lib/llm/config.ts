import { LlmError } from "./types";
import type { LlmEffort, LlmModel } from "./types";

/**
 * Configuration du moteur LLM — 100 % pilotée par variables d'environnement,
 * défauts = comportement historique (claude-code, aucune clé requise).
 * Voir .env.example pour la liste commentée.
 */

export const PROVIDER_NAMES = ["claude-code", "codex-cli", "anthropic", "openai-compatible"] as const;
export type ProviderName = (typeof PROVIDER_NAMES)[number];

/** Provider par défaut de l'app (env LLM_PROVIDER, défaut claude-code = dev €0). */
export function defaultProviderName(): ProviderName {
  const raw = (process.env.LLM_PROVIDER ?? "").trim();
  if (!raw) return "claude-code";
  if ((PROVIDER_NAMES as readonly string[]).includes(raw)) return raw as ProviderName;
  throw new Error(
    `LLM_PROVIDER invalide : « ${raw} » (attendu : ${PROVIDER_NAMES.join(" | ")})`
  );
}

/** Clé API pour les providers API (LLM_API_KEY prioritaire, repli ANTHROPIC_API_KEY). */
export function apiKey(): string | undefined {
  return process.env.LLM_API_KEY || process.env.ANTHROPIC_API_KEY || undefined;
}

/** Endpoint des providers API (openai-compatible : requis ; anthropic : optionnel, tests). */
export function baseUrl(): string | undefined {
  return process.env.LLM_BASE_URL || undefined;
}

const MODEL_ENV: Record<string, string> = {
  opus: "LLM_MODEL_OPUS",
  sonnet: "LLM_MODEL_SONNET",
  haiku: "LLM_MODEL_HAIKU",
};

/**
 * Ids par défaut côté API Anthropic. Chaque site d'appel choisit son alias selon ce qu'il fait
 * (décision de Ben du 23/11/2026) :
 *  - « opus » (Opus 5.6 depuis le 28/12/2026, Opus 5.5 avant) pour le DIFFICILE : rédiger un énoncé ou un corrigé (examen, QCM, drill,
 *    labs), corriger la réponse d'un étudiant, vérifier ou juger un exercice généré ;
 *  - « sonnet » (Sonnet 5.6, même prix que Sonnet 5.5) pour le MÉCANIQUE : extraction, classement,
 *    OCR, plan du cours, résumés courts, analyse d'un point faible ;
 *  - « haiku » pour l'outil gratuit.
 * tests/modeles-par-site.test.ts garde la liste des sites mécaniques. Passage aux 5.6 à réglages
 * constants (mêmes efforts, mêmes sites) : docs/rapports/modeles-56.md.
 */
const ANTHROPIC_DEFAULTS: Record<string, string> = {
  opus: "claude-opus-5-6",
  sonnet: "claude-sonnet-5-6",
  haiku: "claude-haiku-5-5",
};

/** Id complet par défaut d'un alias côté API (« opus » → claude-opus-5-6), sans la règle LLM_ALLOW_OPUS. */
export function anthropicDefaultId(alias: "opus" | "sonnet" | "haiku"): string {
  return ANTHROPIC_DEFAULTS[alias];
}

/**
 * Mappe un modèle logique ('opus' | 'sonnet' | 'haiku') vers l'id du backend.
 *  - env LLM_MODEL_<X> prioritaire (tous providers) ;
 *  - claude-code : passthrough (le CLI comprend les alias — comportement historique) ;
 *  - anthropic : ids par défaut ci-dessus ;
 *  - openai-compatible : passthrough (mapper via env, cf. .env.example).
 * Un id complet (non logique) passe toujours tel quel.
 */
/** Alias logiques acceptés — la SEULE chose qu'un appelant (ou un client) peut choisir. */
export const LLM_MODELS = ["opus", "sonnet", "haiku"] as const;
export function isLlmModel(v: unknown): v is LlmModel {
  return typeof v === "string" && (LLM_MODELS as readonly string[]).includes(v);
}

/**
 * Modèle d'un site « opus » quand Opus n'y est pas autorisé : le même que l'alias « sonnet »
 * (Sonnet 5.6 depuis le 28/12/2026, Sonnet 5.5 depuis le 07/12, Sonnet 5 avant). Opus reste
 * réservé à LLM_ALLOW_OPUS.
 */
const OPUS_FALLBACK = ANTHROPIC_DEFAULTS.sonnet;

/**
 * LLM_ALLOW_OPUS : « 1 » = Opus sur tous les sites « opus » ; « assist » = seulement sur les
 * aides payées (drill, correction : étape 1) ; absent = Sonnet partout.
 */
export function opusAllowed(assist = false): boolean {
  const v = process.env.LLM_ALLOW_OPUS?.trim();
  return v === "1" || (assist && v === "assist");
}

export function mapModel(model: LlmModel, provider: ProviderName, assist = false): string {
  // Un id complet n'est JAMAIS accepté sur un fournisseur PAYANT : il
  // contournerait la règle LLM_ALLOW_OPUS (et le tarif connu). Seul le CLI
  // local (dev, €0) garde son passthrough historique.
  if (provider !== "claude-code" && provider !== "codex-cli" && !isLlmModel(model)) {
    throw new LlmError(`Modèle « ${String(model)} » refusé : seuls les alias opus, sonnet et haiku sont acceptés sur un fournisseur payant.`, "UNSUPPORTED");
  }
  if (provider === "codex-cli") return process.env.CORTEX_CODEX_MODEL?.trim() || "gpt-5.6-sol";
  const envKey = MODEL_ENV[model];
  if (envKey && process.env[envKey]) return process.env[envKey]!;
  if (provider === "anthropic" && ANTHROPIC_DEFAULTS[model]) {
    // RÈGLE D'OR coûts : sur le provider API PAYANT, l'alias
    // logique « opus » ne se résout vers Opus (2× le prix de Sonnet) que si
    // EXPLICITEMENT autorisé — LLM_ALLOW_OPUS (opusAllowed) ou LLM_MODEL_OPUS
    // posé. Sinon Sonnet (OPUS_FALLBACK). Le provider claude-code (dev €0 via le CLI local) garde le
    // passthrough historique : « opus » y reste opus.
    if (model === "opus" && !opusAllowed(assist)) return OPUS_FALLBACK;
    return ANTHROPIC_DEFAULTS[model];
  }
  return model;
}

/**
 * Effort envoyé quand le site n'en demande aucun, pour garder les réglages calibrés sur les 5.5.
 * Sonnet 5.6 descend par défaut à « medium » (Sonnet 5.5 : « high », doc du 21/12/2026) : on
 * épingle « high ». Opus 5.6 garde le défaut d'Opus 5.5 (« medium ») et Haiku 5.5 ne change pas :
 * rien à envoyer. Sur le CLI local (banc), l'effort est toujours passé : `effortWhenUnset` y donne
 * le défaut de l'API pour que le banc tourne aux mêmes réglages que la prod.
 */
export function pinnedEffort(modelId: string): LlmEffort | undefined {
  // L'id exact ou son instantané daté (« claude-sonnet-5-6-20261221 »), comme la grille de prix.
  return /^claude-sonnet-5-6(-\d{8})?$/.test(modelId) ? "high" : undefined;
}

/** Effort de l'API quand le site n'en demande aucun (épinglé compris) : Opus et Haiku « medium », Sonnet « high ». */
export function effortWhenUnset(modelId: string): LlmEffort {
  const pinned = pinnedEffort(modelId);
  if (pinned) return pinned;
  if (/^(claude-)?(opus|haiku)\b/.test(modelId)) return "medium";
  return "high";
}

function envInt(name: string, def: number): number {
  const raw = process.env[name];
  if (!raw) return def;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : def;
}

/** Concurrence max des appels LLM (limiteur global). */
export function maxConcurrency(): number {
  return Math.max(1, envInt("LLM_MAX_CONCURRENCY", 4));
}

/**
 * Nombre de RE-tentatives après un échec retryable.
 * Défaut : 0 pour les CLI locaux (comportement historique — les call sites ont leurs
 * propres fallbacks calibrés), 2 pour les providers API (429/5xx fréquents).
 */
export function maxRetries(provider: ProviderName): number {
  return envInt("LLM_MAX_RETRIES", provider === "claude-code" || provider === "codex-cli" ? 0 : 2);
}

export function retryBaseMs(): number {
  return envInt("LLM_RETRY_BASE_MS", 500);
}
