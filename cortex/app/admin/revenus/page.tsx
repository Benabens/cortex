// i18n-allow-file: console interne du seul propriétaire (404 pour tout autre compte), en français
import { AlertsBanner } from "@/components/admin/AlertsBanner";
import { DeltaBadge } from "@/components/admin/DeltaBadge";
import { FigureStrip, Panel } from "@/components/admin/Panel";
import { PeriodBar } from "@/components/admin/PeriodBar";
import { RefreshButton } from "@/components/admin/RefreshButton";
import { StackedBars, type StackBucket } from "@/components/admin/charts/StackedBars";
import { DEFAULT_THRESHOLDS, evaluateAlerts } from "@/lib/admin/alerts";
import { accountsEconomics, costBreakdown, marginByPlan, monthProjection } from "@/lib/admin/economics";
import { readAdminFacts } from "@/lib/admin/facts";
import { adminLinks } from "@/lib/admin/links";
import { MOVEMENT_KINDS, sumMovements } from "@/lib/admin/movements";
import { adminTitle } from "@/lib/admin/nav";
import { requireAdminPage } from "@/lib/admin/page-gate";
import { bucketEnd, parsePeriod } from "@/lib/admin/period";
import { bucketLabels, f, formatDelta, formatValue, niceTicks, rangeLabel } from "@/lib/admin/present";
import { mrrAtIndexed } from "@/lib/admin/revenue";
import { CHURN_MIN_BASE, forecast, movementSeries, revenueBreakdown, subscriptionSummary } from "@/lib/admin/revenue-report";
import { AccountsTable, accountHref, Bridge, CapGauge, CostBars, ForecastTable, GrossToNet, KindSplit, MOVEMENT_SERIES, PlanTable, Unreadable, money, planTotal, signed } from "./sections";

export const dynamic = "force-dynamic";
export const metadata = { title: adminTitle("/admin/revenus") };

type Params = Record<string, string | string[] | undefined>;
const DAY = 86_400_000;
/** Alertes qui touchent les chiffres de cette page (les autres vivent au cockpit). */
const REVENUE_ALERTS = new Set(["sources_unreadable", "fx_default", "stripe_prices", "paying_loss", "cap"]);
const PAYMENTS_SRC = "Postgres : stripe_payments (copie des paiements Stripe écrite par les webhooks), comptes clients, en dollars (FX_USD_JSON)";
const USAGE_SRC = "Postgres : llm_usage.cost_usd";

