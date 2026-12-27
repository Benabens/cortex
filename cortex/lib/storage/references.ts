import { authPgReadOnly } from "@/db/driver-postgres-auth";
import { userSlug } from "@/db/context";
import { dbDriverName } from "@/db/q";

/**
 * FICHIERS DE COURS QUE LA BASE CITE — pour le rapport d'avant retrait du volume (lib/storage/retrait).
 * Lu en une transaction Postgres READ ONLY, sans passer par le contexte de cours (qui rattrape le schéma
 * à l'ouverture) : rien n'est écrit. Les chemins sont relatifs au dossier de données, comme les clés du seau.
 */
export type References = {
  /** Chemin relatif → tables qui le citent. */
  cited: Map<string, Set<string>>;
  /** Dossiers des cours présents en base. `readable` : son schéma existe et a été lu. */
  folders: { rel: string; role: "refs" | "uploads" | "exams" | "content"; readable: boolean; examIds: Set<string>; targets: string }[];
  /** Retirés du serveur exprès : l'original est resté sur l'ordinateur (registre `local_originals`). */
  removed: Set<string>;
};

type Course = { id: string; owner: string; paths: { refs: string; exams: string; uploads: string } | null };

const IDENT = /^[a-zA-Z0-9_]+$/;
/** Colonnes qui portent un chemin de fichier : chemin du cours (`refs/x`, `lectures/x`), ou nom dans un dossier. */
const COLUMNS: { table: string; column: string; folder?: "uploads" | "exams" }[] = [
  { table: "sources", column: "path" },
  { table: "exam_refs", column: "path" },
  { table: "push_files", column: "path" },
  { table: "exam_labels", column: "path" },
  { table: "weaknesses", column: "screenshot_path", folder: "uploads" },
  { table: "exams", column: "html_path", folder: "exams" },
  { table: "cheat_sheets", column: "file", folder: "exams" },
];

const clean = (rel: string) => rel.replace(/^\.?\/+/, "").replace(/\/+$/, "");

/** Chemins d'un rapport d'ingestion, lus ou non. */
function reportPaths(json: string): string[] {
  try {
    const files = (JSON.parse(json) as { files?: { path?: unknown }[] } | null)?.files;
    return Array.isArray(files) ? files.flatMap((f) => (typeof f?.path === "string" ? [f.path] : [])) : [];
  } catch { return []; }
}

