// i18n-allow-file: console interne du seul propriétaire (404 pour tout autre compte), en français
import { CircleCheck, CircleHelp, ExternalLink, OctagonAlert, TriangleAlert } from "lucide-react";
import { FigureStrip, Panel } from "@/components/admin/Panel";
import { PeriodBar } from "@/components/admin/PeriodBar";
import { RefreshButton } from "@/components/admin/RefreshButton";
import { SourceTip } from "@/components/admin/SourceTip";
import { StackedBars, type StackBucket } from "@/components/admin/charts/StackedBars";
import { TimeChart, type ChartPoint } from "@/components/admin/charts/TimeChart";
import { readAlertSettings } from "@/lib/admin/alert-store";
import { readAdminFacts } from "@/lib/admin/facts";
import { computeHealth, infraChecks, latencyStats, type InfraCheck, type Level } from "@/lib/admin/health";
import { LATENCY_READ_LIMIT, readInfra, readLlmLatencies, readProcess, readSentryFacts } from "@/lib/admin/health-facts";
import { kindLabel } from "@/lib/admin/labels";
import { adminTitle } from "@/lib/admin/nav";
import { requireAdminPage } from "@/lib/admin/page-gate";
import { BACKUP_FRESH_MAX_MS } from "@/lib/backup-schedule";
import { parsePeriod } from "@/lib/admin/period";
import { bucketLabels, f, formatDuration, formatValue, lastBucketPartial, niceTicks, perBucket, rangeLabel } from "@/lib/admin/present";
import { cn } from "@/lib/ux/cn";
import { Unreadable } from "../revenus/sections";

export const dynamic = "force-dynamic";
export const metadata = { title: adminTitle("/admin/sante") };

type Params = Record<string, string | string[] | undefined>;

const JOB_SRC = "Postgres : table jobs de chaque cours (tous les tenants), tous les comptes, propriétaire compris";
const LAT_SRC = "Postgres : llm_usage.latency_ms, durée de chaque appel au modèle (réponse complète), tous les comptes";
const LEVEL_ICON = { ok: CircleCheck, warning: TriangleAlert, critical: OctagonAlert, unknown: CircleHelp } as const;
const LEVEL_TONE = { ok: "text-success", warning: "text-warning", critical: "text-danger-hi", unknown: "text-ink-4" } as const;
const LEVEL_LABEL = { ok: "Normal", warning: "Attention", critical: "Critique", unknown: "Non mesuré" } as const;
const INFRA_SRC: Record<InfraCheck["key"], string> = {
  db: "Postgres : SELECT 1, puis pg_database_size(current_database()) ; limite et part déclenchante réglées dans Alertes (sinon OPS_DB_LIMIT_MB et OPS_ALERT_DB_RATIO), comme le bilan e-mail",
  volume: "Système de fichiers du volume monté (statfs), même mesure que le refus des envois ; attention sous le double de STORAGE_MIN_FREE_PERCENT",
  backup: `app_meta : dernier résultat de sauvegarde prouvé (lib/backup-schedule) ; en retard au-delà de ${BACKUP_FRESH_MAX_MS / 3_600_000} h, critique au-delà du double`,
  llm: "Fournisseur du modèle configuré (lib/llm), comme /api/health",
  sandbox: "Isolation disponible pour exécuter le code des corrigés (lib/sandbox-exec, Pyodide), comme /api/health",
  latex: "tectonic présent pour compiler les PDF (lib/exam-latex), comme /api/health",
};

const minutes = (m: number | null) => (m === null ? "—" : formatDuration(m * 60_000));
const ms = (v: number | null) => (v === null ? "—" : v === 0 ? "0" : v < 1000 ? `${f.number(v, 0)} ms` : `${f.number(v / 1000, v < 10_000 ? 1 : 0)} s`);

