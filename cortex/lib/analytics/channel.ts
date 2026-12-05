import { AsyncLocalStorage } from "node:async_hooks";

/**
 * CANAL D'UNE ACTION — 'mcp' quand un assistant (Claude, ChatGPT…) appelle un outil du
 * connecteur (lib/mcp/server l'installe autour de chaque outil), 'web' sinon. Propagé aux
 * await comme l'utilisateur courant (db/context) : la réservation d'une génération le lit
 * pour l'écrire dans gen_events.via, que la console admin et l'analytique produit relisent.
 */
export type Channel = "web" | "mcp";

const channelCtx = new AsyncLocalStorage<Channel>();

export function runVia<T>(channel: Channel, fn: () => T): T {
  return channelCtx.run(channel, fn);
}

export function currentChannel(): Channel {
  return channelCtx.getStore() ?? "web";
}
