import { AsyncLocalStorage } from "node:async_hooks";
import { currentUser, tenantSchema } from "./context";
import { currentCourse } from "./client";
import { registerDriver, type QueryDriver, type RunResult, type SqlParam } from "./q";
import { DDL_LOCK_TIMEOUT, catalogSql, parseCatalog, retryDdl, tenantGaps } from "./pg-ddl";
import { allDdl } from "./tables";

/**
 * Driver Postgres de la façade q (voie « production », DB_DRIVER=postgres).
 *
 * MULTI-TENANT PAR SCHÉMA : chaque (utilisateur, cours) a son schéma PG
 * `t_<user>_<cours>` (cf. db/context.ts). L'isolation est structurelle : le
 * search_path de la connexion détermine seul les tables visibles — le SQL
 * applicatif (portable, placeholders `?`) est identique au mode SQLite.
 *
 * DEUX BACKENDS, choisis par DATABASE_URL :
 *  - postgres://…  → postgres.js, un POOL PAR TENANT (search_path fixé à la
 *    connexion — symétrique du cache « une connexion SQLite par cours »).
 *  - pglite://<dir> ou pglite://memory → PGlite (Postgres WASM in-process) :
 *    zéro Docker, pour les tests (isolation multi-tenant prouvable en CI) et
 *    la démo locale. Connexion unique sérialisée + SET search_path par tenant.
 */

type PgRows = Record<string, unknown>[];

interface TenantExec {
  /** Exécute une requête $1-paramétrée dans le schéma du tenant. */
  query(text: string, params: SqlParam[]): Promise<{ rows: PgRows; count: number }>;
  /** Exécute du DDL/multi-statements dans le schéma du tenant. */
  exec(text: string): Promise<void>;
  /** Transaction : tout callback exécuté sur la MÊME connexion, BEGIN/COMMIT géré. */
  begin<T>(fn: (tx: TenantExec) => Promise<T>): Promise<T>;
}

export function databaseUrl(): string {
  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new Error(
      "DB_DRIVER=postgres exige DATABASE_URL (postgres://… / postgresql://… ou pglite://<dossier>|pglite://memory)."
    );
  }
  return url;
}

/** Traduit les placeholders `?` en `$1…$n` (hors chaînes '…' et identifiants "…"). */
export function toDollarParams(sql: string): string {
  let out = "";
  let n = 0;
  let inS = false;
  let inD = false;
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    if (inS) {
      out += ch;
      if (ch === "'") {
        if (sql[i + 1] === "'") { out += "'"; i++; } else inS = false;
      }
    } else if (inD) {
      out += ch;
      if (ch === '"') inD = false;
    } else if (ch === "'") {
      inS = true; out += ch;
    } else if (ch === '"') {
      inD = true; out += ch;
    } else if (ch === "?") {
      out += `$${++n}`;
    } else {
      out += ch;
    }
  }
  return out;
}

// ─────────────────────────── backend postgres.js ───────────────────────────

/**
 * TYPES POSTGRES LUS COMME EN SQLITE. `postgres.js` rend un bigint (int8 : tout
 * `count(*)`, un `sum(...)::bigint`) en CHAÎNE, pour ne rien perdre au-delà de 2^53 ;
 * SQLite et PGlite (les tests) rendent un nombre. Le code, écrit pour SQLite, compare
 * et additionne ces valeurs : en prod, « 0 » passait pour vrai (`if (!items)`), et un
 * outil MCP renvoyait des chaînes là où son schéma attend des nombres (27/10/2026).
 * Les seuls bigint sont des agrégats et les identifiants de trois tables d'auth
 * (llm_usage, gen_events, credit_transactions), que authInsert convertissait déjà :
 * tous très loin de 2^53.
 */
export const PG_TYPES = {
  bigint: { to: 20, from: [20], serialize: (x: unknown) => String(x), parse: (x: string) => Number(x) },
};

type PostgresSql = import("postgres").Sql;

let _basePostgres: typeof import("postgres") | null = null;
function postgresLib(): typeof import("postgres") {
  if (!_basePostgres) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    _basePostgres = require("postgres");
  }
  return _basePostgres!;
}

