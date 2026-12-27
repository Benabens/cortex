import { AsyncResource } from "node:async_hooks";
import { databaseUrl } from "@/db/driver-postgres";
import { dbDriverName } from "@/db/q";

/**
 * UN RANGEMENT À LA FOIS PAR COURS (lib/push/store) : deux envois simultanés du même contenu n'en font
 * pas deux copies. Dans le process, une file ; entre deux conteneurs (déploiement chevauché), le verrou
 * `pg_advisory_xact_lock` des autres sections critiques, rendu tout seul si le conteneur meurt.
 *
 * Il a son propre petit pool : la section critique dure le temps d'un envoi au seau et passe elle-même par
 * les pools de l'app. Pris sur l'un d'eux, quelques envois simultanés l'occuperaient en entier et
 * s'attendraient sans fin. SQLite et PGlite : un seul process, la file suffit.
 */
const POOL_MAX = 4;
type Sql = import("postgres").Sql;
const shared = ((globalThis as { __cortexPushLock?: { queue: Map<string, Promise<unknown>>; pool: Sql | null } }).__cortexPushLock ??= { queue: new Map(), pool: null });

/** À appeler avant chaque écriture : lève si le verrou est tombé (connexion perdue), un autre conteneur peut l'avoir. */
export type StillAlone = () => void;

export async function alone<T>(userId: string, courseId: string, fn: (check: StillAlone) => Promise<T>): Promise<T> {
  const key = `${userId}|${courseId}`;
  const locked = () => acrossContainers(key, fn);
  const run = (shared.queue.get(key) ?? Promise.resolve()).then(locked, locked);
  const settled = run.catch(() => {});
  shared.queue.set(key, settled);
  try { return await run; } finally { if (shared.queue.get(key) === settled) shared.queue.delete(key); }
}

/** (exporté pour les tests : deux conteneurs = deux files.) */
export async function acrossContainers<T>(key: string, fn: (check: StillAlone) => Promise<T>): Promise<T> {
  if (dbDriverName() !== "postgres" || databaseUrl().startsWith("pglite://")) return fn(() => {});
  if (!shared.pool) {
    const { default: postgres } = await import("postgres");
    shared.pool ??= postgres(databaseUrl(), { max: POOL_MAX, idle_timeout: 20, onnotice: () => {} });
  }
  // Le rappel de `begin` part d'un événement du socket : le contexte (compte, cours) est rattaché ici.
  const inContext = AsyncResource.bind(fn);
  let lost = false;
  const check = () => { if (lost) throw new Error("cortex push : verrou de rangement perdu (connexion à la base coupée), envoi à refaire"); };
  let running: Promise<T> | null = null;
  try {
    await shared.pool.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(hashtext(${`cortex:push:${key}`}))`;
      running = inContext(check);
      await running.catch(() => {}); // son erreur est rendue plus bas ; rien n'est à annuler dans cette transaction
      // Connexion tombée : ne plus rien lui demander (postgres.js lèverait hors de toute promesse).
      if (lost) await new Promise(() => {});
    });
  } catch (e) {
    // `begin` rend la main dès que la connexion tombe, le rangement court encore : sa prochaine écriture est
    // refusée, et on attend qu'il s'arrête avant de laisser passer le suivant de ce process. S'il avait déjà
    // tout écrit, son résultat reste vrai.
    lost = true;
    if (!running) throw e;
  }
  return running!;
}

/** (tests) ferme le pool du verrou. */
export async function closePushLock(): Promise<void> {
  const pool = shared.pool;
  shared.pool = null;
  await pool?.end({ timeout: 2 });
}
