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

/** À l'état terminal d'un job (souvent dans le worker, hors requête) : le canal est celui noté à sa création (jobs.via). */
export function trackGenerationCompleted(type: string, status: string, via: string | null): void {
  if (!GENERATION_JOBS.has(type)) return;
  trackServerEvent("generation_completed", currentUser(), { type, status, via: via === "mcp" || via === "web" ? via : null });
}