const pgPools = new Map<string, PostgresSql>();
/** Opérations en cours par pool (cf. withPool) : un pool évincé n'est fermé qu'une fois libre. */
const poolUse = new Map<PostgresSql, number>();
/** Pools évincés du cache alors qu'une opération les tenait : fermés à la fin de la dernière. */
const retiring = new Set<PostgresSql>();

function retire(pool: PostgresSql): void {
  if (poolUse.get(pool)) { retiring.add(pool); return; }
  try { void pool.end({ timeout: 30 }).catch(() => {}); } catch { /* fermeture best-effort */ }
}
/**
 * Amorce de chaque schéma, en cours ou réussie (cf. ensureTenant). Retirer l'entrée suffit à
 * l'oublier, même en cours : elle ne se réinscrit jamais elle-même.
 */
const bootstraps = new Map<string, Promise<void>>();

/** Nombre max de pools tenant gardés vivants (1 pool = jusqu'à PG_POOL_MAX
 *  connexions). Au-delà, le plus anciennement utilisé est fermé : sans cette
 *  borne, un balayage périodique de N tenants ouvrirait N pools et épuiserait
 *  `max_connections` du Postgres managé. */
function maxPools(): number {
  const n = Number(process.env.PG_MAX_TENANT_POOLS);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 8;
}

function poolFor(schema: string): PostgresSql {
  let pool = pgPools.get(schema);
  if (!pool) {
    const postgres = postgresLib();
    pool = postgres(databaseUrl(), {
      max: Math.max(1, Number(process.env.PG_POOL_MAX) || 3),
      connection: { search_path: `"${schema}"` },
      onnotice: () => {},
      idle_timeout: 30,
      types: PG_TYPES,
    });
    pgPools.set(schema, pool);
    // Éviction LRU (Map = ordre d'insertion) au-delà du plafond. On NE retire
    // PAS le schéma de `bootstraps` : le DDL a bien été appliqué et il le
    // reste — le rejouer à chaque va-et-vient rendrait un balayage périodique
    // très coûteux. Un pool encore tenu par une opération (amorce d'un cours neuf, transaction)
    // n'est fermé qu'à la fin de celle-ci : `end()` refuse toute requête qui n'est pas déjà partie,
    // et l'amorce en attente tombait sur « write CONNECTION_ENDED » (CI locale du 27/12/2026, e2e :
    // POST /api/courses en 500 pendant que d'autres cours étaient touchés).
    while (pgPools.size > maxPools()) {
      const oldest = pgPools.keys().next().value as string | undefined;
      if (!oldest || oldest === schema) break;
      const victim = pgPools.get(oldest)!;
      pgPools.delete(oldest);
      retire(victim);
    }
  } else {
    // Rafraîchit la position LRU.
    pgPools.delete(schema);
    pgPools.set(schema, pool);
  }
  return pool;
}

/**
 * Postgres REJETTE les octets NUL (\u0000) et les surrogates UTF-16 isolés dans
 * les text (« invalid byte sequence for encoding UTF8 ») — sqlite les tolère,
 * et les textes extraits de PDF en contiennent. Assainissement au niveau du
 * driver : TOUT chemin d'écriture est couvert (ingest, jobs, uploads…), même
 * recette que scripts/migrate-to-postgres.ts (perte limitée aux octets invalides).
 */
export function pgSafeParams<T>(params: T[]): T[] {
  let changed = false;
  const out = params.map((v) => {
    // postgres.js refuse undefined (UNDEFINED_VALUE) là où sqlite et PGlite écrivent NULL : un
    // champ absent faisait échouer tout un examen en prod (banc du 04/11/2026, synth-docx).
    if (v === undefined) { changed = true; return null as unknown as T; }
    if (typeof v !== "string") return v;
    const clean = (v.includes("\u0000") ? v.replaceAll("\u0000", "") : v).toWellFormed();
    if (clean !== v) changed = true;
    return clean as unknown as T;
  });
  return changed ? out : params;
}

/**
 * Une opération sur le pool du schéma, résolu À L'APPEL (jamais capturé : un TenantExec gardé
 * pendant une attente reprend un pool neuf si le sien a été évincé) et tenu jusqu'à sa fin.
 */