export default async function RevenusPage({ searchParams }: { searchParams: Promise<Params> }) {
  await requireAdminPage();
  const params = await searchParams;
  const facts = await readAdminFacts();
  const period = parsePeriod(params, facts.now, facts.firstDataAt);
  const window: [number, number] = [period.start, period.end];
  const prev: [number, number] | null = period.compare && period.prevStart !== null && period.prevEnd !== null ? [period.prevStart, period.prevEnd] : null;
  // Le coût par modèle et par site d'appel n'existe qu'agrégé par jour UTC : ces panneaux couvrent les
  // jours entiers que la période touche, et le disent. La marge, elle, part de l'agrégat horaire.
  const costWindow: [number, number] = [Math.floor(period.start / DAY) * DAY, period.end];
  const costDays = `${f.date(costWindow[0], "short")} → ${f.date(costWindow[1], "short")}, jours UTC entiers`;
  const clients = new Set(facts.users.filter((u) => !u.internal).map((u) => u.id));
  const clientPayments = facts.payments.filter((p) => clients.has(p.userId));
  const emailOf = new Map(facts.users.map((u) => [u.id, u.email ?? u.id]));
  // Lecture en échec : on montre l'absence, pas un zéro.
  const paymentsDown = facts.unreadable.includes("paiements");
  const usageDown = facts.unreadable.includes("coûts du modèle");
  const spendDown = facts.unreadable.includes("dépense IA du mois");
  const firstSale = clientPayments.filter((p) => p.grossUsd > 0).reduce<number | null>((m, p) => (m === null || p.paidAt < m ? p.paidAt : m), null);

  const subs = subscriptionSummary(facts.mrr, facts.now);
  const series = movementSeries(facts.mrr, period);
  // Pont = somme des tranches du graphique : un compte venu puis reparti dans la période y figure.
  const moves = sumMovements(series);
  const bridgeFrom = (period.buckets[0] ?? period.start) - 1;
  const breakdown = revenueBreakdown(clientPayments, window);
  const breakdownPrev = prev ? revenueBreakdown(clientPayments, prev) : null;
  const fc = forecast(facts.mrr, clientPayments, facts.now, firstSale);
  const costs = costBreakdown(facts.usage, costWindow, clients);
  const allCost = facts.usage.filter((r) => r.day >= costWindow[0] && r.day <= costWindow[1]).reduce((s, r) => s + r.usd, 0);
  const plans = marginByPlan(facts.users, clientPayments, facts.costs, window);
  const planPrev = prev ? planTotal(marginByPlan(facts.users, clientPayments, facts.costs, prev)) : null;
  const planNow = planTotal(plans);
  const accounts = accountsEconomics(facts.users, clientPayments, facts.usage).filter((a) => a.costUsd > 0 || a.collectedUsd !== 0);
  const month = monthProjection(facts.spend.monthUsd, facts.now);
  const alerts = evaluateAlerts(facts, DEFAULT_THRESHOLDS).filter((a) => REVENUE_ALERTS.has(a.key));
  const stripeHref = adminLinks().find((l) => l.key === "stripe")!.href;
  const last = period.buckets.at(-1);

  const buckets: StackBucket[] = period.buckets.map((t, i) => {
    const m = series[i];
    return {
      ...bucketLabels(t, period.bucket),
      values: MOVEMENT_KINDS.map((k) => m[k]),
      texts: MOVEMENT_KINDS.map((k) => signed(m[k])),
      net: m.net,
      netText: signed(m.net),
    };
  });
  const extent = series.flatMap((m) => [MOVEMENT_KINDS.reduce((s, k) => s + Math.max(0, m[k]), 0), MOVEMENT_KINDS.reduce((s, k) => s + Math.min(0, m[k]), 0)]);
  const ticks = niceTicks(extent).map((v) => ({ v, text: formatValue("money", v, true) }));

  const na = (text: string) => (paymentsDown ? "—" : text);
  const churnText = subs.churn.rate === null || paymentsDown ? "—" : formatValue("rate", subs.churn.rate);
  const churnDetail = subs.churn.rate === null
    ? `base ${subs.churn.base} / ${CHURN_MIN_BASE} abonnés-mois`
    : `${subs.churn.lost} perdu${subs.churn.lost > 1 ? "s" : ""} sur ${subs.churn.base} abonnés-mois`;
  const ltvDetail = subs.ltv !== null ? "ARPU ÷ perte mensuelle" : subs.churn.rate === 0 ? "aucune perte observée en 3 mois" : "taux de perte non publiable";

  return (
    <div className="flex flex-col gap-6">
      <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-ink-1">Revenus et coûts</h1>
          <p className="mt-1 flex items-center gap-2 text-[0.8rem] text-ink-3">
            Calculé à {f.time(facts.generatedAt)} depuis Postgres et Stripe · comptes internes exclus
            <RefreshButton />
          </p>
        </div>
        <PeriodBar path="/admin/revenus" params={params} period={period} range={rangeLabel(period, facts.now)} />
      </header>

      <AlertsBanner alerts={alerts} emails={new Map(facts.users.map((u) => [u.id, u.email]))} spend={facts.spend} stripeHref={stripeHref} />

      <FigureStrip
        label="Abonnements, à l'instant"
        figures={[
          { key: "mrr", label: "MRR", value: na(money(subs.mrr)), detail: paymentsDown ? "paiements illisibles" : `${subs.subscribers} abonné${subs.subscribers > 1 ? "s" : ""}`, muted: paymentsDown, source: `${PAYMENTS_SRC}. Somme des montants mensuels des abonnements couverts maintenant : chaque facture payée (hors taxes, remboursements déduits) couvre son mois, ou son année ramenée au mois.` },
          { key: "arr", label: "ARR", value: na(money(subs.arr)), detail: "MRR × 12", muted: paymentsDown, source: `${PAYMENTS_SRC}. MRR actuel multiplié par 12 : ce que les abonnements en cours rapportent sur un an s'ils ne bougent pas.` },
          { key: "arpu", label: "ARPU", value: subs.arpu === null ? "—" : na(money(subs.arpu)), detail: "MRR par abonné", muted: subs.arpu === null || paymentsDown, source: `${PAYMENTS_SRC}. MRR actuel divisé par le nombre d'abonnés couverts maintenant. Les packs n'y entrent pas (voir « Packs et abonnements »).` },
          { key: "subs", label: "Abonnés", value: na(f.number(subs.subscribers, 0)), detail: "couverts maintenant", muted: paymentsDown, source: `${PAYMENTS_SRC}. Comptes clients dont une facture d'abonnement payée couvre l'instant présent.` },
          { key: "churn", label: "Perte mensuelle", value: churnText, detail: churnDetail, muted: subs.churn.rate === null || paymentsDown, source: `${PAYMENTS_SRC}. Abonnés perdus (MRR passé à 0) divisés par les abonnés en début de mois, cumulés sur les 3 derniers mois de 30 jours. Publié à partir de ${CHURN_MIN_BASE} abonnés-mois (5 abonnés en moyenne).` },
          { key: "ltv", label: "LTV", value: subs.ltv === null ? "—" : na(money(subs.ltv)), detail: ltvDetail, muted: subs.ltv === null || paymentsDown, source: `${PAYMENTS_SRC}. Valeur d'un abonné sur sa durée de vie : ARPU divisé par le taux de perte mensuel. Rien tant que le taux n'est pas publiable ou qu'aucune perte n'a été observée (la valeur serait infinie).` },
        ]}
      />

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_22rem]">
        <Panel
          id="mouvements"
          title="Mouvements du MRR"
          source={`${PAYMENTS_SRC}. Pour chaque tranche, l'écart de MRR de chaque compte entre le début et la fin, rangé dans une seule case : nouveau (aucune facture avant), réactivation (après une interruption), hausse, baisse, perte (MRR revenu à 0). Le trait blanc est le solde de la tranche.`}
          aside={paymentsDown ? undefined : <span className="font-data text-[0.8rem] text-ink-2">{signed(moves.net)} sur la période</span>}
        >
          {paymentsDown ? <Unreadable source="paiements" /> : (
            <StackedBars
              title={`Mouvements du MRR, ${period.bucket === "hour" ? "par heure" : period.bucket === "week" ? "par semaine" : "par jour"}`}
              series={MOVEMENT_SERIES}
              buckets={buckets}
              ticks={ticks}
              partialLast={last !== undefined && bucketEnd(last, period.bucket) > facts.now}
              netLabel="Solde"
            />
          )}
        </Panel>
        <Panel id="pont" title="Du début à la fin de la période" source={`${PAYMENTS_SRC}. MRR au début de la première tranche, la somme de chaque famille de mouvements sur toutes les tranches (un compte venu puis reparti compte dans les deux), MRR à la fin. Chaque ligne est arrondie au centime : la somme peut s'écarter d'un centime.`}>
          {paymentsDown ? <Unreadable source="paiements" /> : (
            <Bridge start={mrrAtIndexed(facts.mrr, bridgeFrom)} end={mrrAtIndexed(facts.mrr, period.end)} moves={moves} startLabel={f.date(bridgeFrom + 1, "short")} endLabel={f.date(period.end, "short")} />
          )}
        </Panel>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Panel
          id="brut-net"
          title="Du brut au net"
          source={`${PAYMENTS_SRC}. Paiements encaissés sur la période (comptes clients), en dollars : brut facturé, moins le remboursé et le contesté, moins la TVA de ce qui est gardé, moins les frais Stripe (Billing et litiges compris). La dernière ligne est l'encaissé net du cockpit ; chaque ligne est arrondie au centime.`}
          aside={breakdownPrev && !paymentsDown ? <DeltaBadge delta={formatDelta("money", breakdown.netUsd, breakdownPrev.netUsd)} previous={money(breakdownPrev.netUsd)} quiet={!breakdown.netUsd && !breakdownPrev.netUsd} /> : undefined}
        >
          {paymentsDown ? <Unreadable source="paiements" /> : <GrossToNet b={breakdown} />}
        </Panel>
        <Panel id="packs" title="Packs et abonnements" source={`${PAYMENTS_SRC}. Encaissé net de la période par nature de paiement : packs de crédits (paiement unique) et factures d'abonnement.`}>
          {paymentsDown ? <Unreadable source="paiements" /> : <KindSplit b={breakdown} />}
        </Panel>
      </div>

      <Panel id="prevision" title="Prévision à 3 mois" source={`Projection, pas une mesure. ${PAYMENTS_SRC}. Les hypothèses sont écrites à côté du tableau et rien d'autre n'entre dans le calcul.`}>
        {paymentsDown ? <Unreadable source="paiements" /> : <ForecastTable fc={fc} now={facts.now} />}
      </Panel>

      <h2 className="mt-2 text-lg font-semibold tracking-tight text-ink-1">Économie unitaire</h2>

      <div className="grid gap-6 xl:grid-cols-[22rem_minmax(0,1fr)]">
        <Panel id="plafond" title="Plafond IA du mois" source={`${USAGE_SRC} du mois calendaire UTC, tous comptes confondus (propriétaire et tests compris) : exactement la somme que le plafond SPEND_CAP_USD (variable de Railway) compare. Projection : la dépense au rythme des jours écoulés.`}>
          {spendDown ? <Unreadable source="dépense IA du mois" /> : <CapGauge month={month} capUsd={facts.spend.capUsd} />}
        </Panel>
        <Panel
          id="formules"
          title="Marge par formule"
          source={`${PAYMENTS_SRC} ; ${USAGE_SRC} par heure. Encaissé net et coût du modèle sur la même fenêtre que la période, par formule ACTUELLE du compte (l'historique des formules n'est pas gardé) : Pro mensuel ou annuel, pack (a acheté un pack, sans abonnement), abonnement terminé (a été abonné, plus de formule active), gratuit (n'a jamais payé).`}
          aside={planPrev && !paymentsDown && !usageDown ? (
            <span className="inline-flex items-center gap-2 text-[0.75rem] text-ink-3">marge <DeltaBadge delta={formatDelta("money", planNow.marginUsd, planPrev.marginUsd)} previous={signed(planPrev.marginUsd)} quiet={!planNow.marginUsd && !planPrev.marginUsd} /></span>
          ) : undefined}
        >
          {paymentsDown || usageDown ? <Unreadable source={paymentsDown ? "paiements" : "coûts du modèle"} /> : <PlanTable plans={plans} />}
        </Panel>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Panel id="par-modele" title="Coût par modèle" source={`${USAGE_SRC} (jetons × tarif du modèle, estimé à l'appel) des comptes clients, ${costDays}.`}>
          {usageDown ? <Unreadable source="coûts du modèle" /> : <CostBars rows={costs.byModel} total={costs.total} aside={allCost - costs.total} perAccount={{ usd: costs.perAccount, accounts: costs.accounts }} />}
        </Panel>
        <Panel id="par-type" title="Coût par type de génération" source={`${USAGE_SRC}, rangé par le job qui a lancé l'appel (préfixe de llm_usage.call_site : exam, qcm, drill…) ; « hors job » = appel direct (recherche, assistant). ${costDays}.`}>
          {usageDown ? <Unreadable source="coûts du modèle" /> : <CostBars rows={costs.byType} total={costs.total} />}
        </Panel>
      </div>

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
        <Panel id="par-compte" title="Coût par compte" source={`${USAGE_SRC} de chaque compte client, ${costDays}. Les huit plus gros consommateurs ; le reste est sommé dessous.`}>
          {usageDown ? <Unreadable source="coûts du modèle" /> : <CostBars rows={costs.byAccount} total={costs.total} label={(id) => emailOf.get(id) ?? id} href={(id) => (emailOf.has(id) ? accountHref(id) : null)} />}
        </Panel>
        <Panel id="comptes" title="Comptes les moins rentables" source={`${PAYMENTS_SRC} ; ${USAGE_SRC}. Depuis l'inscription : encaissé net total moins coût total du modèle, par compte client. « En perte » = a payé et coûte plus que son encaissé net (la règle : un compte reste en bénéfice) ; ceux-là passent en tête. Un gratuit qui consomme son offre n'est pas en perte : son coût relève du plafond de l'offre gratuite.`}>
          {paymentsDown || usageDown ? <Unreadable source={paymentsDown ? "paiements" : "coûts du modèle"} /> : <AccountsTable accounts={accounts} now={facts.now} />}
        </Panel>
      </div>
    </div>
  );
}
