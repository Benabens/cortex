import { NextResponse } from "next/server";
import { POSTHOG_UI_HOST, posthogConfig, rememberTrackingChoice, trackingRefused } from "@/lib/analytics/posthog";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Configuration de l'analytique du navigateur (components/ProductAnalytics), lue au runtime
 * (pages prérendues au build sans les variables de la prod) : 204 sans clé PostHog ou si le
 * navigateur refuse le suivi (DNT, GPC, choix mémorisé sur le compte) — posthog-js n'est alors jamais téléchargé. Avec
 * une session, l'identifiant INTERNE du compte (jamais l'e-mail) pour identify(). Public :
 * la page de connexion compte aussi.
 */
export async function GET(req: Request) {
  const config = posthogConfig();
  if (!config) return new NextResponse(null, { status: 204, headers: { "cache-control": "no-store" } });
  let distinctId: string | null = null;
  if (process.env.AUTH_ENABLED === "1") {
    try {
      const { auth } = await import("@/lib/auth");
      distinctId = (await auth())?.user?.id ?? null;
    } catch {
      distinctId = null;
    }
  }
  // Le choix du navigateur est mémorisé sur le compte : il vaut aussi pour les événements
  // envoyés plus tard hors requête (worker, webhook Stripe).
  const refused = trackingRefused(req.headers);
  if (distinctId) await rememberTrackingChoice(distinctId, refused);
  if (refused) return new NextResponse(null, { status: 204, headers: { "cache-control": "no-store" } });
  return NextResponse.json({ key: config.key, apiHost: "/api/ph", uiHost: POSTHOG_UI_HOST, distinctId }, { headers: { "cache-control": "no-store, private" } });
}