async function withPool<T>(schema: string, fn: (sql: PostgresSql) => Promise<T>): Promise<T> {
  const pool = poolFor(schema);
  poolUse.set(pool, (poolUse.get(pool) ?? 0) + 1);
  try {
    return await fn(pool);
  } finally {
    const left = (poolUse.get(pool) ?? 1) - 1;
    if (left > 0) poolUse.set(pool, left);
    else {
      poolUse.delete(pool);
      if (retiring.delete(pool)) retire(pool);
    }
  }
}

function postgresJsExec(schema: string): TenantExec {
  // Dans une transaction : la connexion réservée par `begin`, tenue par withPool jusqu'au bout.
  const wrap = (sql: PostgresSql): TenantExec => ({
    async query(text, params) {
      const r = await sql.unsafe(text, pgSafeParams(params) as never[]);
      return { rows: r as unknown as PgRows, count: r.count ?? (Array.isArray(r) ? r.length : 0) };
    },
    async exec(text) {
      await sql.unsafe(text).simple();
    },
    async begin(fn) {
      return sql.begin(async (tsql) => fn(wrap(tsql as unknown as PostgresSql))) as Promise<never>;
    },
  });
  return {
    query: (text, params) => withPool(schema, (sql) => wrap(sql).query(text, params)),
    exec: (text) => withPool(schema, (sql) => wrap(sql).exec(text)),
    begin: (fn) => withPool(schema, (sql) => wrap(sql).begin(fn)),
  };
}

// ─────────────────────────── backend PGlite ───────────────────────────

type PGliteInstance = {
  query(text: string, params?: unknown[]): Promise<{ rows: PgRows; affectedRows?: number }>;
  exec(text: string): Promise<unknown>;
  transaction<T>(fn: (tx: {
    query(text: string, params?: unknown[], options?: { rowMode?: "array" }): Promise<{ rows: PgRows; affectedRows?: number; fields?: Array<{ name: string }> }>;
  }) => Promise<T>): Promise<T>;
};

let _pglite: PGliteInstance | null = null;
let _pgliteChain: Promise<unknown> = Promise.resolve();
let _pgliteSchema: string | null = null;

