// i18n-allow-file: console interne du seul propriétaire (404 pour tout autre compte), en français
import { CohortHeatmap, type HeatRow } from "@/components/admin/CohortHeatmap";
import { FigureStrip, Panel } from "@/components/admin/Panel";
import { PeriodBar } from "@/components/admin/PeriodBar";
import { RefreshButton } from "@/components/admin/RefreshButton";
import { TimeChart, type ChartPoint } from "@/components/admin/charts/TimeChart";
import { cohortHref } from "@/lib/admin/accounts";
import { readAdminFacts } from "@/lib/admin/facts";
import { adminTitle } from "@/lib/admin/nav";
import { requireAdminPage } from "@/lib/admin/page-gate";
import { parsePeriod } from "@/lib/admin/period";
import { bucketLabels, f, formatValue, lastBucketPartial, niceTicks, perBucket, rangeLabel } from "@/lib/admin/present";
import { computeRetention, MONTHLY_COHORTS, WEEKLY_COHORTS, type CohortRow } from "@/lib/admin/retention";
import { Unreadable } from "../revenus/sections";

export const dynamic = "force-dynamic";
export const metadata = { title: adminTitle("/admin/retention") };

type Params = Record<string, string | string[] | undefined>;

const ACTIVE_SRC = "Postgres : traces datées des comptes clients (générations et aides gen_events, appels au modèle llm_usage, cours créés, jobs lancés, assistant connecté oauth_grants). Se connecter pour relire sans rien lancer ne laisse pas de trace datée : un tel compte n'est pas compté actif";
/** Lectures dont dépendent les traces d'activité (lib/admin/facts : trace()). */
const ACTIVITY_SOURCES = ["comptes", "générations", "coûts du modèle", "cours créés", "jobs", "assistants connectés"];

/** Moyenne pondérée de la case k sur les cohortes où elle est close (null si aucune). */
function pooled(rows: CohortRow[], k: number): { rate: number; base: number } | null {
  let active = 0;
  let base = 0;
  for (const r of rows) {
    const c = r.cells[k];
    if (c) {
      active += c.active;
      base += r.size;
    }
  }
  return base ? { rate: active / base, base } : null;
}

