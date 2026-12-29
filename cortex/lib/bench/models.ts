import { anthropicDefaultId, isLlmModel } from "../llm/config";
import type { BenchRun } from "./types";

type Rate = BenchRun["rates"][string];

/** Un alias logique devient l'id complet par défaut de l'API ; un id complet passe tel quel. */
function fullId(v: string): string {
  return isLlmModel(v) ? anthropicDefaultId(v as "opus" | "sonnet" | "haiku") : v;
}

/**
 * Modèles du moteur au banc, en ids COMPLETS (chantier modeles-56) : le provider claude-code passe
 * les alias tels quels au CLI, qui les résout à sa façon, et le rapport ne disait pas quelle version
 * avait tourné. CORTEX_BENCH_ENGINE_MODEL règle les sites « opus » (défaut « sonnet » : parité avec
 * l'API sans LLM_ALLOW_OPUS) ; LLM_MODEL_SONNET et LLM_MODEL_HAIKU, s'ils sont posés, les deux autres.
 */
export function benchModelEnv(env: Record<string, string | undefined>): { LLM_MODEL_OPUS: string; LLM_MODEL_SONNET: string; LLM_MODEL_HAIKU: string } {
  return {
    LLM_MODEL_OPUS: fullId(env.CORTEX_BENCH_ENGINE_MODEL?.trim() || "sonnet"),
    LLM_MODEL_SONNET: fullId(env.LLM_MODEL_SONNET?.trim() || "sonnet"),
    LLM_MODEL_HAIKU: fullId(env.LLM_MODEL_HAIKU?.trim() || "haiku"),
  };
}

/**
 * Tarif d'un appel de la bande : celui de l'id servi (rendu par le CLI, tarif posé par le banc dans
 * `rates` sous cet id) s'il est connu, sinon celui de l'alias.
 */
export function callRate(c: { model: string; modelId?: string }, rates: Record<string, Rate>): Rate {
  return (c.modelId ? rates[c.modelId] : undefined) ?? rates[c.model] ?? rates.opus ?? { inPerM: 0, outPerM: 0, cacheReadPerM: 0, cacheWritePerM: 0 };
}
