/**
 * CONSOLE ADMIN — ce que PostHog sait et que la base ignore : les visiteurs (avant l'inscription)
 * et d'où ils arrivent. Quatre requêtes HogQL par période, gardées 10 minutes (limites de
 * l'API). Les tranches sont celles de la console (heure de Zurich) ; tout le reste (inscriptions,
 * activation, paiements) vient de la base, qui fait foi.
 */
import { cached } from "./cache";
import { bucketIndex, type Bucket, type Period } from "./period";
import { posthogQueryConfig, runHogql, type HogqlResult, type PosthogQueryConfig } from "./posthog-query";

export type PosthogCount = { key: string; n: number };
export type PosthogFacts =
  | { status: "unconfigured"; missing: string[] }
  | { status: "error"; error: string }
  | {
      status: "ok";
      /** Personnes distinctes avec une page vue, par tranche de la période (et de la précédente). */
      visitors: number[];
      prevVisitors: number[];
      /** Personnes distinctes sur toute la période (pas la somme des tranches). */
      visitorsTotal: number;
      referrers: PosthogCount[];
      /** Inscriptions de la période par source d'arrivée de la personne (UTM, sinon domaine référent). */
      signupSources: PosthogCount[];
    };

type Deps = { config: PosthogQueryConfig; run: (query: string) => Promise<HogqlResult> };

const TTL = 10 * 60_000;
const PAGEVIEW = "event = '$pageview'";

const iso = (t: number) => new Date(t).toISOString().slice(0, 19).replace("T", " ");
/** Bornes écrites par la console (instants UTC), jamais une saisie. */
const range = (from: number, to: number) => `timestamp >= toDateTime('${iso(from)}', 'UTC') AND timestamp < toDateTime('${iso(to)}', 'UTC')`;
const BUCKET_SQL: Record<Bucket, string> = {
  hour: "toStartOfHour(timestamp)",
  day: "toStartOfDay(toTimeZone(timestamp, 'Europe/Zurich'))",
  week: "toDateTime(toMonday(toTimeZone(timestamp, 'Europe/Zurich')), 'Europe/Zurich')",
};

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : Number(v) || 0);
const counts = (rows: Array<Record<string, unknown>>): PosthogCount[] => rows.map((r) => ({ key: String(r.src ?? ""), n: num(r.n) })).filter((r) => r.n > 0);

export function readPosthogFacts(period: Period, deps?: Deps): Promise<PosthogFacts> {
  if (deps) return compute(period, deps);
  const config = posthogQueryConfig();
  if (!config.ok) return Promise.resolve({ status: "unconfigured", missing: config.missing });
  return cached(`posthog:${period.key}:${period.compare}:${period.buckets[0]}`, TTL, () => compute(period, { config, run: (q) => runHogql(config, q) }));
}

async function compute(period: Period, { config, run }: Deps): Promise<PosthogFacts> {
  if (!config.ok) return { status: "unconfigured", missing: config.missing };
  const from = period.prevStart ?? period.start;
  const cur = range(period.start, period.end);
  const [series, total, refs, signups] = await Promise.all([
    run(`SELECT toUnixTimestamp(${BUCKET_SQL[period.bucket]}) AS b, count(DISTINCT person_id) AS n FROM events WHERE ${PAGEVIEW} AND ${range(from, period.end)} GROUP BY b ORDER BY b`),
    run(`SELECT count(DISTINCT person_id) AS n FROM events WHERE ${PAGEVIEW} AND ${cur}`),
    run(`SELECT coalesce(nullIf(properties.$referring_domain, ''), '$direct') AS src, count(DISTINCT person_id) AS n FROM events WHERE ${PAGEVIEW} AND ${cur} GROUP BY src ORDER BY n DESC LIMIT 10`),
    run(`SELECT coalesce(nullIf(person.properties.$initial_utm_source, ''), nullIf(person.properties.$initial_referring_domain, ''), '$direct') AS src, count(DISTINCT person_id) AS n FROM events WHERE event = 'signup' AND ${cur} GROUP BY src ORDER BY n DESC LIMIT 10`),
  ]);
  for (const r of [series, total, refs, signups]) if (!r.ok) return { status: "error", error: r.error };
  const rows = (r: HogqlResult) => (r.ok ? r.rows : []);
  const visitors = period.buckets.map(() => 0);
  const prevVisitors = period.prevBuckets.map(() => 0);
  for (const row of rows(series)) {
    const t = num(row.b) * 1000;
    const i = bucketIndex(period.buckets, period.bucket, t);
    if (i >= 0) visitors[i] += num(row.n);
    else if (period.prevBuckets.length) {
      const j = bucketIndex(period.prevBuckets, period.bucket, t);
      if (j >= 0) prevVisitors[j] += num(row.n);
    }
  }
  return { status: "ok", visitors, prevVisitors, visitorsTotal: num(rows(total)[0]?.n), referrers: counts(rows(refs)), signupSources: counts(rows(signups)) };
}