async function pgliteInstance(): Promise<PGliteInstance> {
  if (!_pglite) {
    const target = databaseUrl().replace(/^pglite:\/\//, "");
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { PGlite } = require("@electric-sql/pglite") as typeof import("@electric-sql/pglite");
    _pglite = new PGlite(target === "memory" ? undefined : target) as unknown as PGliteInstance;
  }
  return _pglite;
}

/** PGlite = une seule connexion → tout passe par une file FIFO + SET search_path. */
function pgliteSerial<T>(fn: () => Promise<T>): Promise<T> {
  const next = _pgliteChain.then(fn, fn);
  _pgliteChain = next.then(() => undefined, () => undefined);
  return next as Promise<T>;
}

function pgliteExec(schema: string): TenantExec {
  const setPath = async (db: PGliteInstance) => {
    if (_pgliteSchema !== schema) {
      await db.exec(`SET search_path TO "${schema}"`);
      _pgliteSchema = schema;
    }
  };
  return {
    query(text, params) {
      return pgliteSerial(async () => {
        const db = await pgliteInstance();
        await setPath(db);
        const r = await db.query(text, pgSafeParams(params) as unknown[]);
        return { rows: r.rows, count: r.affectedRows ?? r.rows.length };
      });
    },
    exec(text) {
      return pgliteSerial(async () => {
        const db = await pgliteInstance();
        await setPath(db);
        await db.exec(text);
      });
    },
    begin<T>(fn: (tx: TenantExec) => Promise<T>): Promise<T> {
      return pgliteSerial(async () => {
        const db = await pgliteInstance();
        await setPath(db);
        return db.transaction(async (tx) => {
          const txExec: TenantExec = {
            async query(text, params) {
              const r = await tx.query(text, pgSafeParams(params) as unknown[]);
              return { rows: r.rows, count: r.affectedRows ?? r.rows.length };
            },
            async exec(text) {
              await tx.query(text);
            },
            begin() {
              throw new Error("PGlite : transaction imbriquée non supportée");
            },
          };
          return fn(txExec);
        });
      });
    },
  };
}

// ─────────────────────────── bootstrap tenant + driver ───────────────────────────

function isPglite(): boolean {
  return databaseUrl().startsWith("pglite://");
}

function rawExec(schema: string): TenantExec {
  return isPglite() ? pgliteExec(schema) : postgresJsExec(schema);
}

/**
 * HYDRATATION des nouveaux tenants (opt-in SEED_NEW_TENANTS=1) :
 * un user fraîchement inscrit reçoit une COPIE SQL du contenu de COURS du
 * tenant de seed (owner, hydraté par prod-boot) — sources/items/vocab/annales/
 * programme/banque de révision/ADN — jamais les données PERSONNELLES
 * (faiblesses, planning, examens générés, jobs). Sans quoi un nouveau compte
 * a un tenant vide et ne peut rien générer. Idempotent (cible non vide → no-op).
 */
const SEED_CONTENT_TABLES = [
  "sources", "items", "vocab", "exam_refs", "exam_labels", "topics", "plan_chapters", "program_supports",
  "bank_questions", "revision_plan", "format_profile", "exam_dna", "exam_exercises", "exam_sessions", "course_facts",
];

async function hydrateFromSeedTenant(ex: TenantExec, schema: string): Promise<void> {
  if (process.env.SEED_NEW_TENANTS !== "1") return;
  const seedUser = process.env.CORTEX_SEED_USER || "owner";
  if (currentUser() === seedUser) return;
  const seedSchema = await resolveTenantSchema(seedUser, currentCourse());
  if (seedSchema === schema) return;
  const target = await ex.query(`SELECT count(*) n FROM items`, []);
  if (Number((target.rows[0] as { n?: number | string })?.n ?? 0) > 0) return; // déjà peuplé
  const seedThere = await ex.query(
    `SELECT 1 FROM information_schema.schemata WHERE schema_name = $1`, [seedSchema],
  );
  if (!seedThere.rows.length) return; // pas de seed pour ce cours
  for (const t of SEED_CONTENT_TABLES) {
    try {
      // Copie par NOMS DE COLONNES (jamais `SELECT *` : un ordre de colonnes
      // qui diverge entre les deux schémas — après l'ajout d'une colonne au
      // milieu de la spec — décalerait silencieusement les données).
      const cols = await ex.query(
        `SELECT column_name FROM information_schema.columns
         WHERE table_schema = $1 AND table_name = $2
           AND column_name IN (SELECT column_name FROM information_schema.columns
                               WHERE table_schema = $3 AND table_name = $2)
         ORDER BY ordinal_position`,
        [seedSchema, t, schema],
      );
      const names = cols.rows.map((r) => `"${(r as { column_name: string }).column_name}"`);
      if (!names.length) continue;
      const list = names.join(", ");
      await ex.exec(`INSERT INTO "${schema}".${t} (${list}) SELECT ${list} FROM "${seedSchema}".${t}`);
    } catch (e) {
      // Contenu partiel plutôt que crash — mais on TRACE (un échec silencieux
      // donnerait un tenant à moitié hydraté sans aucun diagnostic).
      // eslint-disable-next-line no-console
      console.warn(`[tenant] hydratation ${t} → ${schema} échouée :`, (e as Error)?.message?.slice(0, 200));
    }
  }
  // Les ids copiés sont explicites → resynchronise les séquences identity.
  for (const t of SEED_CONTENT_TABLES) {
    try {
      await ex.exec(
        `SELECT setval(pg_get_serial_sequence('"${schema}".${t}', 'id'), (SELECT coalesce(max(id), 1) FROM "${schema}".${t}))`
      );
    } catch { /* pas de colonne id auto */ }
  }
}

/**
 * NOM DE SCHÉMA d'un tenant : celui ENREGISTRÉ dans public.tenants fait foi et
 * n'est jamais réécrit — la règle de nommage (tenantSchema) ne s'applique
 * qu'aux tenants nouveaux. Sans cela, un changement de règle (identifiants
 * longs désormais suffixés) créerait un schéma vide à côté des données.
 */
const schemaByTenant = new Map<string, string>();
type RegistryLookup = (userId: string, courseId: string) => Promise<string | null>;
const defaultRegistryLookup: RegistryLookup = async (userId, courseId) => {
  const r = await rawExec("public").query(
    `SELECT schema_name FROM public.tenants WHERE user_id = $1 AND course = $2`, [userId, courseId],
  );
  const registered = (r.rows[0] as { schema_name?: string } | undefined)?.schema_name;
  return registered ? String(registered) : null;
};
let registryLookup: RegistryLookup = defaultRegistryLookup;
/** (tests) remplace la lecture du registre pour simuler une panne. */
export function setTenantRegistryLookupForTests(fn: RegistryLookup | null): void {
  registryLookup = fn ?? defaultRegistryLookup;
  schemaByTenant.clear();
}
export async function resolveTenantSchema(userId: string, courseId: string): Promise<string> {
  const key = `${userId}\u0000${courseId}`;
  const cached = schemaByTenant.get(key);
  if (cached) return cached;
  let name = tenantSchema(userId, courseId);
  try {
    const registered = await registryLookup(userId, courseId);
    if (registered) name = registered;
  } catch (e) {
    // Seule la table ABSENTE (42P01 : base neuve, avant la première DDL) vaut
    // « aucun nom enregistré ». Toute autre panne (pool, timeout, réseau) fait
    // échouer la requête : on ne crée jamais un schéma vide à côté des données,
    // et rien n'est mis en cache — le prochain accès relira le registre.
    if ((e as { code?: string } | null)?.code !== "42P01") throw e;
  }
  schemaByTenant.set(key, name);
  return name;
}

/** Oublie un tenant (schéma supprimé) : le prochain accès repart du registre. */
export function forgetTenant(userId: string, courseId: string): void {
  const key = `${userId}\u0000${courseId}`;
  const name = schemaByTenant.get(key);
  schemaByTenant.delete(key);
  if (name) bootstraps.delete(name);
}

/** Ce qui manque au schéma par rapport à db/tables.ts (une lecture du catalogue, aucun verrou). */
async function missingDdl(target: TenantExec, schema: string): Promise<string[]> {
  return tenantGaps(schema, parseCatalog((await target.query(catalogSql("= $1"), [schema])).rows).get(schema));
}

/** Registre et contenu de départ d'un tenant dont le schéma est à jour. Idempotent. */
async function registerTenant(target: TenantExec, schema: string): Promise<void> {
  // Registre GLOBAL des tenants (schéma public) : permet au boot de prod de
  // re-migrer/réconcilier tous les tenants connus (le nom de schéma seul ne
  // suffit pas — pgIdent tronque user/cours). Best-effort : jamais bloquant.
  try {
    await target.exec(
      `CREATE TABLE IF NOT EXISTS public.tenants (
        user_id text NOT NULL, course text NOT NULL,
        schema_name text NOT NULL, last_seen text NOT NULL,
        PRIMARY KEY (user_id, course))`
    );
    await target.query(
      `INSERT INTO public.tenants (user_id, course, schema_name, last_seen) VALUES ($1, $2, $3, $4)
       ON CONFLICT (user_id, course) DO UPDATE SET last_seen = EXCLUDED.last_seen`,
      [currentUser(), currentCourse(), schema, new Date().toISOString().slice(0, 19).replace("T", " ")]
    );
  } catch {
    // registre indisponible (ex. course/context hors chaîne) — le tenant reste fonctionnel
  }
  try { await hydrateFromSeedTenant(target, schema); } catch { /* best-effort */ }
}

/** Une requête attend derrière l'amorce : environ 20 s au plus, puis l'erreur ; l'accès suivant réessaie. */
const BOOTSTRAP_TRIES = 5;

/**
 * Met le schéma du tenant à jour, un seul process ou bundle à la fois. Appelé par ensureTenant seulement.
 * À jour (le cas de presque tous les premiers accès) : aucune DDL, donc aucun verrou. Avant, chaque
 * process rejouait tout, et le CREATE INDEX attendait, sans délai, la moindre écriture longue de
 * l'ancien conteneur, toutes les écritures suivantes du tenant en file derrière lui.
 */
async function bootstrapTenant(ex: TenantExec, schema: string): Promise<void> {
  const gaps = await missingDdl(ex, schema);
  if (isPglite()) {
    for (const stmt of gaps) {
      await ex.exec(stmt);
      _pgliteSchema = null; // le SET search_path a pu précéder la création du schéma → re-force
    }
    return registerTenant(ex, schema);
  }
  // L'hydratation d'un tenant neuf (SEED_NEW_TENANTS=1) reste sous le verrou.
  if (!gaps.length && process.env.SEED_NEW_TENANTS !== "1") return registerTenant(ex, schema);
  // `CREATE TABLE IF NOT EXISTS` n'est pas sûr face à deux transactions
  // concurrentes sur une table encore absente (collision pg_type). Le lock
  // transactionnel fonctionne aussi entre bundles/process Next distincts.
  await retryDdl(`amorce de ${schema}`, () => ex.begin(async (tx) => {
    await tx.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`cortex-tenant:${schema}`]);
    // Relu sous le verrou : un autre process vient peut-être de tout poser. Le délai ne couvre que la
    // DDL : ni l'attente de cet autre process, ni la copie du contenu de départ.
    await tx.exec(DDL_LOCK_TIMEOUT);
    for (const stmt of await missingDdl(tx, schema)) await tx.exec(stmt);
    await tx.exec("SET LOCAL lock_timeout TO DEFAULT");
    await registerTenant(tx, schema);
  }), BOOTSTRAP_TRIES);
}

