/**
 * CONSOLE ADMIN — cache serveur court. Les faits de la console sont lus en une passe (plusieurs
 * dizaines de requêtes agrégées) : naviguer d'une page à l'autre, changer de période ou laisser le
 * fil d'activité se rafraîchir ne doit pas relire la base à chaque fois. Un seul lecteur (le
 * propriétaire), donc un cache de processus suffit ; deux demandes simultanées partagent la même
 * lecture en vol.
 */

type Entry<T> = { at: number; value: Promise<T> };
// Sur globalThis, pas en variable de module : Next charge ce module une fois par couche (pages,
// routes API). Le bouton « actualiser » (route) viderait sinon une copie que les pages ne lisent pas.
const shared = globalThis as typeof globalThis & { __cortexAdminCache?: Map<string, Entry<unknown>> };
const store = (shared.__cortexAdminCache ??= new Map<string, Entry<unknown>>());

export async function cached<T>(key: string, ttlMs: number, read: () => Promise<T>, now = Date.now()): Promise<T> {
  const hit = store.get(key) as Entry<T> | undefined;
  if (hit && now - hit.at < ttlMs) return hit.value;
  const value = read();
  store.set(key, { at: now, value });
  // Une lecture ratée ne reste pas en cache : la prochaine demande réessaie.
  value.catch(() => {
    if (store.get(key)?.value === value) store.delete(key);
  });
  return value;
}

/** Âge (ms) de la valeur en cache, null si absente : la console affiche « calculé il y a … ». */
export function cachedAt(key: string): number | null {
  return store.get(key)?.at ?? null;
}

/** Bouton « actualiser » et tests : oublie tout. */
export function clearAdminCache(): void {
  store.clear();
}
