import { log } from "@/lib/metrics";

/**
 * ANALYTIQUE PRODUIT (PostHog, région UE) — OPT-IN : sans NEXT_PUBLIC_POSTHOG_KEY, rien ne
 * part et rien ne se charge (invariant 6). Sans cookie ni stockage dans le navigateur
 * (components/ProductAnalytics : persistance en mémoire), donc sans bannière.
 *
 * Ce qui part : un nom d'événement, l'identifiant INTERNE du compte (jamais l'adresse
 * e-mail ni le nom) et quelques propriétés sans contenu (type de génération, canal web ou
 * MCP, formule achetée). Ce qui ne part jamais : contenu de cours, énoncés, noms de
 * fichiers, adresse IP du visiteur (les envois serveur partent de l'IP du serveur, la
 * géolocalisation y est coupée ; ceux du navigateur passent par le relais /api/ph qui ne
 * transmet pas l'IP du client). Un navigateur qui envoie Do Not Track ou Global Privacy
 * Control n'est pas suivi : ni côté navigateur, ni pour les événements serveur de sa requête,
 * ni — le choix étant mémorisé sur le compte (users.analytics_refused) — pour ceux envoyés
 * plus tard hors requête (worker, webhook Stripe).
 */

export const DEFAULT_POSTHOG_HOST = "https://eu.i.posthog.com";
/** Interface de PostHog (liens de la console admin) : la région UE du nuage. */
export const POSTHOG_UI_HOST = "https://eu.posthog.com";

export type PosthogConfig = { key: string; host: string };

export function posthogConfig(env: Partial<NodeJS.ProcessEnv> = process.env): PosthogConfig | null {
  const key = env.NEXT_PUBLIC_POSTHOG_KEY?.trim();
  if (!key || !/^phc_[A-Za-z0-9]{10,}$/.test(key)) return null;
  const raw = env.NEXT_PUBLIC_POSTHOG_HOST?.trim() || DEFAULT_POSTHOG_HOST;
  // L'hôte reçoit le relais du navigateur (app/api/ph) : https seulement, sans chemin.
  let host: string;
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:") return null;
    host = u.origin;
  } catch {
    return null;
  }
  return { key, host };
}

/** Do Not Track ou Global Privacy Control dans les en-têtes de la requête. */
export function trackingRefused(h: Pick<Headers, "get"> | null | undefined): boolean {
  return h?.get("dnt") === "1" || h?.get("sec-gpc") === "1";
}

export type ServerEvent =
  | "signup"
  | "course_created"
  | "source_uploaded"
  | "generation_started"
  | "generation_completed"
  | "checkout_started"
  | "subscription_started"
  | "pack_purchased"
  | "methode_purchased"
  | "pass_purchased";

type Props = Record<string, string | number | boolean | null>;

/** En-têtes de la requête en cours, s'il y en a une (route, action serveur) ; null dans un worker ou un webhook sans contexte. */
async function requestHeaders(): Promise<Pick<Headers, "get"> | null> {
  try {
    const { headers } = await import("next/headers");
    return await headers();
  } catch {
    return null;
  }
}

/**
 * Mémorise le choix du navigateur de ce compte (DNT/GPC) pour les événements envoyés plus tard
 * hors requête (fin d'une génération dans le worker, paiement confirmé par webhook Stripe).
 * Écrit seulement s'il change ; ne lève jamais.
 */
export async function rememberTrackingChoice(userId: string, refused: boolean): Promise<void> {
  try {
    const { authRun } = await import("@/db/auth-store");
    await authRun(`UPDATE users SET analytics_refused = ? WHERE id = ? AND coalesce(analytics_refused, 0) <> ?`, refused ? 1 : 0, userId, refused ? 1 : 0);
  } catch {
    // best-effort
  }
}

async function refusedForAccount(userId: string): Promise<boolean> {
  try {
    const { authGet } = await import("@/db/auth-store");
    const row = await authGet<{ r: number | null }>(`SELECT analytics_refused AS r FROM users WHERE id = ?`, userId);
    return Number(row?.r ?? 0) === 1;
  } catch {
    return false;
  }
}

/**
 * Envoie un événement serveur. Ne lève JAMAIS et n'attend pas plus de 2 s : l'analytique
 * ne doit ni casser ni ralentir une inscription, un paiement ou une génération.
 */
export async function captureServerEvent(event: ServerEvent, userId: string, props: Props = {}, fetchImpl: typeof fetch = fetch): Promise<void> {
  const config = posthogConfig();
  if (!config || !userId) return;
  try {
    // Dans une requête : son choix fait foi (et est mémorisé) ; hors requête : le dernier mémorisé.
    const h = await requestHeaders();
    if (h) {
      const refused = trackingRefused(h);
      await rememberTrackingChoice(userId, refused);
      if (refused) return;
    } else if (await refusedForAccount(userId)) return;
    const r = await fetchImpl(`${config.host}/i/v0/e/`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        api_key: config.key,
        event,
        distinct_id: userId,
        timestamp: new Date().toISOString(),
        // Envoi serveur : l'IP vue par PostHog est celle du serveur, la géolocaliser serait faux.
        properties: { ...props, $lib: "cortex-server", $geoip_disable: true },
      }),
      signal: AbortSignal.timeout(2000),
    });
    if (!r.ok) log("warn", "analytics.capture_failed", { event, status: r.status });
  } catch (e) {
    log("warn", "analytics.capture_failed", { event, message: e instanceof Error ? e.message.slice(0, 120) : String(e) });
  }
}

/** Même chose sans attendre (le code appelant ne doit pas dépendre de l'analytique). */
export function trackServerEvent(event: ServerEvent, userId: string, props: Props = {}): void {
  void captureServerEvent(event, userId, props).catch(() => {});
}