export default async function RetentionPage({ searchParams }: { searchParams: Promise<Params> }) {
  await requireAdminPage();
  const params = await searchParams;
  const facts = await readAdminFacts();
  const period = parsePeriod(params, facts.now, facts.firstDataAt);
  const r = computeRetention(facts, period, facts.now);
  const gaps = [...ACTIVITY_SOURCES.filter((s) => facts.unreadable.includes(s)), ...(facts.jobsRead.skipped ? [`jobs de ${facts.jobsRead.skipped} cours`] : [])];
  const usersDown = facts.unreadable.includes("comptes");
  const per = perBucket(period.bucket);
  const s1 = pooled(r.weekly, 1);
  const s4 = pooled(r.weekly, 4);
  const m1 = pooled(r.monthly, 1);

  const points: ChartPoint[] = period.buckets.map((t, i) => {
    const p = period.compare ? r.prevSeries[i] ?? null : null;
    return { ...bucketLabels(t, period.bucket), v: r.series[i], vText: f.number(r.series[i], 0), p, pText: p === null ? null : f.number(p, 0), pFull: period.compare ? bucketLabels(period.prevBuckets[i], period.bucket).full : null };
  });
  const ticks = niceTicks([0, ...r.series, ...r.prevSeries]).map((v) => ({ v, text: f.number(v, 0) }));

  const heat = (rows: CohortRow[], label: (row: CohortRow) => string): HeatRow[] =>
    [...rows].reverse().map((row) => ({ key: String(row.start), label: label(row), href: cohortHref(row.start, row.end), size: row.size, cells: row.cells }));
  const weekly = heat(r.weekly, (row) => `sem. du ${f.date(row.start, "short")}`);
  const monthly = heat(r.monthly, (row) => f.date(row.start + 12 * 3_600_000, "month"));
  const rateText = (x: { rate: number } | null) => (x ? formatValue("rate", x.rate) : "—");

  return (
    <div className="flex flex-col gap-6">
      <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-ink-1">Rétention</h1>
          <p className="mt-1 flex items-center gap-2 text-[0.8rem] text-ink-3">
            Calculé à {f.time(facts.generatedAt)} depuis Postgres · comptes internes exclus
            <RefreshButton />
          </p>
        </div>
        <PeriodBar path="/admin/retention" params={params} period={period} range={rangeLabel(period, facts.now)} />
      </header>

      {gaps.length > 0 && !usersDown && (
        <p className="text-[0.78rem] text-warning">Lecture impossible : {gaps.join(", ")}. Les comptes actifs sont sous-estimés.</p>
      )}

      <FigureStrip
        label="Comptes actifs et rétention, à l'instant"
        figures={[
          { key: "dau", label: "Actifs 24 h", value: usersDown ? "—" : f.number(r.dau, 0), muted: usersDown, detail: "DAU", source: `${ACTIVE_SRC}. Comptes avec au moins une trace dans les 24 dernières heures.` },
          { key: "wau", label: "Actifs 7 jours", value: usersDown ? "—" : f.number(r.wau, 0), muted: usersDown, detail: "WAU", source: `${ACTIVE_SRC}. Comptes avec au moins une trace dans les 7 derniers jours.` },
          { key: "mau", label: "Actifs 30 jours", value: usersDown ? "—" : f.number(r.mau, 0), muted: usersDown, detail: "MAU", source: `${ACTIVE_SRC}. Comptes avec au moins une trace dans les 30 derniers jours.` },
          { key: "stick", label: "Fidélité", value: r.stickiness === null || usersDown ? "—" : formatValue("rate", r.stickiness), muted: r.stickiness === null || usersDown, detail: "DAU moyen ÷ MAU", source: `${ACTIVE_SRC}. Moyenne des comptes actifs par jour sur les 30 derniers jours de Zurich, divisée par les actifs sur 30 jours : 100 % = chacun revient tous les jours ; un outil de révision vit plutôt par pics avant les examens.` },
          { key: "s1", label: "Rétention S+1", value: rateText(s1), muted: !s1, detail: s1 ? `sur ${s1.base} inscrits` : "aucune cohorte close", source: `${ACTIVE_SRC}. Part des inscrits actifs entre 7 et 14 jours après leur inscription, sur les cohortes hebdomadaires des ${WEEKLY_COHORTS} dernières semaines où cette fenêtre est close (moyenne pondérée par la taille).` },
          { key: "s4", label: "Rétention S+4", value: rateText(s4), muted: !s4, detail: s4 ? `sur ${s4.base} inscrits` : "aucune cohorte close", source: `${ACTIVE_SRC}. Part des inscrits actifs entre 28 et 35 jours après leur inscription, mêmes cohortes. Le cockpit montre la même mesure sur les comptes dont la S+4 s'est close dans la période.` },
        ]}
      />

      <Panel id="actifs" title="Comptes actifs" source={`${ACTIVE_SRC}. Comptes distincts avec une trace ${per} (heure de Zurich) ; en pointillé, la période précédente.`}>
        {usersDown ? <Unreadable source="comptes" /> : (
          <TimeChart title={`Comptes actifs ${per}`} points={points} ticks={ticks} mode="bar" compare={period.compare} partialLast={lastBucketPartial(period, facts.now)} seriesLabel="Actifs" prevLabel="Période précédente" height={240} />
        )}
      </Panel>

      <Panel
        id="cohortes"
        title="Cohortes hebdomadaires"
        source={`${ACTIVE_SRC}. Une ligne par semaine d'inscription (lundi, heure de Zurich), la plus récente en haut. S+k = part de la cohorte active entre 7k et 7k+7 jours après sa propre inscription. Case vide (·) = fenêtre pas encore close pour le dernier inscrit de la cohorte. Toujours les ${WEEKLY_COHORTS} dernières semaines, quelle que soit la période. Le nom d'une cohorte ouvre ses comptes.`}
      >
        {usersDown ? <Unreadable source="comptes" /> : <CohortHeatmap rows={weekly} prefix="S" unit="semaine" caption="Rétention par semaine d'inscription, en pourcentage de la cohorte" />}
      </Panel>

      <Panel
        id="cohortes-mois"
        title="Cohortes mensuelles"
        source={`${ACTIVE_SRC}. Une ligne par mois d'inscription, M+k = part active entre 30k et 30k+30 jours après l'inscription. Les ${MONTHLY_COHORTS} derniers mois.`}
        aside={m1 ? <span className="text-[0.75rem] text-ink-3">M+1 moyen : <span className="font-data text-ink-1">{rateText(m1)}</span></span> : undefined}
      >
        {usersDown ? <Unreadable source="comptes" /> : <CohortHeatmap rows={monthly} prefix="M" unit="mois" caption="Rétention par mois d'inscription, en pourcentage de la cohorte" />}
      </Panel>
    </div>
  );
}