function StatusStrip({ checks }: { checks: InfraCheck[] }) {
  return (
    <ul aria-label="État de l'infrastructure" className="grid grid-cols-2 overflow-hidden rounded-md border border-line bg-surface-1 sm:grid-cols-3 xl:grid-cols-6">
      {checks.map((c) => {
        const Icon = LEVEL_ICON[c.level];
        return (
          <li key={c.key} className="flex min-w-0 flex-col gap-1 px-4 pt-3.5 pb-3 shadow-[1px_0_0_var(--color-line),0_1px_0_var(--color-line)]">
            <span className="flex items-center gap-1.5 text-[0.8rem] text-ink-2">
              <Icon className={cn("size-3.5 shrink-0", LEVEL_TONE[c.level])} strokeWidth={2.25} aria-hidden />
              {c.label}
              <SourceTip text={INFRA_SRC[c.key]} label={`Source : ${c.label}`} />
            </span>
            <span className={cn("font-data text-[1.05rem] leading-tight font-semibold", c.level === "ok" ? "text-ink-1" : LEVEL_TONE[c.level])}>
              <span className="sr-only">{LEVEL_LABEL[c.level]} : </span>
              {c.value}
            </span>
            <span className="truncate text-[0.72rem] text-ink-4" title={c.detail}>{c.detail}</span>
          </li>
        );
      })}
    </ul>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[8rem_minmax(0,1fr)] gap-3 border-b border-line/60 py-1.5 last:border-0">
      <dt className="text-ink-3">{label}</dt>
      <dd className="min-w-0 truncate text-ink-1">{children}</dd>
    </div>
  );
}

const linkCls = "inline-flex items-center gap-1 text-accent-hi underline-offset-2 hover:underline focus-visible:underline";

