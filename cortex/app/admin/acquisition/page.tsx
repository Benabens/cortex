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
import { bucketEnd, parsePeriod } from "@/lib/admin/period";
import { readPosthogFacts, type PosthogFacts } from "@/lib/admin/posthog-facts";
import { bucketLabels, f, formatValue, niceTicks, rangeLabel } from "@/lib/admin/present";
import { cn } from "@/lib/ux/cn";
import { Unreadable } from "../revenus/sections";

export const dynamic = "force-dynamic";
export const metadata = { title: adminTitle("/admin/acquisition") };

type Params = Record<string, string | string[] | undefined>;

const BASE_SRC = "Postgres : users (comptes clients, internes exclus ; date d'inscription réelle, pas celle estimée des anciens comptes)";
const PH_SRC = "PostHog (API HogQL, gardée 10 minutes) : personnes distinctes ayant vu une page de la landing ou de l'app";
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
          <code className="font-mono text-[0.75rem]">cortex/scripts/setup-posthog.sh</code> : une clé personnelle au droit « query:read ». Avec elle s&apos;ajoutent ici la courbe des visiteurs, et plus bas leurs référents et les sources des inscriptions. Les chiffres de la base restent justes.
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
  const [a, ph] = [computeAcquisition(facts, period), await readPosthogFacts(period)];
  const usersDown = facts.unreadable.includes("comptes");
  const funnelGaps = ["cours créés", "générations", "paiements"].filter((s) => facts.unreadable.includes(s));
  const last = period.buckets.at(-1);
  const partialLast = last !== undefined && bucketEnd(last, period.bucket) > facts.now;
  const per = period.bucket === "hour" ? "par heure" : period.bucket === "week" ? "par semaine" : "par jour";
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
  const visitorsOk = ph.status === "ok";
  const funnelRows: FunnelRow[] = [
    ...(visitorsOk ? [{ key: "visit", label: "Visite", n: ph.visitorsTotal, prev: null, detail: "PostHog, personnes distinctes", source: "posthog" as const }] : []),
    ...steps.map((s, i) => ({
      key: s.key,
      label: STEP_LABEL[s.key],
      n: s.n,
      prev: a.prevFunnel ? a.prevFunnel.steps[i].n : null,
      detail: [STEP_HINT[s.key], s.medianHours !== null ? `médiane ${hours(s.medianHours)} après l'inscription` : ""].filter(Boolean).join(" · ") || undefined,
    })),
  ];

  const methodRows: BarRow[] = a.methods.map((m) => ({ key: m.key, label: METHOD_LABELS[m.key], n: m.n, text: f.number(m.n, 0), detail: share(m.n, a.total) }));
  const countryRows: BarRow[] = a.countries.map((c) => ({ key: c.key || "inconnu", label: c.key ? `${f.region(c.key)} (${c.key})` : "Inconnu", n: c.n, text: f.number(c.n, 0), detail: share(c.n, a.total) }));

  return (
    <div className="flex flex-col gap-6">
      <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-ink-1">Acquisition</h1>
          <p className="mt-1 flex items-center gap-2 text-[0.8rem] text-ink-3">
            Calculé à {f.time(facts.generatedAt)} depuis Postgres{visitorsOk ? " et PostHog" : ""} · comptes internes exclus
            <RefreshButton />
          </p>
        </div>
        <PeriodBar path="/admin/acquisition" params={params} period={period} range={rangeLabel(period, facts.now)} />
      </header>

      <FigureStrip
        label="Acquisition sur la période"
        figures={[
          { key: "visitors", label: "Visiteurs", value: visitorsOk ? f.number(ph.visitorsTotal, 0) : "—", muted: !visitorsOk, detail: visitorsOk ? "personnes distinctes" : ph.status === "unconfigured" ? "PostHog non branché" : "PostHog injoignable", source: `${PH_SRC}, sur toute la période (pas la somme des jours). Un visiteur revenu sur un autre appareil sans se connecter compte deux fois.` },
          { key: "signups", label: "Inscriptions", value: usersDown ? "—" : f.number(a.total, 0), muted: usersDown, detail: a.prevTotal === null ? "comptes clients" : `${f.number(a.prevTotal, 0)} la période précédente`, source: `${BASE_SRC}. Comptes créés dans la période.` },
          { key: "conversion", label: "Visiteur → inscrit", value: visitorsOk && ph.visitorsTotal > 0 ? formatValue("rate", a.total / ph.visitorsTotal) : "—", muted: !visitorsOk, detail: "inscriptions ÷ visiteurs", source: `Inscriptions (Postgres) divisées par les visiteurs (PostHog) de la même période. Deux sources : un ordre de grandeur, pas un taux au compte près.` },
          { key: "generated", label: "Ont généré", value: usersDown ? "—" : share(gen.n, a.total), muted: usersDown || a.total === 0, detail: `${f.number(gen.n, 0)} de la cohorte, à ce jour`, source: `${BASE_SRC} + gen_events. Part des inscrits de la période qui ont lancé au moins une génération, depuis leur inscription jusqu'à maintenant (le cockpit, lui, compte l'activation à 7 jours).` },
          { key: "delay", label: "Délai 1re génération", value: hours(gen.medianHours) ?? "—", muted: gen.medianHours === null, detail: "médiane de la cohorte", source: `${BASE_SRC} + gen_events. Temps médian entre l'inscription et la première génération, parmi les inscrits de la période qui ont généré.` },
          { key: "paid", label: "Ont payé", value: usersDown ? "—" : share(a.funnel.paid, a.total), muted: usersDown || a.total === 0, detail: `${f.number(a.funnel.paid, 0)} de la cohorte, à ce jour`, source: `${BASE_SRC} + stripe_payments. Inscrits de la période avec au moins un paiement non remboursé en entier, pack ou abonnement.` },
        ]}
      />

      <div className="grid gap-6 xl:grid-cols-2">
        <Panel id="inscriptions" title="Inscriptions" source={`${BASE_SRC}, ${per}, heure de Zurich. En pointillé : la période précédente, tranche pour tranche.`}>
          {usersDown ? <Unreadable source="comptes" /> : (
            <TimeChart title={`Inscriptions ${per}`} points={points(a.signups, a.prevSignups)} ticks={ticksOf([...a.signups, ...a.prevSignups])} mode="bar" compare={period.compare} partialLast={partialLast} seriesLabel="Inscriptions" prevLabel={prevLabel} height={240} />
          )}
        </Panel>
        <Panel id="visiteurs" title="Visiteurs" source={`${PH_SRC}, ${per}, heure de Zurich. Une personne venue deux jours compte une fois par jour.`}>
          {ph.status !== "ok" ? <PosthogNotice ph={ph} /> : (
            <TimeChart title={`Visiteurs ${per}`} points={points(ph.visitors, ph.prevVisitors)} ticks={ticksOf([...ph.visitors, ...ph.prevVisitors])} mode="line" compare={period.compare} partialLast={partialLast} seriesLabel="Visiteurs" prevLabel={prevLabel} height={240} />
          )}
        </Panel>
      </div>

      <Panel
        id="entonnoir"
        title="Entonnoir de la cohorte"
        source={`Inscrits de la période (${BASE_SRC}), suivis jusqu'à maintenant : cours (courses, ou une génération sur un cours partagé), générations (gen_events, aides exclues). Étapes emboîtées : un compte compté à une étape l'est aux précédentes. « Avant » = la cohorte de la période précédente, qui a eu plus de temps pour avancer.${visitorsOk ? " La visite vient de PostHog (personnes distinctes) : une autre source, en gris." : ""}`}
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

      <div className={cn("grid gap-6 md:grid-cols-2", visitorsOk && "xl:grid-cols-4")}>
        {ph.status === "ok" && (
          <>
            <Panel id="referents" title="D'où viennent les visiteurs" source={`${PH_SRC}, regroupées par domaine référent ($referring_domain). « Direct » : lien tapé, favori, application.`}>
              <BarList label="Visiteurs par domaine référent" empty="Aucune visite sur la période." rows={ph.referrers.map((r) => ({ key: r.key, label: sourceLabel(r.key), n: r.n, text: f.number(r.n, 0) }))} />
            </Panel>
            <Panel id="sources" title="Inscriptions par source" source="PostHog : événement « signup » de la période, rangé par la source d'arrivée de la personne (utm_source, sinon domaine référent de sa première visite). Un inscrit dont la visite n'a pas été mesurée (refus, bloqueur) n'y figure pas.">
              <BarList label="Inscriptions par source d'arrivée" empty="Aucune inscription mesurée par PostHog sur la période." rows={ph.signupSources.map((r) => ({ key: r.key, label: sourceLabel(r.key), n: r.n, text: f.number(r.n, 0) }))} />
            </Panel>
          </>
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
