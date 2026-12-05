import { authAll } from "@/db/auth-store";
import { runWithCourse } from "@/db/client";
import { runWithUser } from "@/db/context";
import { dbDriverName, q } from "@/db/q";
import { ensureCoursesLoaded, listCourses } from "@/lib/courses";
import { JOB_TYPES } from "@/lib/jobs";
import { log } from "@/lib/metrics";
import { errorCode, shortfallCause } from "@/lib/ops-digest";
import { parseStamp } from "./snapshot";

/**
 * CONSOLE ADMIN — tous les jobs de tous les tenants, en lecture seule. Postgres : un schéma par
 * (compte, cours), nommé par public.tenants. Le bilan d'exploitation (lib/ops-digest readJobs) fait
 * une requête par tenant ; ici, les tenants sont lus par paquets d'un seul UNION ALL (une requête
 * pour 50 tenants), et seul un paquet qui échoue (schéma sans table jobs, ou pas encore rouvert
 * depuis l'ajout d'une colonne) est relu tenant par tenant, puis avec les seules colonnes de base.
 * SQLite (développement) : une base par cours.
 *
 * Exception à l'invariant 4 (search_path), comme le bilan et l'export de compte : lecture d'un schéma
 * nommé par public.tenants et filtré par /^[a-z0-9_]+$/, sans passer par le store (qui amorcerait
 * le tenant, donc écrirait).
 */

export type FactJob = {
  owner: string;
  type: string;
  status: string;
  created: number;
  updated: number;
  /** Dernier signe de vie : battement du worker (30 s), sinon dernière étape. */
  alive: number;
  code: string | null;
  shortfall: string | null;
  ref: string | null;
  via: "web" | "mcp" | null;
};

export type JobsRead = { jobs: FactJob[]; tenants: number; skipped: number; degraded: number };

type Raw = {
  owner?: string; type: string; status: string; created_at: string; updated_at: string;
  heartbeat_at?: string | null; error_json?: string | null; step_json?: string | null; credit_ref?: string | null; via?: string | null;
};

const FULL = `type, status, created_at, updated_at, heartbeat_at, error_json, step_json, credit_ref, via`;
const BASE = `type, status, created_at, updated_at`;
const CHUNK = 50;

function toFact(owner: string, r: Raw): FactJob {
  const updated = parseStamp(r.updated_at) ?? 0;
  const beat = parseStamp(r.heartbeat_at ?? null) ?? 0;
  return {
    owner,
    // Un type hors de la liste ne s'affiche pas tel quel : la colonne est du texte.
    type: (JOB_TYPES as readonly string[]).includes(r.type) ? r.type : "autre",
    status: r.status,
    created: parseStamp(r.created_at) ?? 0,
    updated,
    alive: Math.max(updated, beat),
    code: errorCode(r.error_json ?? null),
    shortfall: shortfallCause(r.step_json ?? null),
    ref: r.credit_ref ?? null,
    via: r.via === "mcp" || r.via === "web" ? r.via : null,
  };
}

export async function readAllJobs(): Promise<JobsRead> {
  if (dbDriverName() !== "postgres") return readSqliteJobs();
  const all = await authAll<{ user_id: string; schema_name: string }>(`SELECT user_id, schema_name FROM public.tenants`);
  const tenants = all.filter((t) => /^[a-z0-9_]+$/.test(t.schema_name));
  const jobs: FactJob[] = [];
  let skipped = 0;
  let degraded = 0;
  const one = async (t: { user_id: string; schema_name: string }) => {
    try {
      for (const r of await authAll<Raw>(`SELECT ${FULL} FROM "${t.schema_name}".jobs`)) jobs.push(toFact(t.user_id, r));
    } catch {
      try {
        for (const r of await authAll<Raw>(`SELECT ${BASE} FROM "${t.schema_name}".jobs`)) jobs.push(toFact(t.user_id, r));
        degraded++;
      } catch {
        skipped++;
      }
    }
  };
  for (let i = 0; i < tenants.length; i += CHUNK) {
    const chunk = tenants.slice(i, i + CHUNK);
    const sql = chunk.map((t) => `SELECT ?::text AS owner, ${FULL} FROM "${t.schema_name}".jobs`).join(" UNION ALL ");
    try {
      for (const r of await authAll<Raw>(sql, ...chunk.map((t) => t.user_id))) jobs.push(toFact(r.owner ?? "", r));
    } catch {
      for (const t of chunk) await one(t);
    }
  }
  if (skipped || degraded) log("warn", "admin.jobs_partial", { skipped, degraded, total: tenants.length });
  return { jobs, tenants: tenants.length, skipped, degraded };
}

async function readSqliteJobs(): Promise<JobsRead> {
  await ensureCoursesLoaded();
  const jobs: FactJob[] = [];
  let skipped = 0;
  const courses = listCourses();
  for (const c of courses) {
    const read = (cols: string) => runWithUser(c.ownerUserId, () => runWithCourse(c.id, () => q.all<Raw>(`SELECT ${cols} FROM jobs`)));
    try {
      for (const r of await read(FULL).catch(() => read(BASE))) jobs.push(toFact(c.ownerUserId, r));
    } catch {
      skipped++; // cours sans base ou sans table jobs
    }
  }
  return { jobs, tenants: courses.length, skipped, degraded: 0 };
}
