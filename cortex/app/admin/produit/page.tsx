// i18n-allow-file: console interne du seul propriétaire (404 pour tout autre compte), en français
import { BarList } from "@/components/admin/BarList";
import { FigureStrip, Panel } from "@/components/admin/Panel";
import { PeriodBar } from "@/components/admin/PeriodBar";
import { RefreshButton } from "@/components/admin/RefreshButton";
import { StackedBars, type StackBucket, type StackSeries } from "@/components/admin/charts/StackedBars";
import { readAdminFacts } from "@/lib/admin/facts";
import { kindLabel } from "@/lib/admin/labels";
import { adminTitle } from "@/lib/admin/nav";
import { requireAdminPage } from "@/lib/admin/page-gate";
import { parsePeriod } from "@/lib/admin/period";
import { bucketLabels, f, formatValue, lastBucketPartial, niceTicks, perBucket, rangeLabel } from "@/lib/admin/present";
import { computeProduct, PRODUCT_KINDS, type ProductKind, type ReportGroup } from "@/lib/admin/product";
import { cn } from "@/lib/ux/cn";
import { Unreadable } from "../revenus/sections";

export const dynamic = "force-dynamic";
export const metadata = { title: adminTitle("/admin/produit") };

type Params = Record<string, string | string[] | undefined>;

const GEN_SRC = "Postgres : gen_events (une ligne par génération lancée, avec son canal web ou assistant ; ni les aides, c'est-à-dire indice, correction, entraînement et figure, ni la préparation d'un cours), comptes clients";
const JOB_SRC = "Postgres : table jobs de chaque cours (tous les tenants), jobs terminés dans la période, comptes clients";
const FAMILY_STYLE: Record<ProductKind, { label: string; color: string }> = {
  exam: { label: "Examens écrits", color: "var(--color-fam-exam)" },
  qcm: { label: "QCM", color: "var(--color-fam-qcm)" },
  exercise: { label: "Exercices et séries", color: "var(--color-fam-exercise)" },
  other: { label: "Autres", color: "var(--color-ink-4)" },
};
const REPORT_LABEL: Record<string, string> = { qcm: "Questions de QCM", written: "Questions écrites" };
const reportLabel = (k: ReportGroup) => REPORT_LABEL[k] ?? kindLabel(k);
const adoptionLabel = (k: ProductKind | `aide:${string}`) => (k.startsWith("aide:") ? kindLabel(k) : FAMILY_STYLE[k as ProductKind].label);
const minutes = (m: number | null) => (m === null ? "—" : m < 1 ? `${f.number(m * 60, 0)} s` : m < 90 ? `${f.number(m, m < 10 ? 1 : 0)} min` : `${f.number(m / 60, 1)} h`);
const previously = (prev: number | null) => (prev === null ? undefined : `${f.number(prev, 0)} la période précédente`);