/**
 * Amorce le tenant une fois par process ; les appels simultanés partagent la MÊME promesse. Chacun
 * rejouait la DDL à son tour : une rejouée pendant qu'un premier appel servi avait ouvert sa
 * transaction attendait son verrou (CREATE INDEX), et cette transaction pouvait attendre dans Node
 * une requête encore en file derrière la DDL — cycle invisible pour Postgres, blocage sans fin
 * (cours neuf, 14/12/2026). Un échec est rendu à tous ceux qui attendent, puis oublié : l'appel
 * suivant réessaie.
 */
async function ensureTenant(schema: string): Promise<TenantExec> {
  const ex = rawExec(schema);
  let ready = bootstraps.get(schema);
  if (!ready) {
    const started = bootstrapTenant(ex, schema);
    bootstraps.set(schema, started);
    started.catch(() => { if (bootstraps.get(schema) === started) bootstraps.delete(schema); });
    ready = started;
  }
  await ready;
  return ex;
}

/** Transaction en cours de la chaîne async courante (routage des q.* internes). */
const txCtx = new AsyncLocalStorage<TenantExec>();

async function executor(): Promise<TenantExec> {
  const tx = txCtx.getStore();
  if (tx) return tx;
  return ensureTenant(await resolveTenantSchema(currentUser(), currentCourse()));
}

