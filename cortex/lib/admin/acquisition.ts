/**
 * CONSOLE ADMIN — acquisition, depuis la base : inscriptions (par tranche, méthode, pays) et
 * entonnoir d'activation de la cohorte de la période. Mêmes définitions que le cockpit : comptes
 * clients (internes exclus), dates d'inscription réelles (pas les dates estimées des anciens
 * comptes). Les visiteurs et les sources d'arrivée viennent de PostHog (posthog-facts).
 */
import { isStudyGeneration, quantile, type SignupMethod } from "./metrics";
import { bucketIndex, type Period } from "./period";
import type { FactGeneration } from "./facts";
import type { FactActivity, FactPayment, FactUser } from "./types";

export type FunnelStepKey = "signup" | "course" | "generation" | "second";
export type FunnelStep = { key: FunnelStepKey; n: number; medianHours: number | null };
export type Funnel = { steps: FunnelStep[]; paid: number };
export type Acquisition = {
  signups: number[];
  prevSignups: number[];
  total: number;
  prevTotal: number | null;
  methods: Array<{ key: SignupMethod; n: number }>;
  /** Pays (code ISO), « » = inconnu, toujours en dernier. */
  countries: Array<{ key: string; n: number }>;
  funnel: Funnel;
  prevFunnel: Funnel | null;
};

type Input = {
  users: FactUser[];
  courses: FactActivity[];
  generations: FactGeneration[];
  payments: FactPayment[];
};

const H = 3600_000;

function tally<K extends string>(keys: K[]): Array<{ key: K; n: number }> {
  const m = new Map<K, number>();
  for (const k of keys) m.set(k, (m.get(k) ?? 0) + 1);
  return [...m].map(([key, n]) => ({ key, n })).sort((a, b) => b.n - a.n || a.key.localeCompare(b.key));
}

export function computeAcquisition(f: Input, p: Period): Acquisition {
  const dated = f.users.filter((u) => !u.internal && u.createdAt !== null && !u.createdEstimated);
  const inWindow = (a: number, b: number) => dated.filter((u) => u.createdAt! >= a && u.createdAt! < b);
  const cohort = inWindow(p.start, p.end + 1);
  const prevCohort = p.prevStart !== null && p.prevEnd !== null ? inWindow(p.prevStart, p.prevEnd + 1) : null;

  const series = (buckets: number[]) => {
    const out = buckets.map(() => 0);
    for (const u of dated) {
      const i = bucketIndex(buckets, p.bucket, u.createdAt!);
      if (i >= 0) out[i]++;
    }
    return out;
  };

  const firstCourse = new Map<string, number>();
  for (const c of f.courses) firstCourse.set(c.userId, Math.min(firstCourse.get(c.userId) ?? Infinity, c.at));
  // Générations au sens du cockpit (isStudyGeneration) : préparer un cours ou demander un indice
  // n'est ni une première ni une deuxième génération.
  const gens = new Map<string, number[]>();
  for (const g of f.generations) {
    if (!isStudyGeneration(g.kind)) continue;
    const list = gens.get(g.userId) ?? [];
    list.push(g.at);
    gens.set(g.userId, list);
  }
  for (const list of gens.values()) list.sort((a, b) => a - b);
  const paid = new Set(f.payments.filter((x) => x.netUsd > 0).map((x) => x.userId));

  const funnel = (users: FactUser[]): Funnel => {
    // Moment où chaque compte atteint l'étape ; une étape atteinte implique les précédentes
    // (générer sur un cours partagé vaut « a un cours »), donc l'entonnoir ne remonte jamais.
    const reached = (u: FactUser): Record<FunnelStepKey, number | null> => {
      const g = gens.get(u.id) ?? [];
      const gen1 = u.firstGenerationAt ?? g[0] ?? null;
      const course = Math.min(firstCourse.get(u.id) ?? Infinity, gen1 ?? Infinity);
      return { signup: u.createdAt, course: Number.isFinite(course) ? course : null, generation: gen1, second: g.length >= 2 ? g[1] : null };
    };
    const rows = users.map((u) => ({ u, at: reached(u) }));
    const steps = (["signup", "course", "generation", "second"] as const).map((key): FunnelStep => {
      const hit = rows.filter((r) => r.at[key] !== null);
      return { key, n: hit.length, medianHours: key === "signup" ? null : quantile(hit.map((r) => Math.max(0, r.at[key]! - r.u.createdAt!) / H), 0.5) };
    });
    return { steps, paid: users.filter((u) => paid.has(u.id)).length };
  };

  return {
    signups: series(p.buckets),
    prevSignups: p.prevBuckets.length ? series(p.prevBuckets) : [],
    total: cohort.length,
    prevTotal: prevCohort ? prevCohort.length : null,
    methods: tally(cohort.map((u) => u.method)),
    countries: [...tally(cohort.filter((u) => u.country).map((u) => u.country!)), ...(cohort.some((u) => !u.country) ? [{ key: "", n: cohort.filter((u) => !u.country).length }] : [])],
    funnel: funnel(cohort),
    prevFunnel: prevCohort ? funnel(prevCohort) : null,
  };
}
