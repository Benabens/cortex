import { AsyncLocalStorage } from "node:async_hooks";

/**
 * CANAL D'UNE ACTION — 'mcp' quand un assistant (Claude, ChatGPT…) appelle un outil du
 * connecteur (lib/mcp/server l'installe autour de chaque outil), 'web' sinon. Propagé aux
 * await comme l'utilisateur courant (db/context) : la réservation d'une génération le lit
 * pour l'écrire dans gen_events.via, que la console admin, l'analytique produit et la page
 * Usage du compte relisent. Pour un appel MCP, le client OAuth (oauth_clients.client_id)
 * l'accompagne : la page Usage dit quel assistant a lancé la génération.
 */
export type Channel = "web" | "mcp";

const channelCtx = new AsyncLocalStorage<{ channel: Channel; client: string | null }>();

export function runVia<T>(channel: Channel, fn: () => T, client: string | null = null): T {
  return channelCtx.run({ channel, client: client?.trim() ? client.trim().slice(0, 500) : null }, fn);
}

export function currentChannel(): Channel {
  return channelCtx.getStore()?.channel ?? "web";
}

/** Client OAuth de l'appel MCP en cours (client_id), ou null hors connecteur. */
export function currentClient(): string | null {
  return channelCtx.getStore()?.client ?? null;
}
