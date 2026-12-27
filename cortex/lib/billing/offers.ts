import { PLANS, type PlanKey } from "./stripe-events";
import { fromCenti, subscriptionMonthlyCreditsCenti } from "./credits";
import { passCreditsCenti } from "./exam-pass";

/**
 * OFFRES affichées par la page « Abonnement & crédits ». Le montant réel vit
 * dans Stripe (prix résolus par lookup_key) : on le lit à la demande, avec un
 * cache court, pour ne jamais afficher un prix qui dérive de celui facturé.
 * Sans clé Stripe (dev, facturation coupée), le prix est null et l'interface
 * le dit au lieu d'inventer un montant.
 */
export type Offer = {
  plan: PlanKey;
  /**
   * `lifetime` : la méthode en achat unique (accès à vie, aucun crédit) ;
   * `pass` : le pass examens (crédits DATÉS, perdus à la fin de sa fenêtre, lib/billing/exam-pass).
   */
  kind: "subscription" | "pack" | "lifetime" | "pass";
  label: string;
  /** Crédits du pack ou du pass, ou crédits par mois de l'abonnement ; 0 pour la méthode à vie. */
  credits: number;
  interval: "month" | "year" | null;
  price: { amount: number; currency: string } | null;
};

type PriceInfo = { id: string; amount: number; currency: string; interval: "month" | "year" | null };
let _cache: { at: number; prices: Record<string, PriceInfo> } | null = null;
const CACHE_MS = 10 * 60_000;

/** Prix Stripe par lookup_key (cache 10 min). Jamais bloquant : erreur → {}. */
export async function stripePrices(): Promise<Record<string, PriceInfo>> {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) return {};
  if (_cache && Date.now() - _cache.at < CACHE_MS) return _cache.prices;
  try {
    const { stripeClient } = await import("./stripe-client");
    const stripe = stripeClient(key);
    const list = await stripe.prices.list({ lookup_keys: offerLookupKeys(), active: true, limit: 10 });
    const prices: Record<string, PriceInfo> = {};
    const put = (key: string, p: { id: string; unit_amount: number | null; currency: string; recurring?: { interval?: string } | null }) => {
      if (typeof p.unit_amount !== "number") return;
      const interval = p.recurring?.interval === "year" ? "year" : p.recurring?.interval === "month" ? "month" : null;
      prices[key] = { id: p.id, amount: p.unit_amount / 100, currency: p.currency.toUpperCase(), interval };
    };
    for (const p of list.data) if (p.lookup_key) put(p.lookup_key, p);
    // Prix donné par une variable (ex. STRIPE_PRICE_METHODE) : il prime sur le lookup_key.
    for (const spec of Object.values(PLANS)) {
      const id = spec.priceEnv ? process.env[spec.priceEnv]?.trim() : "";
      if (id) {
        const p = await stripe.prices.retrieve(id).catch(() => null);
        if (p?.active) put(spec.lookupKey, p);
      }
    }
    _cache = { at: Date.now(), prices };
    return prices;
  } catch {
    return _cache?.prices ?? {};
  }
}

/**
 * lookup_keys demandées à Stripe pour l'affichage : la clé PRINCIPALE de chaque offre (jamais les
 * anciennes, reconnues en lecture seulement). Stripe en accepte 10 au plus par `prices.list`.
 */
export function offerLookupKeys(): string[] {
  return Object.values(PLANS).map((p) => p.lookupKey);
}

export async function listOffers(): Promise<Offer[]> {
  return offersFrom(await stripePrices(), fromCenti(subscriptionMonthlyCreditsCenti()));
}

/** Les offres à partir des prix Stripe résolus (pur, testé sans réseau). */
export function offersFrom(prices: Record<string, Pick<PriceInfo, "amount" | "currency">>, perMonth: number): Offer[] {
  // Stripe joignable mais un pack (ou la méthode à vie) sans prix (pas encore créé dans ce compte) : on le cache plutôt
  // que d'afficher une offre impossible à acheter. Sans aucun prix, tout reste affiché « indisponible ».
  const resolved = Object.keys(prices).length > 0;
  return (Object.keys(PLANS) as PlanKey[]).filter((plan) => !resolved || PLANS[plan].mode !== "payment" || !!prices[PLANS[plan].lookupKey]).map((plan) => {
    const spec = PLANS[plan];
    const p = prices[spec.lookupKey];
    return {
      plan,
      kind: spec.mode === "subscription" ? "subscription" : plan === "pass_examens" ? "pass" : spec.credits ? "pack" : "lifetime",
      label: spec.label,
      credits: spec.mode === "subscription" ? perMonth : plan === "pass_examens" ? fromCenti(passCreditsCenti()) : spec.credits ?? 0,
      interval: spec.mode === "subscription" ? (plan === "pro_yearly" ? "year" : "month") : null,
      price: p ? { amount: p.amount, currency: p.currency } : null,
    };
  });
}

/**
 * lookup_key d'un PRIX Stripe par son id — le format d'API récent ne transmet
 * plus que l'id du prix dans les factures (`pricing.price_details.price`).
 * Cache des prix Cortex (rafraîchi si l'id est inconnu et le cache âgé).
 */
export async function lookupKeyOfPriceId(priceId: string): Promise<string | null> {
  const find = (prices: Record<string, PriceInfo>) => Object.entries(prices).find(([, p]) => p.id === priceId)?.[0] ?? null;
  const hit = find(await stripePrices());
  if (hit) return hit;
  if (_cache && Date.now() - _cache.at > 60_000) { _cache = null; return find(await stripePrices()); }
  return null;
}

/**
 * Id du prix Stripe d'une offre pour ouvrir un Checkout : la variable de secours de l'offre si elle
 * est posée et active (STRIPE_PRICE_METHODE), sinon le prix actif de son lookup_key. null : pas de prix.
 */
export async function priceIdFor(
  stripe: {
    prices: {
      list(p: { lookup_keys: string[]; active: boolean; limit: number }): Promise<{ data: Array<{ id: string }> }>;
      retrieve(id: string): Promise<{ id: string; active: boolean }>;
    };
  },
  plan: PlanKey,
): Promise<string | null> {
  const spec = PLANS[plan];
  const fromEnv = spec.priceEnv ? process.env[spec.priceEnv]?.trim() : "";
  // Variable périmée (prix archivé) : repli sur le lookup_key, comme stripePrices pour l'affichage.
  if (fromEnv && (await stripe.prices.retrieve(fromEnv).catch(() => null))?.active) return fromEnv;
  const prices = await stripe.prices.list({ lookup_keys: [spec.lookupKey], active: true, limit: 1 });
  return prices.data[0]?.id ?? null;
}
