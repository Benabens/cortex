/**
 * CONSOLE ADMIN — l'état partagé dans l'URL (période, comparaison, métrique choisie). Sans import
 * serveur : la barre latérale (client) et les liens des pages (serveur) l'utilisent tous deux.
 */
export const URL_STATE_KEYS = ["p", "cmp", "m"] as const;
export type UrlStateKey = (typeof URL_STATE_KEYS)[number];

/** Les clés d'état présentes, lues par `get` ; `keys` restreint (la métrique ne vaut que pour le cockpit). */
export function keptQuery(get: (k: UrlStateKey) => string | null | undefined, keys: readonly UrlStateKey[] = URL_STATE_KEYS): URLSearchParams {
  const q = new URLSearchParams();
  for (const k of keys) {
    const v = get(k);
    if (v) q.set(k, v);
  }
  return q;
}
