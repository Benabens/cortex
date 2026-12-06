// i18n-allow-file: console interne du seul propriétaire (404 pour tout autre compte), en français
/**
 * CONSOLE ADMIN — exécution des requêtes de la page « Données », en trois barrières :
 *  1. le garde lexical (lib/admin/sql-guard) : une seule lecture, ni fonction du serveur ni table cachée ;
 *     les tables cachées sont lues dans la base à chaque fois (une table nouvelle reste cachée tant
 *     qu'on ne l'ajoute pas à EXPOSED_TABLES) ;
 *  2. une transaction en lecture seule (db/auth-store authReadOnly), 5 s par instruction en Postgres ;
 *  3. en Postgres, le plan (EXPLAIN VERBOSE, rien n'est exécuté) ne doit lire que des tables exposées du
 *     schéma public : ni catalogue, ni tables des cours, ni fonction du serveur passée entre les mailles.
 * Puis 500 lignes au plus, cellules rendues lisibles, chaque requête notée au journal d'audit.
 */
import { authReadOnly, authTx, type ReadOnlyQuery } from "@/db/auth-store";
import type { ReadRows } from "@/db/driver-postgres";
import { dbDriverName, nowStr } from "@/db/q";
import { checkReadOnlySql, isServerFunction } from "./sql-guard";

export const MAX_ROWS = 500;
export const TIMEOUT_MS = 5_000;
const MAX_CELL_CHARS = 1_000;
const MAX_COLUMNS = 100;
/** Poids total d'un résultat (caractères des cellules) : au-delà, les lignes suivantes sont coupées, comme au-delà de 500. */
const MAX_RESULT_CHARS = 2_000_000;

/** Les premières lignes qui tiennent dans le poids maximal ; `truncated` si on en a laissé. */
function fitRows(raw: unknown[][]): { rows: SqlCell[][]; truncated: boolean } {
  const rows: SqlCell[][] = [];
  let size = 0;
  for (const r of raw.slice(0, MAX_ROWS)) {
    const row = r.map(cell);
    size += row.reduce<number>((n, v) => n + (v === null ? 4 : String(v).length), 0);
    if (size > MAX_RESULT_CHARS && rows.length) return { rows, truncated: true };
    rows.push(row);
  }
  return { rows, truncated: raw.length > MAX_ROWS };
}

/** Les tables que la console lit, et ce qu'on y trouve. Tout le reste (jetons, secrets, état interne) est caché. */
export const EXPOSED_TABLES: Record<string, string> = {
  users: "comptes : e-mail, pays, inscription, dernière connexion",
  subscriptions: "abonnements Stripe : plan, statut, période",
  credit_transactions: "mouvements de crédits (centièmes), offerts compris",
  llm_usage: "appels au modèle : coût, jetons, latence, site d'appel",
  gen_events: "générations comptées par compte et par jour",
  stripe_payments: "paiements encaissés : montant, taxe, frais, devise",
  stripe_payment_losses: "remboursements et litiges par paiement",
  stripe_invoices: "factures d'abonnement et crédits accordés",
  stripe_purchases: "achats de packs de crédits",
  stripe_receipts: "reçus envoyés",
  stripe_orphan_reversals: "reprises sans paiement retrouvé",
  stripe_customers: "lien compte → client Stripe",
  question_reports: "signalements de questions",
  courses: "cours : propriétaire, examen, langue, format",
  course_creation_events: "créations de cours",
  course_deletions: "suppressions de cours en cours",
  tenants: "espace de données de chaque cours",
  exam_topic_runs: "outil gratuit « What's on my exam »",
  free_offers: "offres gratuites consommées",
  oauth_grants: "assistants connectés (MCP) par compte",
  mcp_conversations: "conversations MCP",
  job_queue: "file des jobs",
  active_jobs: "jobs en cours et dépense attendue",
  index_usage: "taille de l'index de recherche par cours",
  admin_audit: "journal des gestes de la console",
  terms_acceptances: "acceptations des CGV",
  withdrawal_requests: "demandes de rétractation",
  processed_events: "événements Stripe déjà traités",
};

