import { TABLES, tableDdl, type Col } from "./tables";

/**
 * DDL POSTGRES SANS ATTENTE : ce qui manque à un schéma (lu dans le catalogue), et comment le jouer
 * sans mettre les requêtes des autres en file. Partagé par le store global (db/auth-store), l'amorce
 * d'un tenant (db/driver-postgres) et les migrations du démarrage (lib/tenant-migrations).
 */

/** Attente de verrou d'une DDL : au-delà, elle ferait la queue devant toutes les requêtes de la table. */
export const DDL_LOCK_TIMEOUT = "SET LOCAL lock_timeout = 3000";
const DDL_TRIES = 10;
const DDL_PAUSE_MS = 1000;
/** Verrou pris ailleurs, interblocage, ou objet créé au même instant par un autre process : à rejouer. */
const DDL_RETRY_CODES = new Set(["55P03", "40P01", "42P07", "42P06", "42710", "42701"]);
function ddlRetryable(e: unknown): boolean {
  const { code, message } = (e ?? {}) as { code?: string; message?: string };
  // 23505 sur un index du catalogue : deux créations simultanées ; sur une table à nous : vrai doublon.
  return DDL_RETRY_CODES.has(code ?? "") || (code === "23505" && /"pg_\w+_index"/.test(message ?? ""));
}


/** Rejoue `run` (une transaction, annulée en entier à chaque refus) tant que la cause est passagère. */
export async function retryDdl<T>(label: string, run: () => Promise<T>, tries = DDL_TRIES): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await run();
    } catch (e) {
      if (i >= tries || !ddlRetryable(e)) throw e;
      console.warn(`[ddl] à rejouer (${(e as { code?: string }).code}), essai ${i}/${tries} : ${label}`);
      await new Promise((r) => setTimeout(r, DDL_PAUSE_MS));
    }
  }
}

/** Index plein-texte du tenant, posé à son amorçage ou par les migrations. */
const SEARCH_IDX = "items_search_idx";
const SEARCH_IDX_DDL = `CREATE INDEX IF NOT EXISTS ${SEARCH_IDX} ON items USING GIN (to_tsvector('simple', coalesce(text_norm, '')))`;

/** Ce qui existe dans un schéma : colonnes par table, et noms d'index. */
export type Existing = { cols: Map<string, Set<string>>; indexes: Set<string> };

export const ident = (s: string) => `"${s.replaceAll('"', '""')}"`;

/** Même DDL que q.ensureColumns (db/q.ts) : un test compare les deux schémas obtenus. */
function addColumnDdl(table: string, c: Col): string {
  const type = c.type === "int" ? "integer" : c.type === "real" ? "double precision" : "text";
  const def = c.def !== undefined && c.def !== "NOW" ? ` DEFAULT ${c.def}` : "";
  return `ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS ${c.name} ${type}${c.nn ? " NOT NULL" : ""}${def}`;
}

/** DDL à jouer pour amener ce schéma à db/tables.ts ; vide = à jour. `undefined` : schéma absent. */
export function tenantGaps(schema: string, have: Existing | undefined): string[] {
  const out: string[] = have ? [] : [`CREATE SCHEMA IF NOT EXISTS ${ident(schema)}`];
  for (const spec of TABLES) {
    const cols = have?.cols.get(spec.name);
    const [create, ...indexes] = tableDdl(spec, "postgres");
    if (!cols) out.push(create);
    else for (const c of spec.cols) if (!cols.has(c.name)) out.push(addColumnDdl(spec.name, c));
    // Les index après les colonnes : ils peuvent porter sur une colonne ajoutée.
    (spec.uniqueIndexes ?? []).forEach((idx, i) => { if (!have?.indexes.has(idx.name)) out.push(indexes[i]); });
  }
  if (!have?.indexes.has(SEARCH_IDX)) out.push(SEARCH_IDX_DDL);
  return out;
}

/**
 * Lecture du catalogue, en une requête, pour les schémas que choisit `where` (sur n.nspname) ; un schéma
 * absent n'y figure pas. CREATE INDEX et ADD COLUMN « IF NOT EXISTS » prennent leur verrou même sans rien
 * à faire : on lit donc d'abord, et on ne joue que les manques.
 */
export function catalogSql(where: string): string {
  return `SELECT n.nspname::text AS schema, c.relname::text AS rel, c.relkind::text AS kind,
            (SELECT string_agg(a.attname::text, ',') FROM pg_attribute a
              WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped AND c.relkind = 'r') AS cols
       FROM pg_namespace n LEFT JOIN pg_class c ON c.relnamespace = n.oid AND c.relkind IN ('r', 'i')
      WHERE n.nspname ${where}`;
}

export function parseCatalog(rows: Record<string, unknown>[]): Map<string, Existing> {
  const out = new Map<string, Existing>();
  for (const r of rows as Array<{ schema: string; rel: string | null; kind: string | null; cols: string | null }>) {
    let e = out.get(r.schema);
    if (!e) out.set(r.schema, (e = { cols: new Map(), indexes: new Set() }));
    if (r.rel && r.kind === "r") e.cols.set(r.rel, new Set((r.cols ?? "").split(",")));
    else if (r.rel) e.indexes.add(r.rel);
  }
  return out;
}
