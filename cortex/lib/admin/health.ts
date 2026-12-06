// i18n-allow-file: console interne du seul propriétaire (404 pour tout autre compte), en français
/**
 * CONSOLE ADMIN — santé technique, pure : ce qui tourne (file, en cours, bloqués), ce qui échoue,
 * combien de temps prennent les jobs et les appels au modèle, et l'état de chaque composant de
 * l'infrastructure. Tous les comptes (une panne touche tout le monde, propriétaire compris).
 *
 * Mêmes définitions que les alertes : un job est bloqué quand il travaille sans signe de vie
 * depuis le seuil (le worker bat toutes les 30 s) ; le taux d'échec porte sur les générations
 * terminées des dernières 24 h. Un job ne garde pas son heure de départ : sa durée va de sa
 * création à sa fin, attente dans la file comprise.
 */
import type { FactJob } from "./jobs";
import { GENERATION_JOBS, quantile } from "./metrics";
import { bucketIndex, type Period } from "./period";
import { f } from "./present";

const WORKING = new Set(["running", "verifying", "compiling"]);
const TERMINAL = new Set(["done", "error"]);
const MIN = 60_000;
const DAY = 86_400_000;

export type TypeHealth = {
  type: string;
  queued: number;
  running: number;
  stuck: number;
  /** Terminés (réussis ou en échec) dans la période. */
  finished: number;
  failed: number;
  p50Minutes: number | null;
  p90Minutes: number | null;
};
export type HealthReport = {
  queued: number;
  oldestQueuedMinutes: number | null;
  running: number;
  /** Jobs sans signe de vie depuis le seuil, le plus ancien d'abord. */
  stuck: Array<{ type: string; minutes: number }>;
  fail24h: { failed: number; finished: number; rate: number | null };
  /** Par tranche de la période, selon l'heure de fin. */
  outcomes: { done: number[]; failed: number[] };
  types: TypeHealth[];
};

export function computeHealth(facts: { jobs: FactJob[] }, p: Period, now: number, t: { stuckMinutes: number }): HealthReport {
  const queued = facts.jobs.filter((j) => j.status === "queued");
  const working = facts.jobs.filter((j) => WORKING.has(j.status));
  // Sans horodatage lisible (alive = 0), pas de verdict : même règle que l'alerte du cockpit.
  const isStuck = (j: FactJob) => WORKING.has(j.status) && j.alive > 0 && now - j.alive > t.stuckMinutes * MIN;
  const stuck = working.filter(isStuck).map((j) => ({ type: j.type, minutes: Math.round((now - j.alive) / MIN) })).sort((a, b) => b.minutes - a.minutes);

  const recent = facts.jobs.filter((j) => GENERATION_JOBS.has(j.type) && TERMINAL.has(j.status) && j.updated >= now - DAY);
  const failed24 = recent.filter((j) => j.status === "error").length;

  const finished = facts.jobs.filter((j) => TERMINAL.has(j.status) && j.updated >= p.start && j.updated <= p.end);
  const done = p.buckets.map(() => 0);
  const failed = p.buckets.map(() => 0);
  for (const j of finished) {
    const i = bucketIndex(p.buckets, p.bucket, j.updated);
    if (i >= 0) (j.status === "done" ? done : failed)[i]++;
  }

  const typeNames = [...new Set([...queued, ...working, ...finished].map((j) => j.type))];
  const types = typeNames
    .map((type): TypeHealth => {
      const ended = finished.filter((j) => j.type === type);
      const minutes = ended.filter((j) => j.status === "done").map((j) => Math.max(0, j.updated - j.created) / MIN);
      return {
        type,
        queued: queued.filter((j) => j.type === type).length,
        running: working.filter((j) => j.type === type).length,
        stuck: working.filter((j) => j.type === type && isStuck(j)).length,
        finished: ended.length,
        failed: ended.filter((j) => j.status === "error").length,
        p50Minutes: quantile(minutes, 0.5),
        p90Minutes: quantile(minutes, 0.9),
      };
    })
    .sort((a, b) => b.finished + b.queued + b.running - (a.finished + a.queued + a.running) || a.type.localeCompare(b.type));

  return {
    queued: queued.length,
    oldestQueuedMinutes: queued.length ? Math.round((now - Math.min(...queued.map((j) => j.created))) / MIN) : null,
    running: working.length,
    stuck,
    fail24h: { failed: failed24, finished: recent.length, rate: recent.length ? failed24 / recent.length : null },
    outcomes: { done, failed },
    types,
  };
}

// ── latence du modèle ────────────────────────────────────────────────────────────────────

export type LlmCall = { site: string | null; ms: number; at: number };
export type SiteLatency = { site: string | null; calls: number; p50: number | null; p95: number | null; max: number };
export type LatencyReport = { calls: number; p50: number | null; p95: number | null; bySite: SiteLatency[]; p95Series: Array<number | null> };

