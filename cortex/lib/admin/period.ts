/**
 * CONSOLE ADMIN — la période affichée et sa comparaison, lues dans l'URL (`?p=7d&cmp=none`) pour
 * qu'une vue se partage telle quelle. Pur : aucune lecture de base.
 *
 * Les jours et les semaines sont ceux de Zurich (heure de l'app, cf. lib/i18n/format) : « aujourd'hui »
 * commence à minuit chez Ben, et le jour du changement d'heure dure 23 ou 25 heures. La période en
 * cours finit maintenant ; la précédente commence le même nombre de tranches plus tôt et couvre la
 * même durée écoulée : un mardi soir se compare au mardi soir d'avant, pas à une semaine entière.
 */

export type PeriodKey = "24h" | "7d" | "30d" | "90d" | "all";
export type Bucket = "hour" | "day" | "week";

export type Period = {
  key: PeriodKey;
  bucket: Bucket;
  /** Début de chaque tranche (ms), du plus ancien au plus récent ; la dernière contient `end`. */
  buckets: number[];
  start: number;
  end: number;
  compare: boolean;
  /** Tranches de la période précédente (même nombre), vide sans comparaison. */
  prevBuckets: number[];
  prevStart: number | null;
  prevEnd: number | null;
};

export const PERIOD_KEYS: readonly PeriodKey[] = ["24h", "7d", "30d", "90d", "all"];
export const DEFAULT_PERIOD: PeriodKey = "30d";
/** Libellé complet de chaque période (lecteurs d'écran, palette ⌘K). */
export const PERIOD_FULL: Record<PeriodKey, string> = { "24h": "dernières 24 heures", "7d": "7 derniers jours", "30d": "30 derniers jours", "90d": "90 derniers jours", all: "depuis le début" };
const DAYS: Record<Exclude<PeriodKey, "24h" | "all">, number> = { "7d": 7, "30d": 30, "90d": 90 };
const HOUR = 3_600_000;
const TZ = "Europe/Zurich";

type Params = Record<string, string | string[] | undefined>;
/** Première valeur d'un paramètre d'URL (Next le donne en tableau s'il est répété). */
export const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export function periodKeyOf(v: string | string[] | undefined): PeriodKey {
  const k = first(v);
  return (PERIOD_KEYS as readonly string[]).includes(k ?? "") ? (k as PeriodKey) : DEFAULT_PERIOD;
}

/**
 * @param firstDataAt plus ancienne donnée connue (ms), pour « tout » ; sans donnée, « tout » montre
 *   les 30 derniers jours plutôt qu'un axe d'un seul point.
 */
export function parsePeriod(params: Params, now: number, firstDataAt: number | null = null): Period {
  const key = periodKeyOf(params.p);
  const compare = key !== "all" && first(params.cmp) !== "none";
  let bucket: Bucket;
  let buckets: number[];
  if (key === "24h") {
    bucket = "hour";
    const top = Math.floor(now / HOUR) * HOUR; // les fuseaux de Zurich sont à l'heure pleine
    buckets = Array.from({ length: 24 }, (_, i) => top - (23 - i) * HOUR);
  } else if (key === "all") {
    const from = firstDataAt !== null && firstDataAt < now ? firstDataAt : null;
    const days = from === null ? 30 : Math.round((zurichDay(now) - zurichDay(from)) / (24 * HOUR)) + 1;
    bucket = days > 120 ? "week" : "day";
    const startAt = from === null ? addDays(zurichDay(now), -29) : bucket === "week" ? zurichWeek(from) : zurichDay(from);
    buckets = [];
    for (let t = startAt; t <= now; t = bucket === "week" ? addDays(t, 7) : addDays(t, 1)) buckets.push(t);
  } else {
    bucket = "day";
    const today = zurichDay(now);
    const n = DAYS[key];
    buckets = Array.from({ length: n }, (_, i) => addDays(today, i - (n - 1)));
  }
  const start = buckets[0];
  if (!compare) return { key, bucket, buckets, start, end: now, compare, prevBuckets: [], prevStart: null, prevEnd: null };
  const n = buckets.length;
  const prevBuckets = bucket === "hour" ? buckets.map((t) => t - n * HOUR) : buckets.map((t) => addDays(t, -n));
  const prevStart = prevBuckets[0];
  return { key, bucket, buckets, start, end: now, compare, prevBuckets, prevStart, prevEnd: prevStart + (now - start) };
}

/** Index de la tranche qui contient `t`, ou -1 hors des tranches (avant la première, après la fin de la dernière). */
export function bucketIndex(buckets: number[], bucket: Bucket, t: number): number {
  if (!buckets.length || t < buckets[0]) return -1;
  // Recherche dichotomique : la dernière tranche dont le début est ≤ t.
  let lo = 0;
  let hi = buckets.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (buckets[mid] <= t) lo = mid;
    else hi = mid - 1;
  }
  return t < bucketEnd(buckets[lo], bucket) ? lo : -1;
}

/** Fin (exclue) de la tranche qui commence à `t`. */
export function bucketEnd(t: number, bucket: Bucket): number {
  return bucket === "hour" ? t + HOUR : addDays(t, bucket === "week" ? 7 : 1);
}

// ── heure de Zurich ────────────────────────────────────────────────────────────────

const parts = new Intl.DateTimeFormat("en-GB", {
  timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
});

/** Décalage de Zurich sur UTC à l'instant `t` (ms) : +1 h l'hiver, +2 h l'été. */
function offset(t: number): number {
  const p = Object.fromEntries(parts.formatToParts(new Date(t)).map((x) => [x.type, x.value]));
  const asUtc = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute), Number(p.second));
  return asUtc - Math.floor(t / 1000) * 1000;
}

/** Instant UTC de minuit, à Zurich, du jour (année, mois 0-11, jour) — le décalage relu après coup règle le changement d'heure. */
function zurichMidnight(y: number, m: number, d: number): number {
  const guess = Date.UTC(y, m, d);
  const t = guess - offset(guess);
  return guess - offset(t);
}

function ymd(t: number): [number, number, number] {
  const p = Object.fromEntries(parts.formatToParts(new Date(t)).map((x) => [x.type, x.value]));
  return [Number(p.year), Number(p.month) - 1, Number(p.day)];
}

/** Minuit (Zurich) du jour qui contient `t`. */
export function zurichDay(t: number): number {
  const [y, m, d] = ymd(t);
  return zurichMidnight(y, m, d);
}

/** Lundi 00:00 (Zurich) de la semaine qui contient `t`. */
export function zurichWeek(t: number): number {
  const [y, m, d] = ymd(t);
  const weekday = (new Date(Date.UTC(y, m, d)).getUTCDay() + 6) % 7; // lundi = 0
  return zurichMidnight(y, m, d - weekday);
}

/** Minuit (Zurich) `n` jours de calendrier après le minuit `t` (un jour vaut 23, 24 ou 25 h). */
export function addDays(t: number, n: number): number {
  const [y, m, d] = ymd(t + 12 * HOUR); // midi : jamais à cheval sur un changement de date
  return zurichMidnight(y, m, d + n);
}

/** Le 1er du mois (Zurich, minuit) qui contient `t`, décalé de `n` mois. */
export function zurichMonth(t: number, n = 0): number {
  const [y, m] = ymd(t);
  return zurichMidnight(y, m + n, 1);
}
