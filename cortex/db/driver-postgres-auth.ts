import type { SqlParam } from "./q";
import { PG_TYPES, databaseUrl, pglitePublicQuery, pglitePublicReadOnly, pglitePublicTransaction, pgSafeParams, type ReadOnlyQuery } from "./driver-postgres";

/**
 * Accès Postgres du store d'auth : schéma `public`, HORS search_path tenant.
 * Supporte les deux backends (postgres.js / PGlite) comme driver-postgres.
 */

type PostgresSql = import("postgres").Sql;

let _pool: PostgresSql | null = null;

export async function authPgQuery(text: string, params: SqlParam[]): Promise<Record<string, unknown>[]> {
  const url = databaseUrl();
  if (url.startsWith("pglite://")) {
    return pglitePublicQuery(text, params);
  }
  if (!_pool) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const postgres = require("postgres") as typeof import("postgres");
    // Une connexion par réservation en cours (transaction dédiée) : le pool doit
    // en offrir assez pour des réservations vraiment concurrentes (PG_AUTH_POOL_MAX, défaut 4).
    const max = Math.max(1, Number(process.env.PG_AUTH_POOL_MAX) || 4);
    _pool = postgres(url, { max, connection: { search_path: "public" }, onnotice: () => {}, types: PG_TYPES });
  }
  const r = await _pool.unsafe(text, pgSafeParams(params) as never[]);
  return r as unknown as Record<string, unknown>[];
}

export type AuthPgQuery = (text: string, params: SqlParam[]) => Promise<Record<string, unknown>[]>;

/**
 * Transaction sur le store d'auth. postgres.js : `begin` (connexion dédiée,
 * COMMIT/ROLLBACK automatiques) ; PGlite : transaction sérialisée.
 */
export async function authPgTx<T>(fn: (query: AuthPgQuery) => Promise<T>): Promise<T> {
  const url = databaseUrl();
  if (url.startsWith("pglite://")) {
    return pglitePublicTransaction((query) => fn(query as AuthPgQuery));
  }
  if (!_pool) await authPgQuery("SELECT 1", []);
  return _pool!.begin(async (sql) => fn(async (text, params) =>
    (await sql.unsafe(text, pgSafeParams(params) as never[])) as unknown as Record<string, unknown>[]
  )) as Promise<T>;
}


/**
 * Transaction en LECTURE SEULE sur le store d'auth (console « Données ») : `SET TRANSACTION READ ONLY`
 * avant toute instruction, délai par instruction, attente de verrou courte. Lignes en tableaux, pour
 * garder deux colonnes de même nom.
 */
export async function authPgReadOnly<T>(timeoutMs: number, fn: (read: ReadOnlyQuery) => Promise<T>): Promise<T> {
  const setup = [
    "SET TRANSACTION READ ONLY",
    `SET LOCAL statement_timeout = ${Math.max(1, Math.floor(timeoutMs))}`,
    "SET LOCAL lock_timeout = 1000",
  ];
  if (databaseUrl().startsWith("pglite://")) return pglitePublicReadOnly(setup, fn);
  if (!_pool) await authPgQuery("SELECT 1", []);
  return _pool!.begin(async (sql) => {
    for (const s of setup) await sql.unsafe(s);
    return fn(async (text) => {
      // Protocole étendu : une seule instruction par appel, même si un « ; » passait le garde. Sans
      // paramètre, postgres.js prend le protocole simple (plusieurs instructions) ; `simple` est lu à
      // l'exécution (node_modules/postgres/src/index.js) mais absent de ses types.
      const r = await sql.unsafe(text, [], { simple: false } as Parameters<typeof sql.unsafe>[2]).values();
      return { columns: (r.columns ?? []).map((c) => c.name), rows: r as unknown as unknown[][] };
    });
  }) as Promise<T>;
}

/** Ferme le pool du store d'auth (tests, arrêt propre). */
export async function closeAuthPool(): Promise<void> {
  if (_pool) { await _pool.end({ timeout: 2 }); _pool = null; }
}