export function latencyStats(calls: LlmCall[], p: Period): LatencyReport {
  const inside = calls.filter((c) => c.at >= p.start && c.at <= p.end);
  const bySiteMap = new Map<string | null, number[]>();
  const perBucket = p.buckets.map((): number[] => []);
  for (const c of inside) {
    bySiteMap.set(c.site, [...(bySiteMap.get(c.site) ?? []), c.ms]);
    const i = bucketIndex(p.buckets, p.bucket, c.at);
    if (i >= 0) perBucket[i].push(c.ms);
  }
  const bySite = [...bySiteMap]
    .map(([site, ms]) => ({ site, calls: ms.length, p50: quantile(ms, 0.5), p95: quantile(ms, 0.95), max: Math.max(...ms) }))
    .sort((a, b) => b.calls - a.calls || (a.site === null ? 1 : b.site === null ? -1 : a.site.localeCompare(b.site)));
  const all = inside.map((c) => c.ms);
  return { calls: inside.length, p50: quantile(all, 0.5), p95: quantile(all, 0.95), bySite, p95Series: perBucket.map((ms) => quantile(ms, 0.95)) };
}

// ── infrastructure ───────────────────────────────────────────────────────────────────────

export type Level = "ok" | "warning" | "critical" | "unknown";
export type InfraSnapshot = {
  db: { ok: boolean; driver: string; mb: number | null; limitMb: number; ratio: number };
  volume: { free: number; total: number } | null;
  /** Marge d'espace libre exigée d'un envoi (fraction). */
  minFreeRatio: number;
  backup: { day: string | null; ageMs: number; maxMs: number } | null;
  llm: boolean;
  sandbox: boolean;
  pythonWasm: boolean;
  latex: boolean;
};
export type InfraCheck = { key: "db" | "volume" | "backup" | "llm" | "sandbox" | "latex"; label: string; level: Level; value: string; detail: string };

const pct = (x: number) => `${f.number(x * 100, x < 0.1 ? 1 : 0)} %`;

export function infraChecks(s: InfraSnapshot): InfraCheck[] {
  const db: InfraCheck = !s.db.ok
    ? { key: "db", label: "Base", level: "critical", value: "injoignable", detail: s.db.driver }
    : s.db.mb === null
      ? { key: "db", label: "Base", level: "ok", value: "répond", detail: `${s.db.driver === "postgres" ? "Postgres" : "SQLite"}, taille non mesurée` }
      : {
          key: "db",
          label: "Base",
          level: s.db.limitMb > 0 && s.db.mb > s.db.limitMb ? "critical" : s.db.limitMb > 0 && s.db.mb > s.db.ratio * s.db.limitMb ? "warning" : "ok",
          value: `${f.number(s.db.mb, 0)} Mo`,
          detail: s.db.limitMb > 0 ? `${pct(s.db.mb / s.db.limitMb)} de ${f.number(s.db.limitMb, 0)} Mo` : "sans limite déclarée",
        };
  const free = s.volume ? s.volume.free / s.volume.total : null;
  const volume: InfraCheck = free === null
    ? { key: "volume", label: "Volume", level: "unknown", value: "non mesuré", detail: "pas de volume monté (local)" }
    : { key: "volume", label: "Volume", level: free < s.minFreeRatio ? "critical" : free < 2 * s.minFreeRatio ? "warning" : "ok", value: `${pct(free)} libres`, detail: `envois refusés sous ${pct(s.minFreeRatio)}` };
  const hours = (ms: number) => `${f.number(ms / 3_600_000, ms < 10 * 3_600_000 ? 1 : 0)} h`;
  const backup: InfraCheck = !s.backup
    ? { key: "backup", label: "Sauvegarde", level: "unknown", value: "aucune prouvée", detail: "jamais enregistrée" }
    : {
        key: "backup",
        label: "Sauvegarde",
        level: s.backup.ageMs > 2 * s.backup.maxMs ? "critical" : s.backup.ageMs > s.backup.maxMs ? "warning" : "ok",
        value: `il y a ${hours(s.backup.ageMs)}`,
        detail: `${s.backup.day ? `jour ${s.backup.day}, ` : ""}fraîche sous ${hours(s.backup.maxMs)}`,
      };
  return [
    db,
    volume,
    backup,
    { key: "llm", label: "Modèle", level: s.llm ? "ok" : "critical", value: s.llm ? "disponible" : "indisponible", detail: s.llm ? "fournisseur configuré" : "aucun fournisseur configuré" },
    {
      key: "sandbox",
      label: "Exécution",
      level: s.sandbox || s.pythonWasm ? "ok" : "warning",
      value: s.sandbox ? "isolée" : s.pythonWasm ? "Python WASM" : "coupée",
      detail: s.sandbox ? "isolation par le noyau" : s.pythonWasm ? "Python seul, sans C ni figures" : "verdict « non applicable »",
    },
    { key: "latex", label: "LaTeX", level: s.latex ? "ok" : "critical", value: s.latex ? "disponible" : "absent", detail: "compilation des PDF" },
  ];
}
