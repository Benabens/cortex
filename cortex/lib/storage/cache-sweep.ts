import { log } from "@/lib/metrics";
import { storage } from "@/lib/storage";
import type { EvictReport } from "@/lib/storage/cache-evict";
import { S3Store } from "@/lib/storage/s3";
import { volumeSpace } from "@/lib/storage-quota";

/**
 * Passage régulier de l'éviction (lib/storage/cache-evict) : sous STORAGE_CACHE_MIN_FREE_PERCENT %
 * de volume libre (défaut 30, au-dessus de l'alerte à 20 % et du refus des envois à 10 %), les
 * copies les plus anciennes partent jusqu'à 10 points de plus. Au-dessus du seuil : une mesure du
 * disque, rien d'autre. Sans stockage objet, le disque est le seul exemplaire : jamais d'éviction.
 */

const TICK_MS = 15 * 60_000;
/** Arrêté par un job : nouvel essai vite, sinon une période chargée ne libérerait jamais rien. */
const BUSY_RETRY_MS = 60_000;
const MARGIN_PERCENT = 10;

/** Seuil de déclenchement en % ; null = éviction coupée (0). Valeur illisible : le défaut. */
export function cacheMinFreePercent(env: Partial<NodeJS.ProcessEnv> = process.env): number | null {
  const raw = env.STORAGE_CACHE_MIN_FREE_PERCENT?.trim();
  const n = raw ? Number(raw) : 30;
  if (n === 0) return null;
  return Number.isFinite(n) && n > 0 && n <= 90 ? n : 30;
}

/** Un passage ; null quand il n'y a rien à faire. */
export async function sweepLocalCopies(): Promise<EvictReport | null> {
  const percent = cacheMinFreePercent();
  const store = storage();
  if (percent === null || !(store instanceof S3Store)) return null;
  const disk = volumeSpace();
  if (!disk || disk.free / disk.total >= percent / 100) return null;
  const r = await store.evictLocalCopies(Math.ceil(((percent + MARGIN_PERCENT) / 100) * disk.total - disk.free));
  log("info", "storage.cache_evicted", { ...r, freeBytes: disk.free, totalBytes: disk.total });
  return r;
}

let running = false;
async function tick(): Promise<void> {
  if (running) return;
  running = true;
  try {
    if ((await sweepLocalCopies())?.busy) setTimeout(() => void tick(), BUSY_RETRY_MS).unref?.();
  } catch (e) {
    log("error", "storage.cache_evict_failed", { message: e instanceof Error ? e.message.slice(0, 200) : String(e) });
  } finally { running = false; }
}

/** Démarre le passage régulier (une minuterie par process) ; null sans stockage objet. */
export function startCacheSweep(): NodeJS.Timeout | null {
  const g = globalThis as { __cortexCacheTimer?: NodeJS.Timeout };
  if (g.__cortexCacheTimer) clearInterval(g.__cortexCacheTimer);
  if (cacheMinFreePercent() === null || storage().kind !== "s3") return null;
  g.__cortexCacheTimer = setInterval(() => void tick(), TICK_MS);
  g.__cortexCacheTimer.unref?.();
  return g.__cortexCacheTimer;
}
