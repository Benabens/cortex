/**
 * CONSOLE ADMIN — ce que PostHog sait et que la base ignore : les visites de la landing (avant
 * l'inscription) et d'où elles arrivent. Trois requêtes HogQL par période, gardées 10 minutes
 * (limites de l'API). Les tranches sont celles de la console (heure de Zurich) ; tout le reste
 * (inscriptions, activation, paiements) vient de la base, qui fait foi.
 *
 * Ce que la landing envoie (landing/work/posthog.py) : un seul événement « landing_viewed » par
 * page vue, sans cookie ni profil de personne (identifiant tiré au hasard à chaque page), avec les
 * UTM et le domaine référent. On compte donc des VISITES (pages vues), jamais des visiteurs
 * uniques : la landing ne permet pas de reconnaître quelqu'un qui revient, c'est voulu.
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
      /** Pages vues de la landing, par tranche de la période (et de la précédente). */
      visits: number[];
      prevVisits: number[];
      visitsTotal: number;
      /** Visites de la période par source : utm_source, sinon domaine référent, sinon « $direct ». */
      sources: PosthogCount[];
    };

type Deps = { config: PosthogQueryConfig; run: (query: string) => Promise<HogqlResult> };

const TTL = 10 * 60_000;
const LANDING = "event = 'landing_viewed'";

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
  // Seule une lecture réussie reste en cache : levée en erreur, une panne est oubliée par cached()
  // et la page suivante réessaie, au lieu d'afficher la panne pendant 10 minutes.
  const read = async () => {
    const r = await compute(period, { config, run: (q) => runHogql(config, q) });
    if (r.status === "error") throw new PosthogDown(r.error);
    return r;
  };
  return cached(`posthog:${period.key}:${period.compare}:${period.buckets[0]}`, TTL, read).catch(
    (e: unknown): PosthogFacts => ({ status: "error", error: e instanceof PosthogDown ? e.message : "PostHog injoignable" }),
  );
}

class PosthogDown extends Error {}

async function compute(period: Period, { config, run }: Deps): Promise<PosthogFacts> {
  if (!config.ok) return { status: "unconfigured", missing: config.missing };
  const from = period.prevStart ?? period.start;
  const cur = range(period.start, period.end);
  const [series, total, srcs] = await Promise.all([
    run(`SELECT toUnixTimestamp(${BUCKET_SQL[period.bucket]}) AS b, count() AS n FROM events WHERE ${LANDING} AND ${range(from, period.end)} GROUP BY b ORDER BY b`),
    run(`SELECT count() AS n FROM events WHERE ${LANDING} AND ${cur}`),
    run(`SELECT coalesce(nullIf(properties.utm_source, ''), nullIf(properties.$referring_domain, ''), '$direct') AS src, count() AS n FROM events WHERE ${LANDING} AND ${cur} GROUP BY src ORDER BY n DESC LIMIT 10`),
  ]);
  for (const r of [series, total, srcs]) if (!r.ok) return { status: "error", error: r.error };
  const rows = (r: HogqlResult) => (r.ok ? r.rows : []);
  const visits = period.buckets.map(() => 0);
  const prevVisits = period.prevBuckets.map(() => 0);
  for (const row of rows(series)) {
    const t = num(row.b) * 1000;
    const i = bucketIndex(period.buckets, period.bucket, t);
    if (i >= 0) visits[i] += num(row.n);
    else if (period.prevBuckets.length) {
      const j = bucketIndex(period.prevBuckets, period.bucket, t);
      if (j >= 0) prevVisits[j] += num(row.n);
    }
  }
  return { status: "ok", visits, prevVisits, visitsTotal: num(rows(total)[0]?.n), sources: counts(rows(srcs)) };
}