export type SqlCell = string | number | null;
export type SqlResult = {
  columns: string[];
  rows: SqlCell[][];
  truncated: boolean;
  ms: number;
  dialect: "postgres" | "sqlite";
};
export type SqlOutcome =
  | { ok: true; result: SqlResult }
  | { ok: false; stage: "guard" | "plan" | "database" | "limit"; reason: string };

/** Une cellule telle qu'on peut l'afficher et l'exporter : texte borné, nombre, ou vide. */
export function cell(v: unknown): SqlCell {
  if (v === null || v === undefined) return null;
  if (typeof v === "number") return Number.isFinite(v) ? v : String(v);
  if (typeof v === "bigint") return v.toString();
  if (typeof v === "boolean") return v ? "true" : "false";
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.toISOString();
  if (v instanceof Uint8Array) return `<binaire, ${v.byteLength} octets>`;
  const s = typeof v === "string" ? v : JSON.stringify(v);
  return s.length > MAX_CELL_CHARS ? `${s.slice(0, MAX_CELL_CHARS)}…` : s;
}

async function storeTables(read: ReadOnlyQuery, dialect: "postgres" | "sqlite"): Promise<string[]> {
  const { rows } = await read(
    dialect === "sqlite"
      ? `SELECT name FROM sqlite_master WHERE type IN ('table', 'view')`
      : `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'`,
  );
  return rows.map((r) => String(r[0]).toLowerCase());
}

