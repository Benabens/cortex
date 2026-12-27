/**
 * Classement d'une ligne du ledger de crédits, sans accès à la base : partagé par « Mon usage »
 * (lib/billing/usage-history, serveur) et l'historique de Compte (BillingPanel, navigateur).
 */

/** Ce qu'une ligne du ledger représente, pour l'étiquette affichée (traduite par l'interface). */
export type UsageAction =
  | "exam" | "qcm" | "exercise" | "prepare" | "format" | "plan" | "series" | "figure"
  | "drill" | "check" | "hint" | "assist" | "generation"
  | "purchase" | "signup" | "grant" | "reversal" | "adjustment";

/** Kind interne d'une génération (clé du coût, compteur) → action affichée. */
function actionOfKind(kind: string): UsageAction {
  const k = kind.trim().toLowerCase();
  if (k === "exam") return "exam";
  if (k === "qcm") return "qcm";
  if (k === "exercise" || k === "lab-exercise") return "exercise";
  if (k === "prepare") return "prepare";
  if (k === "format") return "format";
  if (k === "blueprint") return "plan";
  if (k === "series") return "series";
  if (k === "figure") return "figure";
  if (k === "drill") return "drill";
  if (k.startsWith("check")) return "check";
  if (k === "hint") return "hint";
  if (k === "assist" || k.startsWith("assist")) return "assist";
  return "generation";
}

const GENERATION_REASON = /^génération\s+(.+)$/i;

/** Une ligne du ledger → l'action affichée : jamais la raison brute (« achat credits_10 ») à l'écran. */
export function actionOf(row: { delta: number; reason: string; ref: string | null }, genKind: string | null): UsageAction {
  const ref = row.ref ?? "";
  if (ref.startsWith("job:") || ref.startsWith("assist:")) {
    const fromReason = GENERATION_REASON.exec(row.reason)?.[1];
    return actionOfKind(genKind ?? fromReason ?? "");
  }
  if (ref.startsWith("stripe:cs:") || /^achat\b/i.test(row.reason)) return "purchase";
  if (ref.startsWith("signup:")) return "signup";
  if (ref.startsWith("stripe:")) return "reversal";
  if (row.delta > 0) return "grant";
  return "adjustment";
}

/** Remboursement d'une génération échouée : une ligne à part, ni un achat ni un cadeau. */
export const isRefundLine = (ref: string | null) => !!ref && (ref.startsWith("refund:") || ref.startsWith("offered:refund:"));