/** null : pas de Postgres (dev), la base n'est pas consultée. */
export async function readReferences(): Promise<References | null> {
  if (dbDriverName() !== "postgres") return null;
  return authPgReadOnly(60_000, async (read) => {
    const out: References = { cited: new Map(), folders: [], removed: new Set() };
    const cite = (rel: string, table: string) => out.cited.set(rel, (out.cited.get(rel) ?? new Set()).add(table));
    const text = (v: unknown) => (v == null ? "" : String(v));

    const courses = new Map<string, Course>();
    for (const r of (await read(`SELECT id, owner_user_id, refs_rel, exams_rel, uploads_rel FROM public.courses`)).rows) {
      const [id, owner, refs, exams, uploads] = r.map(text);
      courses.set(id, { id, owner, paths: refs ? { refs: clean(refs), exams: clean(exams), uploads: clean(uploads) } : null });
    }
    const tenants = (await read(`SELECT user_id, course, schema_name FROM public.tenants`)).rows.map((r) => r.map(text));
    const columns = new Set((await read(`SELECT table_schema, table_name, column_name FROM information_schema.columns WHERE table_schema <> 'information_schema'`)).rows
      .map((r) => r.map(text).join(".")));

    const seen = new Set<string>();
    for (const [user, courseId, schema] of tenants) {
      const c = courses.get(courseId);
      if (!c || (!c.paths && c.owner !== user)) continue; // cours supprimé : ses fichiers ne sont plus cités
      seen.add(courseId);
      // Mêmes dossiers que lib/courses coursePaths, en Postgres (multi-utilisateur).
      const mine = `u/${userSlug(user)}`;
      const base = `${mine}/${c.id}`;
      const dir = c.paths
        ? { refs: c.paths.refs, exams: `${mine}/${c.paths.exams}`, uploads: `${mine}/${c.paths.uploads}`, content: null }
        : { refs: `${base}/refs`, exams: `${base}/exams`, uploads: `${base}/uploads`, content: `${base}/content` };
      const place = (coursePath: string): string | null => {
        const p = clean(coursePath);
        if (p.startsWith("refs/")) return `${dir.refs}/${p.slice(5)}`;
        if (p.startsWith("uploads/")) return `${dir.uploads}/${p.slice(8)}`;
        return dir.content && p ? `${dir.content}/${p}` : null;
      };
      const readable = IDENT.test(schema) && columns.has(`${schema}.sources.path`);
      const examIds = new Set<string>();
      let targets = "";
      if (readable) {
        // Ce que l'app liste sans l'avoir indexé : fichiers illisibles ou sans texte du rapport
        // d'ingestion (lib/ingest-report), et ceux que nomme la commande d'un job.
        if (columns.has(`${schema}.jobs.report_json`)) {
          for (const [json] of (await read(`SELECT report_json FROM "${schema}"."jobs" WHERE report_json IS NOT NULL`)).rows) {
            for (const p of reportPaths(text(json))) {
              const rel = place(p);
              if (rel) cite(rel, "jobs (rapport d'ingestion)");
            }
          }
        }
        if (columns.has(`${schema}.jobs.target`)) {
          targets = (await read(`SELECT DISTINCT target FROM "${schema}"."jobs" WHERE target IS NOT NULL`)).rows.map(([t]) => text(t)).join("\n");
        }
        for (const { table, column, folder } of COLUMNS) {
          if (!columns.has(`${schema}.${table}.${column}`)) continue;
          for (const [v] of (await read(`SELECT DISTINCT ${column} FROM "${schema}"."${table}" WHERE ${column} IS NOT NULL`)).rows) {
            const rel = folder ? `${dir[folder]}/${text(v).split("/").pop()}` : place(text(v));
            if (rel) cite(rel, table);
          }
        }
        if (columns.has(`${schema}.exams.id`)) {
          for (const [id] of (await read(`SELECT id FROM "${schema}"."exams"`)).rows) examIds.add(text(id));
        }
        // Resté sur l'ordinateur (`local`) : l'index le cite, mais son retrait du serveur est noté.
        if (columns.has(`${schema}.local_originals.state`)) {
          for (const [p] of (await read(`SELECT path FROM "${schema}"."local_originals" WHERE state = 'local'`)).rows) {
            const rel = place(text(p));
            if (rel) out.removed.add(rel);
          }
        }
      }
      for (const role of ["refs", "uploads", "exams", "content"] as const) {
        const rel = dir[role];
        if (rel) out.folders.push({ rel, role, readable, examIds, targets });
      }
    }
    // Cours en base sans schéma : on ne sait pas ce qu'il cite.
    for (const c of courses.values()) {
      if (seen.has(c.id) || c.paths) continue;
      for (const role of ["refs", "uploads", "exams", "content"] as const) {
        out.folders.push({ rel: `u/${userSlug(c.owner)}/${c.id}/${role}`, role, readable: false, examIds: new Set(), targets: "" });
      }
    }
    return out;
  });
}

export type Verdict = { state: "cited" | "dropped" | "unknown"; why: string };

/**
 * Ce que la base dit d'un fichier de cours absent du seau : `cited` (une ligne en dépend), `dropped` (la base
 * prouve qu'il a été retiré) ou `unknown`. Ne pas être cité ne prouve rien : un scan sans texte, un envoi
 * pas encore lu, un cours absent parce que c'est la mauvaise base. `unknown` bloque le retrait, un humain tranche.
 */
export function verdictOf(rel: string, refs: References | null): Verdict {
  if (!refs) return { state: "unknown", why: "base non consultée" };
  if (refs.removed.has(rel)) return { state: "dropped", why: "retiré du serveur, l'original est resté sur l'ordinateur" };
  const by = refs.cited.get(rel);
  if (by) return { state: "cited", why: `cité par ${[...by].join(", ")}` };
  const folders = refs.folders.filter((x) => rel.startsWith(`${x.rel}/`));
  if (!folders.length) return { state: "unknown", why: "aucun cours en base pour ce dossier" };
  const name = rel.split("/").pop()!;
  if (folders.some((x) => x.targets.includes(name))) return { state: "cited", why: "nommé par la commande d'un job (jobs.target)" };
  if (folders.some((x) => !x.readable)) return { state: "unknown", why: "base du cours illisible" };
  const id = folders[0].role === "exams" ? /^exam-(\d+)[.-]/.exec(name)?.[1] : undefined;
  if (id) {
    if (folders.some((x) => x.examIds.has(id))) return { state: "cited", why: `examen ${id} en base` };
    // Les numéros se suivent : un plus grand existe, celui-ci a donc existé puis été supprimé.
    if (folders.every((x) => [...x.examIds].some((n) => Number(n) > Number(id)))) return { state: "dropped", why: `examen ${id} supprimé` };
  }
  return { state: "unknown", why: "aucune ligne ne le cite, aucune ne dit qu'il a été supprimé" };
}
