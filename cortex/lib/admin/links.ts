import { POSTHOG_UI_HOST } from "@/lib/analytics/posthog";

/**
 * Liens rapides de la console admin vers les outils d'exploitation. Rien d'écrit en dur
 * qui identifie un compte : Railway injecte lui-même les ids du service au runtime, le
 * mode Stripe suit la clé posée, Sentry et Railway réutilisent les adresses du bilan
 * (OPS_SENTRY_URL, OPS_RAILWAY_URL), PostHog celle du projet si ADMIN_POSTHOG_URL est posée.
 */
export type AdminLink = { key: "posthog" | "stripe" | "sentry" | "railway"; label: string; href: string };

export function adminLinks(env: Partial<NodeJS.ProcessEnv> = process.env): AdminLink[] {
  const live = /^(sk|rk)_live_/.test(env.STRIPE_SECRET_KEY?.trim() ?? "");
  const project = env.RAILWAY_PROJECT_ID?.trim();
  const service = env.RAILWAY_SERVICE_ID?.trim();
  const environment = env.RAILWAY_ENVIRONMENT_ID?.trim();
  const railway = env.OPS_RAILWAY_URL?.trim() || (project
    ? `https://railway.com/project/${project}${service ? `/service/${service}` : ""}${environment ? `?environmentId=${environment}` : ""}`
    : "https://railway.com/dashboard");
  // i18n-allow: noms de marque
  return [
    { key: "posthog", label: "PostHog", href: env.ADMIN_POSTHOG_URL?.trim() || POSTHOG_UI_HOST },
    // i18n-allow: noms de marque
    { key: "stripe", label: "Stripe", href: live ? "https://dashboard.stripe.com/dashboard" : "https://dashboard.stripe.com/test/dashboard" },
    // i18n-allow: noms de marque
    { key: "sentry", label: "Sentry", href: env.OPS_SENTRY_URL?.trim() || "https://sentry.io/issues/" },
    // i18n-allow: noms de marque
    { key: "railway", label: "Railway", href: railway },
  ];
}
