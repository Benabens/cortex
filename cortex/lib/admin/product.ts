/**
 * CONSOLE ADMIN — produit, depuis la base : ce qui est généré (famille, canal web ou assistant),
 * par combien de comptes, avec quelle réussite et en combien de temps, ce qui échoue et pourquoi,
 * ce que les étudiants signalent. Comptes clients seulement (les personas de test et le
 * propriétaire faussent l'usage).
 *
 * Une génération au sens de isStudyGeneration (metrics) : ni les aides (`aide:*` : indice,
 * correction, entraînement, figure) ni la préparation d'un cours. Les aides n'apparaissent que
 * dans l'adoption, chacune pour elle-même.
 */
import { isStudyGeneration, quantile } from "./metrics";
import { bucketIndex, type Period } from "./period";
import type { FactGeneration } from "./facts";
import type { FactJob } from "./jobs";
import type { FactActivity, FactUser } from "./types";

export const PRODUCT_KINDS = ["exam", "qcm", "exercise", "other"] as const;
export type ProductKind = (typeof PRODUCT_KINDS)[number];
const FAMILY_OF_KIND: Record<string, ProductKind> = { exam: "exam", qcm: "qcm", exercise: "exercise", "lab-exercise": "exercise", lab_exercise: "exercise", series: "exercise" };
export const familyOf = (kind: string): ProductKind => FAMILY_OF_KIND[kind] ?? "other";

/** Signalements : une question de QCM, ou une question écrite (ouverte, ou partie d'une question composée). */
export type ReportGroup = "qcm" | "written" | string;
const REPORT_GROUP: Record<string, ReportGroup> = { qcm: "qcm", open: "written", part: "written" };
/** Familles dont les générations peuvent porter chaque groupe de signalements. */
const REPORT_BASE: Record<string, ProductKind[]> = { qcm: ["qcm"], written: ["exam", "exercise"] };

export type JobStats = { type: string; finished: number; failed: number; successRate: number | null; medianMinutes: number | null; p90Minutes: number | null };
export type FailureCause = { code: string | null; n: number; types: string[]; lastAt: number };
export type ProductReport = {
  /** [famille de PRODUCT_KINDS][tranche] */
  byKind: number[][];
  total: number;
  prevTotal: number | null;
  channel: { web: number[]; mcp: number[]; unknown: number };
  /** Part de l'assistant parmi les générations dont le canal est connu. */
  mcpShare: number | null;
  prevMcpShare: number | null;
  /** Comptes distincts par famille (toujours listées) et par aide vue (`aide:…`) ÷ comptes actifs sur la période. */
  adoption: Array<{ key: ProductKind | `aide:${string}`; users: number; share: number | null }>;
  jobs: JobStats[];
  failures: FailureCause[];
  reports: Array<{ kind: ReportGroup; n: number; per100: number | null }>;
  courses: number;
  prevCourses: number | null;
};

type Input = {
  users: FactUser[];
  generations: FactGeneration[];
  jobs: FactJob[];
  reports: Array<FactActivity & { kind: string }>;
  courses: FactActivity[];
  activity: FactActivity[];
  costs: FactActivity[];
};

