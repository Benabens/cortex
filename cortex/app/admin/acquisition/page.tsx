// i18n-allow-file: console interne du seul propriétaire (404 pour tout autre compte), en français
import { CircleAlert } from "lucide-react";
import { BarList, type BarRow } from "@/components/admin/BarList";
import { FigureStrip, Panel } from "@/components/admin/Panel";
import { Funnel, type FunnelRow } from "@/components/admin/Funnel";
import { PeriodBar } from "@/components/admin/PeriodBar";
import { RefreshButton } from "@/components/admin/RefreshButton";
import { TimeChart, type ChartPoint } from "@/components/admin/charts/TimeChart";
import { computeAcquisition, type FunnelStepKey } from "@/lib/admin/acquisition";
import { readAdminFacts } from "@/lib/admin/facts";
import { METHOD_LABELS } from "@/lib/admin/labels";
import { adminTitle } from "@/lib/admin/nav";
import { requireAdminPage } from "@/lib/admin/page-gate";
import { parsePeriod } from "@/lib/admin/period";
import { readPosthogFacts, type PosthogFacts } from "@/lib/admin/posthog-facts";
import { bucketLabels, f, formatValue, lastBucketPartial, niceTicks, perBucket, rangeLabel } from "@/lib/admin/present";
import { cn } from "@/lib/ux/cn";
import { Unreadable } from "../revenus/sections";

export const dynamic = "force-dynamic";
export const metadata = { title: adminTitle("/admin/acquisition") };

type Params = Record<string, string | string[] | undefined>;

const GEN_SRC = "générations gen_events et jobs (examen, QCM, exercice, série ; ni les aides, ni la préparation d'un cours)";
const BASE_SRC = "Postgres : users (comptes clients, internes exclus ; date d'inscription réelle, pas celle estimée des anciens comptes)";
const PH_SRC = "PostHog (API HogQL, gardée 10 minutes) : pages vues de la landing (événement landing_viewed). La landing ne garde aucun identifiant (ni cookie ni profil) : une visite = une page vue, et les visiteurs uniques ne sont pas mesurables. Les refus de suivi (Do Not Track) n'y sont pas";
const STEP_LABEL: Record<FunnelStepKey, string> = { signup: "Inscription", course: "Un cours", generation: "Première génération", second: "Deuxième génération" };
const STEP_HINT: Record<FunnelStepKey, string> = { signup: "", course: "créé, importé ou partagé", generation: "examen, QCM, exercice…", second: "il est revenu" };

const hours = (h: number | null) => (h === null ? null : h < 1 ? `${f.number(h * 60, 0)} min` : h < 48 ? `${f.number(h, h < 10 ? 1 : 0)} h` : `${f.number(h / 24, 0)} j`);
const sourceLabel = (k: string) => (k === "$direct" ? "Direct (sans référent)" : k);
const share = (n: number, base: number) => (base > 0 ? formatValue("rate", n / base) : "—");

function PosthogNotice({ ph }: { ph: Exclude<PosthogFacts, { status: "ok" }> }) {
  return (
    <p className="flex items-start gap-2 py-4 text-[0.8rem] text-ink-3">
      <CircleAlert className="mt-0.5 size-3.5 shrink-0 text-ink-4" aria-hidden="true" />
      {ph.status === "unconfigured" ? (
        <span>
          PostHog n&apos;est pas branché en lecture ({ph.missing.join(", ")} absente{ph.missing.length > 1 ? "s" : ""}). Étape 6 de{" "}
          <code className="font-mono text-[0.75rem]">cortex/scripts/setup-posthog.sh</code> : une clé personnelle au droit « query:read ». Avec elle s&apos;ajoutent ici la courbe des visites de la landing, et plus bas leurs sources. Les chiffres de la base restent justes.
        </span>
      ) : (
        <span>{ph.error}. Les chiffres de la base restent justes ; nouvel essai à la prochaine actualisation.</span>
      )}
    </p>
  );
}

