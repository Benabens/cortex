// i18n-allow-file: console interne du seul propriétaire (404 pour tout autre compte), en français
import Link from "next/link";
import { ArrowDownRight, ArrowUpRight } from "lucide-react";
import { ActivityFeed } from "@/components/admin/ActivityFeed";
import { AlertsBanner } from "@/components/admin/AlertsBanner";
import { PeriodBar } from "@/components/admin/PeriodBar";
import { RefreshButton } from "@/components/admin/RefreshButton";
import { SourceTip } from "@/components/admin/SourceTip";
import { Sparkline } from "@/components/admin/charts/Sparkline";
import { TimeChart, type ChartPoint } from "@/components/admin/charts/TimeChart";
import { buildActivity } from "@/lib/admin/activity";
import { DEFAULT_THRESHOLDS, evaluateAlerts } from "@/lib/admin/alerts";
import { computeCockpit, type CockpitMetric } from "@/lib/admin/cockpit";
import { COCKPIT_META, COCKPIT_ORDER, cockpitKeyOf } from "@/lib/admin/cockpit-meta";
import { readAdminFacts } from "@/lib/admin/facts";
import { adminLinks } from "@/lib/admin/links";
import { adminHref, requireAdminPage } from "@/lib/admin/page-gate";
import { bucketEnd, parsePeriod, type Period } from "@/lib/admin/period";
import { bucketLabels, f, formatDelta, formatValue, niceTicks, rangeLabel, type Delta } from "@/lib/admin/present";
import { cn } from "@/lib/ux/cn";

export const dynamic = "force-dynamic";
export const metadata = { title: "Cockpit" };

type Params = Record<string, string | string[] | undefined>;

export default async function CockpitPage({ searchParams }: { searchParams: Promise<Params> }) {
  await requireAdminPage();
  const params = await searchParams;
  const facts = await readAdminFacts();
  const period = parsePeriod(params, facts.now, facts.firstDataAt);
  const { metrics } = computeCockpit(facts, period);
  const selected = cockpitKeyOf(params.m);
  const metric = metrics.find((m) => m.key === selected)!;
  const alerts = evaluateAlerts(facts, DEFAULT_THRESHOLDS);
  const stripeHref = adminLinks().find((l) => l.key === "stripe")!.href;

  return (
    <div className="flex flex-col gap-6">
      <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-ink-1">Cockpit</h1>
          <p className="mt-1 flex items-center gap-2 text-[0.8rem] text-ink-3">
            Calculé à {f.time(facts.generatedAt)} depuis Postgres et Stripe · comptes internes exclus
            <RefreshButton />
          </p>
        </div>
        <PeriodBar path="/admin" params={params} period={period} range={rangeLabel(period, facts.now)} />
      </header>

      <AlertsBanner alerts={alerts} emails={new Map(facts.users.map((u) => [u.id, u.email]))} spend={facts.spend} stripeHref={stripeHref} />

      <KpiStrip metrics={metrics} selected={selected} params={params} />

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_22rem]">
        <MainChart metric={metric} period={period} now={facts.now} />
        {/* Le fil prend la hauteur du graphique (large) ou une hauteur bornée (étroit), et défile dedans. */}
        <aside className="relative max-h-[28rem] overflow-y-auto rounded-md border border-line bg-surface-1 xl:max-h-none xl:overflow-visible">
          <div className="px-5 py-4 xl:absolute xl:inset-0 xl:overflow-y-auto">
            <ActivityFeed initial={buildActivity(facts, { limit: 40 })} generatedAt={facts.generatedAt} />
          </div>
        </aside>
      </div>
    </div>
  );
}

function DeltaBadge({ delta, previous, quiet = false }: { delta: Delta | null; previous: string; quiet?: boolean }) {
  // Rien avant, rien maintenant : pas d'écart à lire.
  if (!delta || quiet) return null;
  const Arrow = delta.tone === "down" ? ArrowDownRight : ArrowUpRight;
  return (
    <span className="inline-flex items-center gap-1.5 text-[0.75rem]">
      <span
        className={cn("inline-flex items-center gap-0.5 font-data font-medium",
          delta.tone === "up" ? "text-emerald-hi" : delta.tone === "down" ? "text-danger-hi" : "text-ink-3")}
        aria-label={delta.aria}
      >
        {(delta.tone === "up" || delta.tone === "down") && <Arrow className="size-3.5" strokeWidth={2.25} aria-hidden="true" />}
        {delta.text}
      </span>
      <span className="text-ink-4">vs <span className="font-data">{previous}</span></span>
    </span>
  );
}

/** Coins arrondis des tuiles au bord du panneau (2 colonnes en mobile, 4 en large) : pas d'overflow caché qui couperait les bulles. */
const CORNERS = [
  "rounded-tl-[11px]",
  "rounded-tr-[11px] lg:rounded-tr-none",
  "",
  "lg:rounded-tr-[11px]",
  "lg:rounded-bl-[11px]",
  "",
  "rounded-bl-[11px] lg:rounded-bl-none",
  "rounded-br-[11px]",
];