const SCHEMA_DDL = new Set(allDdl("postgres"));

const postgresDriver: QueryDriver = {
  dialect: "postgres",

  async all<T>(sql: string, params: SqlParam[]): Promise<T[]> {
    const ex = await executor();
    return (await ex.query(toDollarParams(sql), params)).rows as T[];
  },

  async get<T>(sql: string, params: SqlParam[]): Promise<T | undefined> {
    const ex = await executor();
    return (await ex.query(toDollarParams(sql), params)).rows[0] as T | undefined;
  },

  async run(sql: string, params: SqlParam[]): Promise<RunResult> {
    const ex = await executor();
    const r = await ex.query(toDollarParams(sql), params);
    return { changes: r.count, lastInsertRowid: Number((r.rows[0] as { id?: number })?.id ?? 0) };
  },

  async insert(sql: string, params: SqlParam[]): Promise<number> {
    const ex = await executor();
    const withReturning = /returning\s/i.test(sql) ? sql : `${sql.replace(/;\s*$/, "")} RETURNING id`;
    const r = await ex.query(toDollarParams(withReturning), params);
    const id = (r.rows[0] as { id?: number })?.id;
    if (typeof id !== "number") throw new Error("INSERT sans id retourné (table sans colonne id ?)");
    return id;
  },

  async exec(sql: string): Promise<void> {
    const ex = await executor();
    // q.ensureTable : cette DDL vient d'être vérifiée par l'amorce du tenant. La rejouer ne coûterait pas
    // qu'un aller-retour : un CREATE INDEX IF NOT EXISTS attend les écritures en cours, sans délai.
    if (SCHEMA_DDL.has(sql)) return;
    await ex.exec(sql);
  },

  async tx<T>(fn: () => Promise<T>): Promise<T> {
    if (txCtx.getStore()) return fn(); // tx imbriquée → aplatie (même sémantique que le driver sqlite)
    const ex = await executor();
    return ex.begin((tex) => txCtx.run(tex, fn));
  },

  async columns(table: string): Promise<string[]> {
    const ex = await executor();
    const r = await ex.query(
      `SELECT column_name FROM information_schema.columns WHERE table_schema = $1 AND table_name = $2`,
      [await resolveTenantSchema(currentUser(), currentCourse()), table]
    );
    return r.rows.map((row) => String((row as { column_name: string }).column_name));
  },

  async addColumn(table: string, colDdl: string): Promise<void> {
    const ex = await executor();
    await ex.exec(`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS ${colDdl}`);
  },
};