export default async function AcquisitionPage({ searchParams }: { searchParams: Promise<Params> }) {
  await requireAdminPage();
  const params = await searchParams;
  const facts = await readAdminFacts();
  const period = parsePeriod(params, facts.now, facts.firstDataAt);
  const a = computeAcquisition(facts, period);
  const ph = await readPosthogFacts(period);
  const down = (...sources: string[]) => sources.some((s) => facts.unreadable.includes(s));
  const usersDown = down("comptes");
  // Une étape lue sur une source illisible serait un faux zéro : grisée, jamais montrée comme un chiffre.
  const genDown = usersDown || down("générations", "jobs");
  const paidDown = usersDown || down("paiements");
  const funnelGaps = ["cours créés", "générations", "paiements"].filter((s) => facts.unreadable.includes(s));
  const partialLast = lastBucketPartial(period, facts.now);
  const per = perBucket(period.bucket);
  const prevLabel = "Période précédente";

  const points = (cur: number[], prev: number[]): ChartPoint[] =>
    period.buckets.map((t, i) => {
      const lab = bucketLabels(t, period.bucket);
      const p = period.compare ? prev[i] ?? null : null;
      return { ...lab, v: cur[i], vText: f.number(cur[i], 0), p, pText: p === null ? null : f.number(p, 0), pFull: period.compare ? bucketLabels(period.prevBuckets[i], period.bucket).full : null };
    });
  const ticksOf = (xs: number[]) => niceTicks([0, ...xs]).map((v) => ({ v, text: f.number(v, 0) }));

  const steps = a.funnel.steps;
  const gen = steps.find((s) => s.key === "generation")!;
  const visitsOk = ph.status === "ok";
  const funnelRows: FunnelRow[] = steps.map((s, i) => ({
    key: s.key,
    label: STEP_LABEL[s.key],
    n: s.n,
    prev: a.prevFunnel ? a.prevFunnel.steps[i].n : null,
    detail: [STEP_HINT[s.key], s.medianHours !== null ? `médiane ${hours(s.medianHours)} après l'inscription` : ""].filter(Boolean).join(" · ") || undefined,
  }));

  const methodRows: BarRow[] = a.methods.map((m) => ({ key: m.key, label: METHOD_LABELS[m.key], n: m.n, text: f.number(m.n, 0), detail: share(m.n, a.total) }));
  const countryRows: BarRow[] = a.countries.map((c) => ({ key: c.key || "inconnu", label: c.key ? `${f.region(c.key)} (${c.key})` : "Inconnu", n: c.n, text: f.number(c.n, 0), detail: share(c.n, a.total) }));

  return (
    <div className="flex flex-col gap-6">
      <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-ink-1">Acquisition</h1>
          <p className="mt-1 flex items-center gap-2 text-[0.8rem] text-ink-3">
            Calculé à {f.time(facts.generatedAt)} depuis Postgres{visitsOk ? " et PostHog" : ""} · comptes internes exclus
            <RefreshButton />
          </p>
        </div>
        <PeriodBar path="/admin/acquisition" params={params} period={period} range={rangeLabel(period, facts.now)} />
      </header>

      <FigureStrip
        label="Acquisition sur la période"
        figures={[
          { key: "visits", label: "Visites landing", value: visitsOk ? f.number(ph.visitsTotal, 0) : "—", muted: !visitsOk, detail: visitsOk ? "pages vues" : ph.status === "unconfigured" ? "PostHog non branché" : "PostHog injoignable", source: `${PH_SRC}.` },
          { key: "signups", label: "Inscriptions", value: usersDown ? "—" : f.number(a.total, 0), muted: usersDown, detail: a.prevTotal === null ? "comptes clients" : `${f.number(a.prevTotal, 0)} la période précédente`, source: `${BASE_SRC}. Comptes créés dans la période.` },
          { key: "conversion", label: "Inscrits / visites", value: visitsOk && !usersDown && ph.visitsTotal > 0 ? formatValue("rate", a.total / ph.visitsTotal) : "—", muted: !visitsOk || usersDown, detail: "inscriptions ÷ pages vues", source: `Inscriptions (Postgres) divisées par les pages vues de la landing (PostHog) sur la même période. Une personne qui lit trois pages compte trois visites : c'est un plancher du taux de conversion, et deux sources, donc un ordre de grandeur.` },
          { key: "generated", label: "Ont généré", value: genDown ? "—" : share(gen.n, a.total), muted: genDown || a.total === 0, detail: genDown ? "lecture impossible" : `${f.number(gen.n, 0)} de la cohorte, à ce jour`, source: `${BASE_SRC} + ${GEN_SRC}. Part des inscrits de la période qui ont lancé au moins une génération, depuis leur inscription jusqu'à maintenant (le cockpit, lui, compte l'activation à 7 jours).` },
          { key: "delay", label: "Délai 1re génération", value: genDown ? "—" : hours(gen.medianHours) ?? "—", muted: genDown || gen.medianHours === null, detail: "médiane de la cohorte", source: `${BASE_SRC} + ${GEN_SRC}. Temps médian entre l'inscription et la première génération, parmi les inscrits de la période qui ont généré.` },
          { key: "paid", label: "Ont payé", value: paidDown ? "—" : share(a.funnel.paid, a.total), muted: paidDown || a.total === 0, detail: paidDown ? "lecture impossible" : `${f.number(a.funnel.paid, 0)} de la cohorte, à ce jour`, source: `${BASE_SRC} + stripe_payments. Inscrits de la période avec au moins un paiement non remboursé en entier, pack ou abonnement.` },
        ]}
      />

      <div className="grid gap-6 xl:grid-cols-2">
        <Panel id="inscriptions" title="Inscriptions" source={`${BASE_SRC}, ${per}, heure de Zurich. En pointillé : la période précédente, tranche pour tranche.`}>
          {usersDown ? <Unreadable source="comptes" /> : (
            <TimeChart title={`Inscriptions ${per}`} points={points(a.signups, a.prevSignups)} ticks={ticksOf([...a.signups, ...a.prevSignups])} mode="bar" compare={period.compare} partialLast={partialLast} seriesLabel="Inscriptions" prevLabel={prevLabel} height={240} />
          )}
        </Panel>
        <Panel id="visites" title="Visites de la landing" source={`${PH_SRC} ; ${per}, heure de Zurich.`}>
          {ph.status !== "ok" ? <PosthogNotice ph={ph} /> : (
            <TimeChart title={`Visites de la landing ${per}`} points={points(ph.visits, ph.prevVisits)} ticks={ticksOf([...ph.visits, ...ph.prevVisits])} mode="line" compare={period.compare} partialLast={partialLast} seriesLabel="Pages vues" prevLabel={prevLabel} height={240} />
          )}
        </Panel>
      </div>

      <Panel
        id="entonnoir"
        title="Entonnoir de la cohorte"
        source={`Inscrits de la période (${BASE_SRC}), suivis jusqu'à maintenant : cours (courses, ou une génération sur un cours partagé), puis ${GEN_SRC}. Étapes emboîtées : un compte compté à une étape l'est aux précédentes. « Avant » = la cohorte de la période précédente, qui a eu plus de temps pour avancer. Les visites (PostHog) n'y sont pas : sans identifiant, on ne sait pas quelle visite est devenue quel compte.`}
      >
        {usersDown ? <Unreadable source="comptes" /> : a.total === 0 ? (
          <p className="py-6 text-center text-[0.85rem] text-ink-3">Aucune inscription sur la période.</p>
        ) : (
          <>
            {funnelGaps.length > 0 && <p className="mb-3 text-[0.75rem] text-warning">Lecture impossible : {funnelGaps.join(", ")}. Les étapes qui en dépendent sont sous-estimées.</p>}
            <Funnel rows={funnelRows} caption="Entonnoir d'activation des inscrits de la période" compare={a.prevFunnel !== null} />
          </>
        )}
      </Panel>

      <div className={cn("grid gap-6 md:grid-cols-2", visitsOk && "xl:grid-cols-3")}>
        {ph.status === "ok" && (
          <Panel id="sources" title="D'où viennent les visites" source={`${PH_SRC} ; regroupées par utm_source, sinon par domaine référent ($referring_domain). « Direct » : lien tapé, favori, application, ou référent masqué par le navigateur.`}>
            <BarList label="Visites de la landing par source" empty="Aucune visite sur la période." rows={ph.sources.map((r) => ({ key: r.key, label: sourceLabel(r.key), n: r.n, text: f.number(r.n, 0), detail: share(r.n, ph.visitsTotal) }))} />
          </Panel>
        )}
        <Panel id="methodes" title="Méthode de connexion" source={`${BASE_SRC} : signup_method, à l'inscription.`}>
          {usersDown ? <Unreadable source="comptes" /> : <BarList label="Inscriptions par méthode" empty="Aucune inscription sur la période." rows={methodRows} />}
        </Panel>
        <Panel id="pays" title="Pays" source={`${BASE_SRC} : users.country (pays de la connexion à l'inscription, d'après l'en-tête du réseau).`}>
          {usersDown ? <Unreadable source="comptes" /> : <BarList label="Inscriptions par pays" empty="Aucune inscription sur la période." rows={countryRows} />}
        </Panel>
      </div>
    </div>
  );
}
