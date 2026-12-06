// i18n-allow-file: console interne du seul propriétaire (404 pour tout autre compte), en français
/**
 * CONSOLE ADMIN — lectures de la page santé : latences du modèle (llm_usage), état de
 * l'infrastructure (mêmes fonctions que /api/health et le bilan d'exploitation), processus servi,
 * et les problèmes Sentry quand un jeton de lecture est posé. Chaque lecture échoue seule : une
 * panne de l'une n'arrête pas la page, elle est dite à sa place.
 */
import { authAll, authGet } from "@/db/auth-store";
import { dbDriverName } from "@/db/q";
import { BACKUP_FRESH_MAX_MS, lastBackupResult } from "@/lib/backup-schedule";
import { log } from "@/lib/metrics";
import { cached } from "./cache";
import type { InfraSnapshot, LlmCall } from "./health";
import { adminLinks } from "./links";
import type { Period } from "./period";
import { readSentryIssues, sentryConfig, type SentryRead } from "./sentry";
import { parseStamp } from "./snapshot";

/** Appels lus au plus par période : au-delà, la page dit que la lecture est tronquée aux plus récents. */
export const LATENCY_READ_LIMIT = 50_000;

export type LatencyRead = { ok: true; calls: LlmCall[]; truncated: boolean } | { ok: false };

/** Format de llm_usage.created_at (nowStr) : comparer en texte à un ISO « …T… » perdrait le jour du début. */
const stamp = (ms: number) => new Date(ms).toISOString().slice(0, 19).replace("T", " ");

export function readLlmLatencies(p: Period): Promise<LatencyRead> {
  // Seule une lecture réussie reste en cache (60 s) : une panne lève et sera réessayée.
  const read = async (): Promise<LatencyRead> => {
    const rows = await authAll<{ call_site: string | null; latency_ms: number | string; created_at: string }>(
      `SELECT call_site, latency_ms, created_at FROM llm_usage WHERE created_at >= ? AND latency_ms IS NOT NULL ORDER BY created_at DESC LIMIT ${LATENCY_READ_LIMIT}`,
      stamp(p.start),
    );
    const calls: LlmCall[] = [];
    for (const r of rows) {
      const at = parseStamp(r.created_at);
      const ms = Number(r.latency_ms);
      if (at !== null && Number.isFinite(ms) && ms >= 0) calls.push({ site: r.call_site || null, ms, at });
    }
    return { ok: true, calls, truncated: rows.length >= LATENCY_READ_LIMIT };
  };
  return cached(`latency:${p.key}:${p.buckets[0]}`, 60_000, read).catch((e: unknown): LatencyRead => {
    log("warn", "admin.read_failed", { source: "latences du modèle", message: e instanceof Error ? e.message.slice(0, 160) : String(e) });
    return { ok: false };
  });
}

export async function readInfra(): Promise<InfraSnapshot> {
  const driver = dbDriverName();
  const dbOk = await authGet(`SELECT 1 AS ok`).then(() => true, () => false);
  const { databaseMb } = await import("@/lib/ops-digest");
  const { readAlertSettings } = await import("./alert-store");
  const { storageMinFreeRatio, volumeSpace } = await import("@/lib/storage-quota");
  const [{ llmAvailable }, { sandboxAvailable }, { pythonWasmAvailable }, { texAvailable }] = await Promise.all([
    import("@/lib/llm"),
    import("@/lib/sandbox-exec"),
    import("@/lib/pyodide-sandbox"),
    import("@/lib/exam-latex"),
  ]);
  const mb = dbOk ? await databaseMb() : null;
  const backup = dbOk ? await lastBackupResult().catch(() => null) : null;
  const backupAt = backup?.at ? Date.parse(backup.at) : NaN;
  const t = (await readAlertSettings()).thresholds;
  return {
    db: { ok: dbOk, driver, mb, limitMb: t.dbLimitMb, ratio: t.dbRatio },
    volume: volumeSpace(),
    minFreeRatio: storageMinFreeRatio(),
    backup: Number.isFinite(backupAt) ? { day: backup?.day ?? null, ageMs: Math.max(0, Date.now() - backupAt), maxMs: BACKUP_FRESH_MAX_MS } : null,
    llm: llmAvailable(),
    sandbox: sandboxAvailable(),
    pythonWasm: pythonWasmAvailable(),
    latex: texAvailable(),
  };
}

export type ProcessInfo = {
  commit: string | null;
  /** « propriétaire/dépôt » GitHub du commit servi, posé par Railway. */
  repo: string | null;
  environment: string | null;
  startedAt: number;
  rssMb: number;
  heapMb: number;
  node: string;
  railwayUrl: string;
  sentryUrl: string;
};

export async function readProcess(now = Date.now()): Promise<ProcessInfo> {
  const { railwayEnvironmentName } = await import("@/lib/railway-env");
  const mem = process.memoryUsage();
  const owner = process.env.RAILWAY_GIT_REPO_OWNER?.trim();
  const name = process.env.RAILWAY_GIT_REPO_NAME?.trim();
  // Mêmes liens que le cockpit : OPS_RAILWAY_URL / OPS_SENTRY_URL, sinon le service Railway ou Sentry.
  const links = adminLinks();
  const href = (key: "railway" | "sentry") => links.find((l) => l.key === key)!.href;
  return {
    commit: process.env.RAILWAY_GIT_COMMIT_SHA || null,
    repo: owner && name && /^[\w.-]+$/.test(owner) && /^[\w.-]+$/.test(name) ? `${owner}/${name}` : null,
    environment: railwayEnvironmentName() || null,
    startedAt: now - process.uptime() * 1000,
    rssMb: mem.rss / 1048576,
    heapMb: mem.heapUsed / 1048576,
    node: process.version,
    railwayUrl: href("railway"),
    sentryUrl: href("sentry"),
  };
}

export type SentryFacts =
  | { status: "unconfigured"; missing: string[] }
  | { status: "error"; error: string }
  | ({ status: "read" } & Extract<SentryRead, { ok: true }>);

class SentryDown extends Error {}

export function readSentryFacts(): Promise<SentryFacts> {
  const cfg = sentryConfig();
  if (!cfg.ok) return Promise.resolve({ status: "unconfigured", missing: cfg.missing });
  // Comme PostHog : seule une lecture réussie reste en cache (5 min), une panne est réessayée.
  const read = async () => {
    const r = await readSentryIssues(cfg);
    if (!r.ok) throw new SentryDown(r.error);
    return r;
  };
  return cached("sentry:issues", 5 * 60_000, read).then(
    (r): SentryFacts => ({ status: "read", ...r }),
    (e: unknown): SentryFacts => ({ status: "error", error: e instanceof SentryDown ? e.message : "Sentry injoignable" }),
  );
}

