/**
 * MANQUE DE CRÉDITS — ce qu'un refus pour solde dit en chiffres : combien il manque, le
 * solde, le coût, et où recharger dans l'app. Pur, sans dépendance serveur : lu par
 * l'API (lib/i18n/api-error, champs ajoutés au corps d'un refus 402), par le verdict
 * affiché avant le clic (lib/billing/limits kindUsage) et par l'interface (ApiError,
 * PaywallNotice). Les chiffres viennent des paramètres du refus (lib/billing/credits
 * insufficient), jamais d'une grille recopiée.
 *
 * Jamais vers un assistant : le connecteur MCP ne renvoie ni lien d'achat ni prix (règles
 * des annuaires, PR #115 / #130) ; il dit seulement où recharger, sans lien.
 */

/** Où recharger dans l'app : la carte de l'offre sur /compte (BillingPanel, ancre `offre-<plan>`, mise en évidence à l'arrivée). */
export const BUY_LINKS = { packs: "/compte#offre-credits_10", pro: "/compte#offre-pro_monthly" } as const;
export type BuyLinks = { packs: string; pro: string };

export type Shortfall = {
  /** Crédits qui manquent pour ce lancement (achetés seulement si `purchasedOnly`). */
  needed: number;
  balance: number;
  cost: number;
  /** Un abonnement court déjà : proposer le Pro n'aurait pas de sens. */
  subscribed: boolean;
  /** Limite des crédits offerts : le solde n'est pas vide, il faut des crédits ACHETÉS. */
  purchasedOnly: boolean;
};

/** Codes des refus pour solde (messages errors.*) : les seuls qui portent un manque. */
const CODES = new Set([
  "billing_balance_empty",
  "billing_balance_insufficient",
  "billing_balance_insufficient_with_subscription",
  "billing_free_budget_exceeded",
]);

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
/** Crédits au centième (unité du ledger) : 30 − 12,3 = 17,7, pas 17,699999. */
const roundCredits = (n: number) => Math.round(n * 100) / 100;

/** Le manque porté par un refus (code + paramètres), ou null si ce n'est pas une question de solde. */
export function creditShortfall(e: { code: string; params?: Record<string, unknown> } | null | undefined): Shortfall | null {
  if (!e || !CODES.has(e.code)) return null;
  const p = e.params ?? {};
  const cost = num(p.cost) ?? 0;
  const balance = num(p.balance) ?? 0;
  if (e.code === "billing_free_budget_exceeded") {
    const paid = num(p.paid) ?? 0;
    return { needed: roundCredits(Math.max(0, cost - paid)), balance, cost, subscribed: false, purchasedOnly: true };
  }
  return {
    needed: roundCredits(Math.max(0, cost - balance)),
    balance, cost,
    subscribed: (num(p.subscription) ?? 0) > 0,
    purchasedOnly: false,
  };
}

/** Champs ajoutés au corps JSON d'un refus 402 de l'API : `{ needed, balance, cost, links }`. */
export function shortfallBody(e: { code: string; params?: Record<string, unknown> }): { needed: number; balance: number; cost: number; links: BuyLinks } | null {
  const s = creditShortfall(e);
  return s ? { needed: s.needed, balance: s.balance, cost: s.cost, links: { ...BUY_LINKS } } : null;
}

/**
 * Le manque lu dans le corps d'une réponse d'erreur de l'API (côté client) : les champs
 * ajoutés par `shortfallBody`, sinon ceux du code et des paramètres. null : pas un refus de solde.
 */
export function shortfallFromBody(body: unknown): Shortfall | null {
  if (!body || typeof body !== "object") return null;
  const b = body as { code?: unknown; params?: unknown; needed?: unknown; balance?: unknown; cost?: unknown };
  if (typeof b.code !== "string") return null;
  const params = b.params && typeof b.params === "object" ? (b.params as Record<string, unknown>) : undefined;
  const s = creditShortfall({ code: b.code, params });
  if (!s) return null;
  const needed = num(b.needed);
  const balance = num(b.balance);
  const cost = num(b.cost);
  return { ...s, ...(needed !== null ? { needed } : {}), ...(balance !== null ? { balance } : {}), ...(cost !== null ? { cost } : {}) };
}