export default async function ProduitPage({ searchParams }: { searchParams: Promise<Params> }) {
  await requireAdminPage();
  const params = await searchParams;
  const facts = await readAdminFacts();
  const period = parsePeriod(params, facts.now, facts.firstDataAt);
  const r = computeProduct(facts, period);
  const gensDown = facts.unreadable.includes("générations");
  const jobsDown = facts.unreadable.includes("jobs");
  const reportsDown = facts.unreadable.includes("signalements");
  const coursesDown = facts.unreadable.includes("cours créés");
  const jobsPartial = facts.jobsRead.skipped > 0 || facts.jobsRead.degraded > 0;
  const partialLast = lastBucketPartial(period, facts.now);
  const per = perBucket(period.bucket);

  // Familles présentes seulement : une légende de cases vides n'apprend rien.
  const kinds = PRODUCT_KINDS.filter((_, k) => r.byKind[k].some((v) => v > 0));
  const series: StackSeries[] = kinds.map((k) => ({ key: k, label: FAMILY_STYLE[k].label, color: FAMILY_STYLE[k].color }));
  const buckets: StackBucket[] = period.buckets.map((t, i) => {
    const values = kinds.map((k) => r.byKind[PRODUCT_KINDS.indexOf(k)][i]);
    const total = values.reduce((a, b) => a + b, 0);
    return { ...bucketLabels(t, period.bucket), values, texts: values.map((v) => f.number(v, 0)), net: total, netText: f.number(total, 0) };
  });
  const ticks = niceTicks([0, ...buckets.map((b) => b.net)], { integer: true }).map((v) => ({ v, text: f.number(v, 0) }));
  const channelBuckets: StackBucket[] = period.buckets.map((t, i) => {
    const values = [r.channel.web[i], r.channel.mcp[i]];
    return { ...bucketLabels(t, period.bucket), values, texts: values.map((v) => f.number(v, 0)), net: values[0] + values[1], netText: f.number(values[0] + values[1], 0) };
  });
  const channelTicks = niceTicks([0, ...channelBuckets.map((b) => b.net)], { integer: true }).map((v) => ({ v, text: f.number(v, 0) }));

  const finished = r.jobs.reduce((s, j) => s + j.finished, 0);
  const failed = r.jobs.reduce((s, j) => s + j.failed, 0);
  const exam = r.jobs.find((j) => j.type === "exam");
  const reported = r.reports.reduce((s, x) => s + x.n, 0);

  return (
    <div className="flex flex-col gap-6">
      <header className="flex flex-col gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-ink-1">Produit</h1>
          <p className="mt-1 flex items-center gap-2 text-[0.8rem] text-ink-3">
            Calculé à {f.time(facts.generatedAt)} depuis Postgres · comptes internes exclus
            <RefreshButton />
          </p>
        </div>
        <PeriodBar path="/admin/produit" params={params} period={period} range={rangeLabel(period, facts.now)} />
      </header>

      <FigureStrip
        label="Usage sur la période"
        figures={[
          { key: "gens", label: "Générations", value: gensDown ? "—" : f.number(r.total, 0), muted: gensDown, detail: previously(r.prevTotal), source: `${GEN_SRC}. Générations lancées dans la période.` },
          { key: "mcp", label: "Via un assistant", value: gensDown || r.mcpShare === null ? "—" : formatValue("rate", r.mcpShare), muted: gensDown || r.mcpShare === null, detail: r.prevMcpShare === null ? "part des générations" : `${formatValue("rate", r.prevMcpShare)} avant`, source: `${GEN_SRC}. Part des générations lancées depuis Claude, ChatGPT ou un autre assistant (connecteur MCP), parmi celles dont le canal est connu${r.channel.unknown ? ` (${r.channel.unknown} sans canal, d'avant l'enregistrement du canal)` : ""}.` },
          { key: "success", label: "Réussite des jobs", value: jobsDown || !finished ? "—" : formatValue("rate", (finished - failed) / finished), muted: jobsDown || !finished, detail: finished ? `${failed} échec${failed > 1 ? "s" : ""} sur ${finished}` : "aucun job terminé", source: `${JOB_SRC}. Jobs arrivés au bout (terminés ou en échec) ; les annulés et ceux en cours n'y entrent pas.` },
          { key: "exam", label: "Durée d'un examen", value: minutes(exam?.medianMinutes ?? null), muted: !exam?.medianMinutes, detail: exam?.p90Minutes ? `9 sur 10 sous ${minutes(exam.p90Minutes)}` : "médiane des réussis", source: `${JOB_SRC}. De la création du job à sa dernière mise à jour, pour les examens écrits réussis : médiane, et 90e centile (9 sur 10 en dessous).` },
          { key: "reports", label: "Signalements", value: reportsDown ? "—" : f.number(reported, 0), muted: reportsDown, detail: r.total && !gensDown ? `${f.number((reported / r.total) * 100, 1)} pour 100 générations` : undefined, source: `Postgres : question_reports, signalements de questions par les étudiants dans la période, comptes clients ; rapportés aux générations de la période (${GEN_SRC}).` },
          { key: "courses", label: "Cours créés", value: coursesDown ? "—" : f.number(r.courses, 0), muted: coursesDown, detail: previously(r.prevCourses), source: "Postgres : courses, cours créés dans la période par des comptes clients." },
        ]}
      />

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <Panel id="familles" title="Générations par famille" source={`${GEN_SRC}, ${per}, heure de Zurich. Séries et exercices de TP sont rangés avec les exercices ; « Autres » regroupe le reste (figures…).`}>
          {gensDown ? <Unreadable source="générations" /> : r.total === 0 ? <p className="py-6 text-center text-[0.85rem] text-ink-3">Aucune génération sur la période.</p> : (
            <StackedBars title={`Générations ${per}, par famille`} series={series} buckets={buckets} ticks={ticks} partialLast={partialLast} netLabel="Total" netMarker={false} emptyText="aucune génération" height={240} />
          )}
        </Panel>
        <Panel id="canal" title="Web ou assistant" source={`${GEN_SRC}, ${per}. « Assistant » = lancé depuis un connecteur MCP (Claude, ChatGPT…).`}>
          {gensDown ? <Unreadable source="générations" /> : r.total === 0 ? <p className="py-6 text-center text-[0.85rem] text-ink-3">Aucune génération sur la période.</p> : (
            <StackedBars
              title={`Générations ${per}, par canal`}
              // Pas les teintes des familles (graphique voisin) : gris pour le web, accent pour l'assistant suivi.
              series={[{ key: "web", label: "Web", color: "var(--color-ink-4)" }, { key: "mcp", label: "Assistant", color: "var(--color-accent)" }]}
              buckets={channelBuckets}
              ticks={channelTicks}
              partialLast={partialLast}
              netLabel="Total"
              netMarker={false}
              emptyText="aucune génération"
              height={240}
            />
          )}
        </Panel>
      </div>

      <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_24rem]">
        <Panel id="jobs" title="Jobs par type" source={`${JOB_SRC}. Durées des jobs réussis seulement (création → dernière mise à jour).${jobsPartial ? ` ${facts.jobsRead.skipped + facts.jobsRead.degraded} cours n'ont pas pu être lus : chiffres partiels.` : ""}`}>
          {jobsDown ? <Unreadable source="jobs" /> : r.jobs.length === 0 ? <p className="py-6 text-center text-[0.85rem] text-ink-3">Aucun job terminé sur la période.</p> : (
            <div className="-mx-1 overflow-x-auto px-1">
              <table className="w-full min-w-[34rem] text-[0.8rem]">
                <caption className="sr-only">Jobs terminés par type : nombre, échecs, réussite, durées</caption>
                <thead className="text-[0.72rem] text-ink-3">
                  <tr className="border-b border-line">
                    <th scope="col" className="py-1.5 pr-3 text-left font-medium">Type</th>
                    <th scope="col" className="py-1.5 text-right font-medium">Terminés</th>
                    <th scope="col" className="py-1.5 text-right font-medium">Échecs</th>
                    <th scope="col" className="py-1.5 text-right font-medium">Réussite</th>
                    <th scope="col" className="py-1.5 text-right font-medium">Médiane</th>
                    <th scope="col" className="py-1.5 text-right font-medium">9 sur 10 sous</th>
                  </tr>
                </thead>
                <tbody>
                  {r.jobs.map((j) => (
                    <tr key={j.type} className="border-b border-line/60 last:border-0">
                      <th scope="row" className="py-1.5 pr-3 text-left font-normal text-ink-2">{kindLabel(j.type)}</th>
                      <td className="py-1.5 text-right font-data text-ink-1">{f.number(j.finished, 0)}</td>
                      <td className={cn("py-1.5 text-right font-data", j.failed ? "text-danger-hi" : "text-ink-4")}>{f.number(j.failed, 0)}</td>
                      <td className="py-1.5 text-right font-data text-ink-2">{j.successRate === null ? "—" : formatValue("rate", j.successRate)}</td>
                      <td className="py-1.5 text-right font-data text-ink-2">{minutes(j.medianMinutes)}</td>
                      <td className="py-1.5 text-right font-data text-ink-3">{minutes(j.p90Minutes)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
        <Panel id="echecs" title="Causes d'échec" source={`${JOB_SRC}. Code d'erreur enregistré par le job (error_json.code), les plus fréquents d'abord ; « sans code » = échec non classé.`}>
          {jobsDown ? <Unreadable source="jobs" /> : (
            <BarList
              label="Échecs par cause"
              empty="Aucun échec sur la période."
              rows={r.failures.map((c) => ({ key: c.code ?? "", label: c.code ?? "sans code", code: c.code !== null, n: c.n, text: f.number(c.n, 0), detail: c.types.map(kindLabel).join(", ") }))}
            />
          )}
        </Panel>
      </div>

      <div className="grid items-start gap-6 md:grid-cols-2">
        <Panel id="adoption" title="Adoption" source="Postgres : gen_events, comptes clients. Comptes distincts qui ont utilisé chaque famille de génération, et chaque aide (indice, correction, entraînement, figure), dans la période, rapportés aux comptes actifs de la période (au moins une trace datée).">
          {gensDown ? <Unreadable source="générations" /> : (
            <BarList
              label="Comptes par famille de génération et par aide"
              empty="Aucune génération ni aide sur la période."
              rows={r.adoption.filter((x) => x.users > 0).sort((a, b) => b.users - a.users).map((x) => ({ key: x.key, label: adoptionLabel(x.key), n: x.users, text: `${f.number(x.users, 0)} compte${x.users > 1 ? "s" : ""}`, detail: x.share === null ? undefined : `${formatValue("rate", x.share)} des actifs` }))}
            />
          )}
        </Panel>
        <Panel id="signalements" title="Signalements" source="Postgres : question_reports de la période, comptes clients. Questions de QCM rapportées aux QCM générés ; questions écrites (ouvertes, ou partie d'une question composée) rapportées aux examens écrits et exercices générés (gen_events).">
          {reportsDown ? <Unreadable source="signalements" /> : (
            <BarList
              label="Signalements par type"
              empty="Aucun signalement sur la période."
              rows={r.reports.map((x) => ({ key: x.kind, label: reportLabel(x.kind), n: x.n, text: f.number(x.n, 0), detail: x.per100 === null ? undefined : `${f.number(x.per100, 1)} pour 100` }))}
            />
          )}
        </Panel>
      </div>
    </div>
  );
}