export function computeProduct(f: Input, p: Period): ProductReport {
  const clients = new Set(f.users.filter((u) => !u.internal).map((u) => u.id));
  const inside = (t: number, a: number | null, b: number | null) => a !== null && b !== null && t >= a && t <= b;
  const cur = (t: number) => inside(t, p.start, p.end);
  const prev = (t: number) => inside(t, p.prevStart, p.prevEnd);
  const used = f.generations.filter((g) => clients.has(g.userId));
  const gens = used.filter((g) => isStudyGeneration(g.kind));
  const current = gens.filter((g) => cur(g.at));
  const previous = p.prevStart !== null ? gens.filter((g) => prev(g.at)) : null;

  const byKind = PRODUCT_KINDS.map(() => p.buckets.map(() => 0));
  const web = p.buckets.map(() => 0);
  const mcp = p.buckets.map(() => 0);
  let unknown = 0;
  for (const g of current) {
    const i = bucketIndex(p.buckets, p.bucket, g.at);
    if (i < 0) continue;
    byKind[PRODUCT_KINDS.indexOf(familyOf(g.kind))][i]++;
    if (g.via === "web") web[i]++;
    else if (g.via === "mcp") mcp[i]++;
    else unknown++;
  }
  const share = (list: FactGeneration[]) => {
    const known = list.filter((g) => g.via !== null);
    return known.length ? known.filter((g) => g.via === "mcp").length / known.length : null;
  };

  // Une génération laisse déjà sa trace dans activity (facts.ts) : pas besoin de la réinjecter.
  const active = new Set([...f.activity, ...f.costs].filter((a) => clients.has(a.userId) && cur(a.at)).map((a) => a.userId));
  const adopted = (users: Set<string>) => ({ users: users.size, share: active.size ? users.size / active.size : null });
  const assists = used.filter((g) => g.kind.startsWith("aide:") && cur(g.at));
  const adoption: ProductReport["adoption"] = [
    ...PRODUCT_KINDS.map((key) => ({ key, ...adopted(new Set(current.filter((g) => familyOf(g.kind) === key).map((g) => g.userId))) })),
    ...[...new Set(assists.map((g) => g.kind as `aide:${string}`))].sort().map((key) => ({ key, ...adopted(new Set(assists.filter((g) => g.kind === key).map((g) => g.userId))) })),
  ];

  const finished = f.jobs.filter((j) => clients.has(j.owner) && (j.status === "done" || j.status === "error") && cur(j.updated));
  const types = [...new Set(finished.map((j) => j.type))];
  const jobs = types
    .map((type): JobStats => {
      const list = finished.filter((j) => j.type === type);
      const minutes = list.filter((j) => j.status === "done").map((j) => Math.max(0, j.updated - j.created) / 60_000);
      const failed = list.filter((j) => j.status === "error").length;
      return { type, finished: list.length, failed, successRate: list.length ? (list.length - failed) / list.length : null, medianMinutes: quantile(minutes, 0.5), p90Minutes: quantile(minutes, 0.9) };
    })
    .sort((a, b) => b.finished - a.finished || a.type.localeCompare(b.type));

  const causes = new Map<string, FailureCause>();
  for (const j of finished.filter((x) => x.status === "error")) {
    const key = j.code ?? "";
    const c = causes.get(key) ?? { code: j.code, n: 0, types: [], lastAt: 0 };
    c.n++;
    if (!c.types.includes(j.type)) c.types.push(j.type);
    c.lastAt = Math.max(c.lastAt, j.updated);
    causes.set(key, c);
  }
  const failures = [...causes.values()].map((c) => ({ ...c, types: [...c.types].sort() })).sort((a, b) => b.n - a.n || b.lastAt - a.lastAt).slice(0, 10);

  const reported = f.reports.filter((r) => clients.has(r.userId) && cur(r.at)).map((r) => REPORT_GROUP[r.kind] ?? r.kind);
  const reports = [...new Set(reported)]
    .map((kind) => {
      const n = reported.filter((g) => g === kind).length;
      const base = REPORT_BASE[kind];
      const made = base ? current.filter((g) => base.includes(familyOf(g.kind))).length : 0;
      return { kind, n, per100: made ? (n / made) * 100 : null };
    })
    .sort((a, b) => b.n - a.n || a.kind.localeCompare(b.kind));

  const courses = f.courses.filter((c) => clients.has(c.userId));
  return {
    byKind,
    total: current.length,
    prevTotal: previous ? previous.length : null,
    channel: { web, mcp, unknown },
    mcpShare: share(current),
    prevMcpShare: previous ? share(previous) : null,
    adoption,
    jobs,
    failures,
    reports,
    courses: courses.filter((c) => cur(c.at)).length,
    prevCourses: p.prevStart !== null ? courses.filter((c) => prev(c.at)).length : null,
  };
}