/** Tables (avec leur schéma) et fonctions que lit un plan EXPLAIN (FORMAT JSON, VERBOSE). */
export function planReads(plan: unknown): { relations: Array<{ schema: string | null; name: string }>; functions: string[] } {
  const relations: Array<{ schema: string | null; name: string }> = [];
  const functions: string[] = [];
  const walk = (node: unknown) => {
    // Les fonctions des expressions (Output, Filter, conditions) n'ont pas de nœud à elles : on les lit
    // dans chaque texte du plan. Un nom suivi de « ( » dans une chaîne constante compte aussi : refus prudent.
    if (typeof node === "string") {
      for (const m of node.matchAll(/([A-Za-z_][A-Za-z0-9_$]*)\s*\(/g)) functions.push(m[1]);
      return;
    }
    if (Array.isArray(node)) return node.forEach(walk);
    if (!node || typeof node !== "object") return;
    const o = node as Record<string, unknown>;
    if (typeof o["Relation Name"] === "string") {
      relations.push({ schema: typeof o["Schema"] === "string" ? o["Schema"] : null, name: o["Relation Name"] });
    }
    if (typeof o["Function Name"] === "string") functions.push(o["Function Name"]);
    Object.values(o).forEach(walk);
  };
  walk(typeof plan === "string" ? JSON.parse(plan) : plan);
  return { relations, functions };
}

export function planRefusal(plan: unknown): string | null {
  const { relations, functions } = planReads(plan);
  for (const r of relations) {
    if (r.schema !== "public" || !(r.name in EXPOSED_TABLES)) {
      return `Le plan lit « ${r.schema ? `${r.schema}.` : ""}${r.name} », qui n'est pas une table exposée à la console.`;
    }
  }
  const fn = functions.find((f) => isServerFunction(f.toLowerCase()));
  return fn ? `Le plan appelle « ${fn} », fonction du serveur refusée.` : null;
}

const message = (e: unknown) => {
  const m = e instanceof Error ? e.message : String(e);
  if (/statement timeout|canceling statement/i.test(m)) return `Délai dépassé : ${TIMEOUT_MS / 1000} s au plus par requête.`;
  return m.slice(0, 400);
};

/** Exécute une requête de la console en lecture seule ; ne lève jamais, dit à quelle barrière elle s'arrête. */
export async function runReadOnlySql(input: string): Promise<SqlOutcome> {
  const dialect = dbDriverName() === "sqlite" ? "sqlite" : "postgres";
  const started = Date.now();
  try {
    return await authReadOnly(TIMEOUT_MS, async (read): Promise<SqlOutcome> => {
      const exposed = new Set(Object.keys(EXPOSED_TABLES));
      const hidden = new Set((await storeTables(read, dialect)).filter((t) => !exposed.has(t)));
      const check = checkReadOnlySql(input, hidden);
      if (!check.ok) return { ok: false, stage: "guard", reason: check.reason };

      if (dialect === "postgres") {
        let plan: unknown;
        try {
          plan = (await read(`EXPLAIN (VERBOSE, FORMAT JSON) ${check.sql}`)).rows[0]?.[0];
        } catch (e) {
          return { ok: false, stage: "database", reason: message(e) };
        }
        const refusal = planRefusal(plan);
        if (refusal) return { ok: false, stage: "plan", reason: refusal };
      }

      // Retour à la ligne avant la parenthèse : un commentaire « -- » final ne la mange pas.
      let data: ReadRows;
      try {
        data = await read(`SELECT * FROM (\n${check.sql}\n) AS cortex_q LIMIT ${MAX_ROWS + 1}`);
      } catch (e) {
        return { ok: false, stage: "database", reason: message(e) };
      }
      if (data.columns.length > MAX_COLUMNS) return { ok: false, stage: "limit", reason: `Trop de colonnes (${MAX_COLUMNS} au plus) : choisis-les au lieu de *.` };
      const { rows, truncated } = fitRows(data.rows);
      return { ok: true, result: { columns: data.columns, rows, truncated, ms: Date.now() - started, dialect } };
    });
  } catch (e) {
    return { ok: false, stage: "database", reason: message(e) };
  }
}

/** Trace d'une requête de la console : son texte (borné), son issue, sa durée. */
export async function auditSqlQuery(actorId: string, sql: string, outcome: SqlOutcome): Promise<void> {
  const detail = outcome.ok
    ? { sql: sql.slice(0, 2_000), ok: true, rows: outcome.result.rows.length, truncated: outcome.result.truncated, ms: outcome.result.ms }
    : { sql: sql.slice(0, 2_000), ok: false, stage: outcome.stage, reason: outcome.reason.slice(0, 200) };
  await authTx(async (tx) => {
    await tx.run(
      `INSERT INTO admin_audit (actor_id, action, target_user_id, detail_json, created_at) VALUES (?,?,?,?,?)`,
      actorId, "sql_query", null, JSON.stringify(detail), nowStr(),
    );
  });
}

export type ExposedTable = { name: string; about: string; columns: string[] };

/** Les tables exposées et leurs colonnes, lues dans la base (une table absente n'est pas listée). */
export async function readExposedSchema(): Promise<ExposedTable[]> {
  const dialect = dbDriverName() === "sqlite" ? "sqlite" : "postgres";
  const names = Object.keys(EXPOSED_TABLES);
  const columns = await authReadOnly(TIMEOUT_MS, async (read) => {
    const out = new Map<string, string[]>();
    if (dialect === "sqlite") {
      // Noms tirés d'EXPOSED_TABLES (lettres et soulignés), jamais d'une saisie.
      for (const t of names) {
        const { rows } = await read(`SELECT name FROM pragma_table_info('${t}')`);
        if (rows.length) out.set(t, rows.map((r) => String(r[0])));
      }
    } else {
      const { rows } = await read(
        `SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public' ORDER BY table_name, ordinal_position`,
      );
      for (const [t, c] of rows) {
        const name = String(t);
        if (name in EXPOSED_TABLES) out.set(name, [...(out.get(name) ?? []), String(c)]);
      }
    }
    return out;
  });
  return names.filter((t) => columns.has(t)).map((t) => ({ name: t, about: EXPOSED_TABLES[t], columns: columns.get(t)! }));
}