registerDriver(postgresDriver);

export { postgresDriver };

/**
 * Transaction PGlite sur le schéma `public` (store d'auth). Sérialisée avec le
 * reste de la file : rien ne peut s'intercaler entre ses requêtes — c'est ce
 * qui rend la réservation de crédits atomique aussi sur ce backend.
 */
export async function pglitePublicTransaction<T>(
  fn: (query: (text: string, params: SqlParam[]) => Promise<PgRows>) => Promise<T>,
): Promise<T> {
  return pgliteSerial(async () => {
    const db = await pgliteInstance();
    await db.exec(`SET search_path TO public`);
    _pgliteSchema = null;
    return db.transaction(async (tx) => fn(async (text, params) => (await tx.query(text, pgSafeParams(params) as unknown[])).rows));
  });
}

/** Lecture de la console « Données » : noms des colonnes (doublons gardés) et lignes en tableaux. */
export type ReadRows = { columns: string[]; rows: unknown[][] };
export type ReadOnlyQuery = (text: string) => Promise<ReadRows>;

/** Transaction PGlite en lecture seule sur `public` (console « Données ») : réglages d'abord, lignes en tableaux. */
export async function pglitePublicReadOnly<T>(setup: string[], fn: (read: ReadOnlyQuery) => Promise<T>): Promise<T> {
  return pgliteSerial(async () => {
    const db = await pgliteInstance();
    await db.exec(`SET search_path TO public`);
    _pgliteSchema = null;
    return db.transaction(async (tx) => {
      for (const s of setup) await tx.query(s);
      return fn(async (text) => {
        const r = await tx.query(text, [], { rowMode: "array" });
        return { columns: (r.fields ?? []).map((f) => f.name), rows: r.rows as unknown as unknown[][] };
      });
    });
  });
}

/** Requête PGlite sur le schéma `public` (store d'auth) — sérialisée avec le reste. */
export async function pglitePublicQuery(text: string, params: SqlParam[]): Promise<PgRows> {
  return pgliteSerial(async () => {
    const db = await pgliteInstance();
    await db.exec(`SET search_path TO public`);
    _pgliteSchema = null; // le prochain appel tenant re-forcera son schéma
    const r = await db.query(text, pgSafeParams(params) as unknown[]);
    return r.rows;
  });
}

/** Ferme les pools (tests / arrêt propre). */
export async function closePostgres(): Promise<void> {
  for (const pool of [...pgPools.values(), ...retiring]) await pool.end({ timeout: 2 });
  retiring.clear();
  poolUse.clear();
  pgPools.clear();
  bootstraps.clear();
  // Le pool du store d'auth (schéma public) vit dans driver-postgres-auth : sans
  // sa fermeture, un processus de test ne rend jamais la main.
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { closeAuthPool } = require("./driver-postgres-auth") as typeof import("./driver-postgres-auth");
    await closeAuthPool();
  } catch { /* module non chargé */ }
  if (_pglite && "close" in _pglite) await (_pglite as unknown as { close(): Promise<void> }).close();
  _pglite = null;
  _pgliteSchema = null;
}
