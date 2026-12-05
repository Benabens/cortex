import { authGet } from "@/db/auth-store";
import { currentUser } from "@/db/context";
import { GENERATION_JOBS } from "@/lib/admin/metrics";
import { currentChannel } from "./channel";
import { trackServerEvent } from "./posthog";

/**
 * Événements de génération pour l'analytique produit (lib/analytics/posthog) : type de job
 * et canal (web ou MCP), rien d'autre — ni cours, ni contenu. Sans clé PostHog, aucun effet.
 */

/** À la création d'un job (requête en cours : le canal est celui de l'appel). */
export function trackGenerationStarted(type: string, existing: boolean): void {
  if (existing || !GENERATION_JOBS.has(type)) return;
  trackServerEvent("generation_started", currentUser(), { type, via: currentChannel() });
}

/** À l'état terminal d'un job (souvent dans le worker, hors requête) : le canal est relu sur sa réservation. */
export function trackGenerationCompleted(type: string, status: string, creditRef: string | null): void {
  if (!GENERATION_JOBS.has(type) || !process.env.NEXT_PUBLIC_POSTHOG_KEY) return;
  const user = currentUser();
  void (async () => {
    const row = creditRef ? await authGet<{ via: string | null }>(`SELECT via FROM gen_events WHERE ref = ? LIMIT 1`, creditRef).catch(() => null) : null;
    trackServerEvent("generation_completed", user, { type, status, via: row?.via === "mcp" || row?.via === "web" ? row.via : null });
  })().catch(() => {});
}
