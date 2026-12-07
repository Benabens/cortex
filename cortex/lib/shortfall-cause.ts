import { BAD_OUTPUT_CODES, PROVIDER_DOWN_CODES, llmErrorCode } from "@/lib/llm/errors";

/**
 * CAUSE D'UN EXAMEN LIVRÉ INCOMPLET (30/11/2026) : la panne qui a empêché les questions
 * manquantes d'arriver. Vocabulaire fixe, le même dans Sentry (étiquette `cause`, un groupe par
 * cause) et dans le bilan d'exploitation (lib/ops-digest, lu dans step_json) : jamais un message,
 * qui peut citer le cours.
 */
export const SHORTFALL_CAUSES = [
  /** Le modèle a mis trop de temps à répondre. */
  "llm_timeout",
  /** Réponse illisible ou coupée (JSON invalide après réessais, sortie tronquée). */
  "llm_bad_output",
  /** Le modèle a refusé la demande. */
  "llm_refusal",
  /** Fournisseur surchargé ou injoignable après les réessais. */
  "llm_provider_unreachable",
  /** Plafond de dépense atteint (job, compte, global) ou crédits épuisés. */
  "spend_cap",
  /** Autre erreur du moteur d'IA (configuration, autorisation…). */
  "llm_unexpected",
  /** Le modèle a répondu, mais les questions ont été écartées par les contrôles (clé, hors cours, doublon). */
  "verification_failed",
  /** Annulé par l'étudiant après livraison des premières questions : pas une panne (ni Sentry ni bilan). */
  "canceled",
  "unknown",
] as const;

export type ShortfallCause = (typeof SHORTFALL_CAUSES)[number];

/** Plafonds de dépense et crédits : des refus voulus, pas des pannes. */
export const SPEND_CODES = new Set(["SPEND_CAP", "QUOTA", "CREDITS"]);

/** Cause tirée d'une exception : son code seul, jamais son message. */
export function shortfallCauseOf(e: unknown): ShortfallCause {
  const code = llmErrorCode(e);
  if (!code) return "unknown";
  if (code === "TIMEOUT") return "llm_timeout";
  if (BAD_OUTPUT_CODES.has(code)) return "llm_bad_output";
  if (code === "REFUSAL") return "llm_refusal";
  if (PROVIDER_DOWN_CODES.has(code)) return "llm_provider_unreachable";
  if (SPEND_CODES.has(code)) return "spend_cap";
  return "llm_unexpected";
}

/**
 * Cause du manque d'une génération : la dernière erreur du modèle s'il y en a eu une (c'est elle
 * qui a empêché de combler), sinon les questions écartées par les contrôles, sinon inconnue.
 */
export function generationShortfallCause(lastError: unknown, rejected: number): ShortfallCause {
  if (lastError) return shortfallCauseOf(lastError);
  return rejected > 0 ? "verification_failed" : "unknown";
}

/**
 * Cause la plus fréquente parmi les questions perdues (à égalité, la première rencontrée) ;
 * « unknown » seulement si aucune n'a de cause connue.
 */
export function dominantCause(causes: ShortfallCause[]): ShortfallCause {
  const n = new Map<ShortfallCause, number>();
  for (const c of causes) if (c !== "unknown") n.set(c, (n.get(c) ?? 0) + 1);
  let best: ShortfallCause = "unknown";
  for (const [c, k] of n) if (k > (n.get(best) ?? 0)) best = c;
  return best;
}

/** Une valeur reçue d'ailleurs (step_json, appelant) n'est une cause que si elle est du vocabulaire. */
export function asShortfallCause(v: unknown): ShortfallCause {
  return (SHORTFALL_CAUSES as readonly unknown[]).includes(v) ? (v as ShortfallCause) : "unknown";
}

/** Nombre de questions manquantes en ordre de grandeur : une étiquette Sentry à peu de valeurs. */
export function missingBucket(missing: number): string {
  if (missing <= 1) return "1";
  if (missing <= 3) return "2-3";
  if (missing <= 9) return "4-9";
  return "10plus";
}