function KpiStrip({ metrics, selected, params }: { metrics: CockpitMetric[]; selected: string; params: Params }) {
  return (
    <nav aria-label="Métriques nord" className="grid grid-cols-2 gap-px rounded-md border border-line bg-line lg:grid-cols-4">
      {COCKPIT_ORDER.map((key, i) => {
        const m = metrics.find((x) => x.key === key)!;
        const meta = COCKPIT_META[key];
        const active = key === selected;
        return (
          <div key={key} className={cn("relative flex min-w-0 flex-col gap-1 px-4 pt-3.5 pb-3 transition-colors duration-150", active ? "bg-surface-2" : "bg-surface-1 hover:bg-[color-mix(in_oklch,var(--color-surface-1),var(--color-surface-2)_50%)]", CORNERS[i])}>
            {active && <span aria-hidden="true" className="absolute inset-x-0 top-0 h-0.5 rounded-full bg-accent" />}
            <div className="flex items-center gap-1.5">
              <Link
                href={adminHref("/admin", params, { m: key === "mrr" ? null : key })}
                scroll={false}
                aria-current={active ? "true" : undefined}
                className="text-[0.8rem] text-ink-2 after:absolute after:inset-0 after:content-[''] focus-visible:outline-none focus-visible:after:rounded-[inherit] focus-visible:after:ring-2 focus-visible:after:ring-accent/70 focus-visible:after:ring-inset"
              >
                {meta.label}
              </Link>
              <SourceTip text={meta.source} label={`Source : ${meta.label}`} />
            </div>
            <p className="font-data text-[1.6rem] leading-tight font-semibold tracking-tight text-ink-1">{formatValue(meta.kind, m.value, true)}</p>
            <div className="min-h-4">
              <DeltaBadge delta={formatDelta(meta.kind, m.value, m.previous)} previous={formatValue(meta.kind, m.previous, true)} quiet={!m.value && !m.previous} />
            </div>
            <Sparkline values={m.series} mode={meta.mode} active={active} className="mt-1 h-7 w-full" />
            <p className="truncate text-[0.72rem] text-ink-4">{meta.detail(m)}</p>
          </div>
        );
      })}
    </nav>
  );
}

function MainChart({ metric, period, now }: { metric: CockpitMetric; period: Period; now: number }) {
  const meta = COCKPIT_META[metric.key];
  const compare = metric.previous !== null && metric.prevSeries.length > 0;
  const points: ChartPoint[] = period.buckets.map((t, i) => {
    const v = metric.series[i] ?? null;
    const p = compare ? metric.prevSeries[i] ?? null : null;
    // Fenêtre élargie : chaque point se compare à N jours plus tôt, pas à la période précédente.
    const prevAt = metric.prevOffsetDays ? t - metric.prevOffsetDays * 86_400_000 : period.prevBuckets[i];
    return {
      ...(({ short, full }) => ({ short, full }))(bucketLabels(t, period.bucket)),
      v,
      vText: formatValue(meta.kind, v),
      p,
      pText: compare ? formatValue(meta.kind, p) : null,
      pFull: compare && prevAt !== undefined ? bucketLabels(prevAt, period.bucket).full : null,
    };
  });
  const values = [...points.map((x) => x.v), ...points.map((x) => x.p)].filter((v): v is number => v !== null);
  const ticks = niceTicks(meta.kind === "rate" ? [...values, 1] : values).map((v) => ({ v, text: formatValue(meta.kind, v, true) }));
  const last = period.buckets.at(-1);
  const delta = formatDelta(meta.kind, metric.value, metric.previous);
  return (
    <section aria-labelledby="courbe" className="min-w-0 rounded-md border border-line bg-surface-1 px-5 pt-4 pb-4">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 id="courbe" className="text-[0.9rem] font-semibold text-ink-1">
          {meta.label}
          <span className="ml-2 font-data font-normal text-ink-2">{formatValue(meta.kind, metric.value)}</span>
        </h2>
        <DeltaBadge delta={delta} previous={formatValue(meta.kind, metric.previous)} quiet={!metric.value && !metric.previous} />
      </div>
      {metric.rollingDays && (
        <p className="-mt-2 mb-3 text-[0.75rem] text-ink-3">
          Chaque point : {meta.kind === "rate" ? "le taux" : "les comptes"} sur les {metric.rollingDays} jours qui précèdent
          {metric.prevOffsetDays ? `, comparé à ${metric.prevOffsetDays} jours plus tôt` : ""}.
        </p>
      )}
      <TimeChart
        title={`${meta.label}, ${period.bucket === "hour" ? "par heure" : period.bucket === "week" ? "par semaine" : "par jour"}`}
        mode={meta.mode}
        points={points}
        ticks={ticks}
        compare={compare}
        partialLast={last !== undefined && bucketEnd(last, period.bucket) > now}
        seriesLabel="Période"
        prevLabel={metric.prevOffsetDays ? `${metric.prevOffsetDays} jours plus tôt` : "Période précédente"}
      />
    </section>
  );
}