export default async function SantePage({ searchParams }: { searchParams: Promise<Params> }) {
  await requireAdminPage();
  const params = await searchParams;
  const facts = await readAdminFacts();
  const period = parsePeriod(params, facts.now, facts.firstDataAt);
  // Les seuils de /admin/alertes : la page dit les faits, une règle coupée n'y change rien.
  const { thresholds: t } = await readAlertSettings();
  const [infra, latency, proc, sentry] = await Promise.all([readInfra(), readLlmLatencies(period), readProcess(facts.now), readSentryFacts()]);

  // Tous les comptes : une panne touche aussi le propriétaire et les comptes internes.
  const h = computeHealth(facts, period, facts.now, { stuckMinutes: t.stuckMinutes });
  const checks = infraChecks(infra);
  const lat = latency.ok ? latencyStats(latency.calls, period) : null;
  const jobsDown = facts.unreadable.includes("jobs");
  const { skipped, degraded, tenants } = facts.jobsRead;
  // Cours illisibles (jobs absents) ou lus sans battement du worker (un job vivant peut y paraître bloqué).
  const partialNote = [
    skipped ? `jobs illisibles dans ${f.number(skipped, 0)} cours sur ${f.number(tenants, 0)} : chiffres sous-estimés` : "",
    degraded ? `${f.number(degraded, 0)} cours lus sans battement du worker : un job vivant peut y paraître bloqué` : "",
  ].filter(Boolean).join(" ; ");
  const latDown = !latency.ok;
  const truncated = latency.ok && latency.truncated ? ` Lecture limitée aux ${f.number(LATENCY_READ_LIMIT, 0)} appels les plus récents de la période.` : "";
  const partialLast = lastBucketPartial(period, facts.now);
  const per = perBucket(period.bucket);
  // Même règle que l'alerte du bilan e-mail : au-delà du taux, sur assez de générations terminées.
  const failAlert = h.fail24h.rate !== null && h.fail24h.finished >= t.failMinJobs && h.fail24h.rate > t.failRate;
  // Un job bloqué demande attention, comme au cockpit ; une lecture qui échoue aussi (jamais « tout va bien » à l'aveugle).
  const attention = h.stuck.length > 0 || failAlert || jobsDown || latDown || checks.some((c) => c.level === "warning");
  const worst: Level = checks.some((c) => c.level === "critical") ? "critical" : attention ? "warning" : "ok";
  const worstSay = worst === "ok" ? "Tout est normal" : worst === "critical" ? "Un point critique" : "Un point demande attention";

  const outcomeBuckets: StackBucket[] = period.buckets.map((b, i) => {
    const values = [h.outcomes.done[i], h.outcomes.failed[i]];
    return { ...bucketLabels(b, period.bucket), values, texts: values.map((v) => f.number(v, 0)), net: values[0] + values[1], netText: f.number(values[0] + values[1], 0) };
  });
  const outcomeTicks = niceTicks([0, ...outcomeBuckets.map((b) => b.net)]).map((v) => ({ v, text: f.number(v, 0) }));
  const finished = h.outcomes.done.reduce((a, b) => a + b, 0) + h.outcomes.failed.reduce((a, b) => a + b, 0);
  const latPoints: ChartPoint[] = period.buckets.map((b, i) => {
    const v = lat?.p95Series[i] ?? null;
    return { ...bucketLabels(b, period.bucket), v, vText: ms(v), p: null, pText: null, pFull: null };
  });
  const latTicks = niceTicks([0, ...(lat?.p95Series.filter((v): v is number => v !== null) ?? [])]).map((v) => ({ v, text: ms(v) }));
  const WorstIcon = LEVEL_ICON[worst];

  return (
    <div className="flex flex-col gap-6">
      <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-semibold tracking-tight text-ink-1">
            Santé technique
            <WorstIcon className={cn("size-5", LEVEL_TONE[worst])} strokeWidth={2.25} aria-label={worstSay} />
          </h1>
          <p className="mt-1 flex items-center gap-2 text-[0.8rem] text-ink-3">
            Calculé à {f.time(facts.generatedAt)} · tous les comptes, propriétaire compris
            <RefreshButton />
          </p>
        </div>
        <PeriodBar path="/admin/sante" params={params} period={period} range={rangeLabel(period, facts.now)} />
      </header>

      <StatusStrip checks={checks} />

      <FigureStrip
        label="Jobs en ce moment"
        figures={[
          { key: "queued", label: "En file", value: jobsDown ? "—" : f.number(h.queued, 0), muted: jobsDown || !h.queued, detail: jobsDown ? "lecture impossible" : h.oldestQueuedMinutes === null ? "aucun en attente" : `le plus ancien depuis ${minutes(h.oldestQueuedMinutes)}`, source: `${JOB_SRC}. Jobs au statut « queued » maintenant.` },
          { key: "running", label: "En cours", value: jobsDown ? "—" : f.number(h.running, 0), muted: jobsDown || !h.running, detail: jobsDown ? "lecture impossible" : "génère, vérifie ou compile", source: `${JOB_SRC}. Jobs au statut running, verifying ou compiling maintenant.` },
          { key: "stuck", label: "Bloqués", value: jobsDown ? "—" : f.number(h.stuck.length, 0), muted: jobsDown || !h.stuck.length, tone: h.stuck.length ? "warning" : undefined, detail: jobsDown ? "lecture impossible" : `sans signe de vie > ${t.stuckMinutes} min`, source: `${JOB_SRC}. Jobs qui travaillent sans battement du worker (toutes les 30 s) ni nouvelle étape depuis ${t.stuckMinutes} min (seuil réglé dans Alertes, le même que le bilan e-mail).` },
          { key: "fail", label: "Échecs sur 24 h", tone: failAlert ? "warning" : undefined, value: jobsDown || h.fail24h.rate === null ? "—" : formatValue("rate", h.fail24h.rate), muted: jobsDown || h.fail24h.rate === null, detail: jobsDown ? "lecture impossible" : h.fail24h.finished ? `${h.fail24h.failed} sur ${h.fail24h.finished} générations` : "aucune génération terminée", source: `${JOB_SRC}. Générations (examen, QCM, exercice, série, entraînement, correction) terminées dans les dernières 24 h : part en échec. Alerte du bilan au-delà de ${formatValue("rate", t.failRate)} sur au moins ${t.failMinJobs} jobs (seuils réglés dans Alertes).` },
          { key: "p50", label: "Appel au modèle", value: lat ? ms(lat.p50) : "—", muted: !lat || lat.p50 === null, detail: latDown ? "lecture impossible" : lat?.calls ? `médiane de ${f.number(lat.calls, 0)} appels` : "aucun appel mesuré", source: `${LAT_SRC}, dans la période. Médiane.${truncated}` },
          { key: "p95", label: "Appel lent (p95)", value: lat ? ms(lat.p95) : "—", muted: !lat || lat.p95 === null, detail: latDown ? "lecture impossible" : "19 sur 20 plus rapides", source: `${LAT_SRC}, dans la période. 95e centile : 19 appels sur 20 sont plus rapides.${truncated}` },
        ]}
      />
      {partialNote && !jobsDown && (
        <p role="note" className="-mt-3 flex items-center gap-1.5 text-[0.78rem] text-warning">
          <TriangleAlert className="size-3.5 shrink-0" strokeWidth={2.25} aria-hidden />
          Lecture partielle des jobs : {partialNote}.
        </p>
      )}

      {h.stuck.length > 0 && (
        <section aria-labelledby="bloques" className="rounded-md border border-[color-mix(in_oklch,var(--color-warning)_45%,transparent)] bg-[color-mix(in_oklch,var(--color-warning)_8%,transparent)] px-5 py-3.5">
          <h2 id="bloques" className="flex items-center gap-2 text-[0.9rem] font-semibold text-ink-1">
            <TriangleAlert className="size-4 text-warning" strokeWidth={2.25} aria-hidden />
            {h.stuck.length} job{h.stuck.length > 1 ? "s" : ""} bloqué{h.stuck.length > 1 ? "s" : ""}
          </h2>
          <ul className="mt-2 flex flex-wrap gap-x-6 gap-y-1 text-[0.8rem] text-ink-2">
            {h.stuck.slice(0, 12).map((s, i) => (
              <li key={i}>{kindLabel(s.type)} : sans signe de vie depuis <span className="font-data text-ink-1">{formatDuration(s.minutes * 60_000)}</span></li>
            ))}
            {h.stuck.length > 12 && <li>et {h.stuck.length - 12} autres</li>}
          </ul>
        </section>
      )}

      <div className="grid gap-6 xl:grid-cols-2">
        <Panel id="issues" title="Jobs terminés" source={`${JOB_SRC}, ${per} selon l'heure de fin. Les annulés n'y entrent pas.${partialNote ? ` Lecture partielle : ${partialNote}.` : ""}`}>
          {jobsDown ? <Unreadable source="jobs" /> : finished === 0 ? <p className="py-6 text-center text-[0.85rem] text-ink-3">Aucun job terminé sur la période.</p> : (
            <StackedBars
              title={`Jobs terminés ${per}`}
              series={[{ key: "done", label: "Réussis", color: "var(--color-ink-4)" }, { key: "failed", label: "En échec", color: "var(--color-danger)" }]}
              buckets={outcomeBuckets}
              ticks={outcomeTicks}
              partialLast={partialLast}
              netLabel="Total"
              netMarker={false}
              emptyText="aucun job terminé"
              height={240}
            />
          )}
        </Panel>
        <Panel id="latence" title="Latence du modèle (p95)" source={`${LAT_SRC}, 95e centile ${per}. Une tranche sans appel reste vide.${truncated}`}>
          {!latency.ok ? <Unreadable source="latences du modèle" /> : !lat?.calls ? <p className="py-6 text-center text-[0.85rem] text-ink-3">Aucun appel au modèle mesuré sur la période.</p> : (
            <TimeChart title={`95e centile de la latence ${per}`} points={latPoints} ticks={latTicks} mode="line" compare={false} partialLast={partialLast} seriesLabel="p95" prevLabel="" height={240} />
          )}
        </Panel>
      </div>

      <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,7fr)_minmax(0,5fr)]">
        <Panel id="types" title="Par type de job" source={`${JOB_SRC}. File, en cours et bloqués : maintenant ; terminés, échecs (et leur part des terminés) et durées : dans la période (création → fin, attente comprise, réussis seulement pour les durées).${partialNote ? ` Lecture partielle : ${partialNote}.` : ""}`}>
          {jobsDown ? <Unreadable source="jobs" /> : h.types.length === 0 ? <p className="py-6 text-center text-[0.85rem] text-ink-3">Aucun job sur la période.</p> : (
            <div className="-mx-1 overflow-x-auto px-1">
              <table className="w-full min-w-[34rem] text-[0.8rem]">
                <caption className="sr-only">Jobs par type : en file, en cours, bloqués, terminés, échecs, durées</caption>
                <thead className="text-[0.72rem] text-ink-3">
                  <tr className="border-b border-line">
                    <th scope="col" className="py-1.5 pr-3 text-left font-medium">Type</th>
                    <th scope="col" className="py-1.5 text-right font-medium">En file</th>
                    <th scope="col" className="py-1.5 text-right font-medium">En cours</th>
                    <th scope="col" className="py-1.5 text-right font-medium">Bloqués</th>
                    <th scope="col" className="py-1.5 text-right font-medium">Terminés</th>
                    <th scope="col" className="py-1.5 text-right font-medium">Échecs</th>
                    <th scope="col" className="py-1.5 text-right font-medium">Médiane</th>
                    <th scope="col" className="py-1.5 text-right font-medium">9 sur 10 sous</th>
                  </tr>
                </thead>
                <tbody>
                  {h.types.map((x) => (
                    <tr key={x.type} className="border-b border-line/60 last:border-0">
                      <th scope="row" className="py-1.5 pr-3 text-left font-normal text-ink-2">{kindLabel(x.type)}</th>
                      <td className={cn("py-1.5 text-right font-data", x.queued ? "text-ink-1" : "text-ink-4")}>{f.number(x.queued, 0)}</td>
                      <td className={cn("py-1.5 text-right font-data", x.running ? "text-ink-1" : "text-ink-4")}>{f.number(x.running, 0)}</td>
                      <td className={cn("py-1.5 text-right font-data", x.stuck ? "text-warning" : "text-ink-4")}>{f.number(x.stuck, 0)}</td>
                      <td className="py-1.5 text-right font-data text-ink-1">{f.number(x.finished, 0)}</td>
                      <td className={cn("py-1.5 text-right font-data", x.failed ? "text-danger-hi" : "text-ink-4")}>
                        {f.number(x.failed, 0)}
                        {x.failed > 0 && x.finished > 0 && <span className="ml-1 text-[0.72rem] text-ink-3">({formatValue("rate", x.failed / x.finished)})</span>}
                      </td>
                      <td className="py-1.5 text-right font-data text-ink-2">{minutes(x.p50Minutes)}</td>
                      <td className="py-1.5 text-right font-data text-ink-3">{minutes(x.p90Minutes)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
        <Panel id="sites" title="Latence par site d'appel" source={`${LAT_SRC}, dans la période, par llm_usage.call_site (l'étape du moteur qui appelle le modèle), les plus appelés d'abord.${truncated}`}>
          {!latency.ok ? <Unreadable source="latences du modèle" /> : !lat?.bySite.length ? <p className="py-6 text-center text-[0.85rem] text-ink-3">Aucun appel au modèle mesuré sur la période.</p> : (
            <div className="-mx-1 overflow-x-auto px-1">
              <table className="w-full min-w-[22rem] text-[0.8rem]">
                <caption className="sr-only">Latence des appels au modèle par site d&apos;appel : appels, médiane, 95e centile, maximum</caption>
                <thead className="text-[0.72rem] text-ink-3">
                  <tr className="border-b border-line">
                    <th scope="col" className="py-1.5 pr-3 text-left font-medium">Site</th>
                    <th scope="col" className="py-1.5 text-right font-medium">Appels</th>
                    <th scope="col" className="py-1.5 text-right font-medium">Médiane</th>
                    <th scope="col" className="py-1.5 text-right font-medium">p95</th>
                    <th scope="col" className="py-1.5 text-right font-medium">Max</th>
                  </tr>
                </thead>
                <tbody>
                  {lat.bySite.slice(0, 15).map((s) => (
                    <tr key={s.site ?? "∅"} className="border-b border-line/60 last:border-0">
                      <th scope="row" className="max-w-[12rem] truncate py-1.5 pr-3 text-left font-data font-normal text-ink-2" title={s.site ?? undefined}>{s.site ?? <span className="font-sans text-ink-4">sans site</span>}</th>
                      <td className="py-1.5 text-right font-data text-ink-1">{f.number(s.calls, 0)}</td>
                      <td className="py-1.5 text-right font-data text-ink-2">{ms(s.p50)}</td>
                      <td className="py-1.5 text-right font-data text-ink-2">{ms(s.p95)}</td>
                      <td className="py-1.5 text-right font-data text-ink-3">{ms(s.max)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {lat.bySite.length > 15 && <p className="mt-2 text-[0.72rem] text-ink-4">et {lat.bySite.length - 15} autres sites, moins appelés.</p>}
            </div>
          )}
        </Panel>
      </div>

      <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_24rem]">
        <Panel
          id="sentry"
          title="Erreurs (Sentry)"
          source="API Sentry, lecture seule : problèmes non résolus du projet, triés par nombre d'événements sur les dernières 24 h (somme des tranches horaires). Gardé 5 minutes ; une panne est réessayée à la page suivante."
          aside={<a href={proc.sentryUrl} target="_blank" rel="noreferrer" className={cn(linkCls, "text-[0.78rem]")}>Ouvrir Sentry <ExternalLink className="size-3" aria-hidden /></a>}
        >
          {sentry.status === "unconfigured" ? (
            <div className="py-3 text-[0.82rem] text-ink-3">
              <p>Lecture Sentry non configurée : il manque <span className="font-data text-ink-2">{sentry.missing.join(", ")}</span>.</p>
              <p className="mt-1">Pour l&apos;activer : <code className="font-data text-ink-2">bash cortex/scripts/setup-sentry-console.sh</code> (jeton personnel en lecture seule). Les erreurs restent suivies dans Sentry et par le bilan e-mail.</p>
            </div>
          ) : sentry.status === "error" ? (
            <p className="py-6 text-center text-[0.85rem] text-ink-3">{sentry.error}. Pas de chiffre plutôt qu&apos;un faux zéro.</p>
          ) : sentry.issues.length === 0 ? (
            <p className="flex items-center justify-center gap-2 py-6 text-[0.85rem] text-ink-3"><CircleCheck className="size-4 text-success" aria-hidden />Aucun problème non résolu.</p>
          ) : (
            <>
              <p className="mb-2 text-[0.78rem] text-ink-3">
                {sentry.unresolved === null ? "Problèmes non résolus les plus fréquents :" : `${f.number(sentry.unresolved, 0)} problème${sentry.unresolved > 1 ? "s" : ""} non résolu${sentry.unresolved > 1 ? "s" : ""}, les plus fréquents :`}
              </p>
              <ul className="divide-y divide-line/60 text-[0.8rem]">
                {sentry.issues.map((i) => (
                  <li key={i.shortId} className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-0.5 py-2">
                    <span className="flex min-w-0 items-center gap-2">
                      {i.level === "fatal" || i.level === "error" ? <OctagonAlert className="size-3.5 shrink-0 text-danger-hi" aria-label="Erreur" /> : <TriangleAlert className="size-3.5 shrink-0 text-warning" aria-label="Avertissement" />}
                      {i.url ? <a href={i.url} target="_blank" rel="noreferrer" className="truncate text-ink-1 underline-offset-2 hover:underline focus-visible:underline" title={i.title}>{i.title}</a> : <span className="truncate text-ink-1" title={i.title}>{i.title}</span>}
                    </span>
                    <span className="text-right font-data text-ink-1">{i.events24h === null ? "—" : f.number(i.events24h, 0)} <span className="font-sans text-[0.72rem] text-ink-4">sur 24 h</span></span>
                    <span className="truncate pl-5.5 text-[0.72rem] text-ink-4">{i.shortId}{i.culprit ? ` · ${i.culprit}` : ""}</span>
                    <span className="text-right text-[0.72rem] text-ink-4">{i.users ? `${i.users} compte${i.users > 1 ? "s" : ""} · ` : ""}{i.lastSeen ? `vu il y a ${formatDuration(facts.now - i.lastSeen)}` : ""}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </Panel>
        <Panel id="deploiement" title="Déploiement" source="Processus Node qui sert cette page : commit posé par Railway (RAILWAY_GIT_COMMIT_SHA), démarrage, mémoire (process.memoryUsage). Liens : OPS_RAILWAY_URL et OPS_SENTRY_URL, sinon le service Railway et Sentry (comme le cockpit).">
          <dl className="text-[0.8rem]">
            <Row label="Commit">
              {proc.commit ? (proc.repo ? <a href={`https://github.com/${proc.repo}/commit/${proc.commit}`} target="_blank" rel="noreferrer" className={cn(linkCls, "font-data")}>{proc.commit.slice(0, 7)}<ExternalLink className="size-3" aria-hidden /></a> : <span className="font-data">{proc.commit.slice(0, 7)}</span>) : <span className="text-ink-4">hors Railway</span>}
            </Row>
            <Row label="Environnement">{proc.environment ?? <span className="text-ink-4">local</span>}</Row>
            <Row label="Démarré"><span title={f.dateTime(proc.startedAt)}>il y a {formatDuration(facts.now - proc.startedAt)}</span></Row>
            <Row label="Mémoire"><span className="font-data">{f.number(proc.rssMb, 0)} Mo</span> <span className="text-ink-4">dont tas JS {f.number(proc.heapMb, 0)} Mo</span></Row>
            <Row label="Node">{proc.node}</Row>
            <Row label="Liens">
              <span className="flex flex-wrap gap-x-4">
                <a href={proc.railwayUrl} target="_blank" rel="noreferrer" className={linkCls}>Railway <ExternalLink className="size-3" aria-hidden /></a>
                <a href={proc.sentryUrl} target="_blank" rel="noreferrer" className={linkCls}>Sentry <ExternalLink className="size-3" aria-hidden /></a>
              </span>
            </Row>
          </dl>
        </Panel>
      </div>
    </div>
  );
}
