// i18n-allow-file: console interne du seul propriétaire (404 pour tout autre compte), en français
import { ArrowLeft, Bot, CircleAlert, CreditCard, ExternalLink, FileText, Gift, KeyRound, Flag, Sparkles, UserPlus } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { FigureStrip, Panel } from "@/components/admin/Panel";
import { TimeChart, type ChartPoint } from "@/components/admin/charts/TimeChart";
import { readAccountDetail } from "@/lib/admin/account-detail";
import { accountIdParam, accountRows, accountsDown, accountSeries, timeline, type TimelineKind } from "@/lib/admin/accounts";
import { readAdminFacts } from "@/lib/admin/facts";
import { GRANT_MAX_CREDITS } from "@/lib/admin/grant";
import { BUCKET_LABELS, ledgerReasonLabel, METHOD_LABELS } from "@/lib/admin/labels";
import { accountLinks } from "@/lib/admin/links";
import { requireAdminPage } from "@/lib/admin/page-gate";
import { f, formatValue, niceTicks } from "@/lib/admin/present";
import { fromCenti } from "@/lib/billing/credits";
import { cn } from "@/lib/ux/cn";
import { log } from "@/lib/metrics";
import { money, signed, Unreadable } from "../../revenus/sections";
import { GrantCredits } from "./GrantCredits";

export const dynamic = "force-dynamic";
// Titre fixe : pas l'e-mail du compte dans un titre résolu avant la porte de la page.
export const metadata = { title: "Compte" };

const DAY = 86_400_000;
const TIMELINE_MAX = 120;
const SRC = "Postgres : stripe_payments (encaissé net, remboursements déduits), llm_usage.cost_usd (coût du modèle)";
const ICON: Record<TimelineKind, typeof Sparkles> = {
  generation: Sparkles, failure: CircleAlert, payment: CreditCard, offered: Gift, grant: KeyRound, report: Flag, course: FileText, signup: UserPlus,
};
const ICON_TONE: Partial<Record<TimelineKind, string>> = { payment: "text-accent", failure: "text-danger-hi", report: "text-warning" };
/** Sources de la frise : une illisible rend la frise partielle, et la page le dit. */
const TIMELINE_SOURCES = ["comptes", "cours créés", "assistants connectés", "paiements", "générations", "signalements", "jobs"];
const credits = (centi: number) => `${f.number(fromCenti(centi), Number.isInteger(fromCenti(centi)) ? 0 : 2)} cr.`;
const stamp = (s: string) => {
  const t = Date.parse(s.includes("T") ? s : `${s.replace(" ", "T")}Z`);
  return Number.isFinite(t) ? t : null;
};

export default async function ComptePage({ params }: { params: Promise<{ id: string }> }) {
  const owner = await requireAdminPage();
  const { id: raw } = await params;
  const id = accountIdParam(raw);
  const facts = await readAdminFacts();
  const row = accountRows(facts).find((r) => r.id === id);
  if (!row) notFound();
  // Lecture propre à la fiche (ledger, abonnement, journal) : en échec, ses panneaux le disent.
  const detail = await readAccountDetail(id).catch((e: unknown) => {
    log("warn", "admin.read_failed", { source: "fiche du compte", message: e instanceof Error ? e.message.slice(0, 160) : String(e) });
    return null;
  });
  const down = accountsDown(facts.unreadable);
  const moneyDown = down.money;
  const events = timeline(facts, id, detail?.audit ?? []);
  const timelineGaps = [...TIMELINE_SOURCES.filter((s) => facts.unreadable.includes(s)), ...(detail ? [] : ["journal de la console"])];
  const series = accountSeries(facts, id, facts.now);
  const links = accountLinks(id, detail?.customerId ?? null);
  const label = row.email ?? row.id;
  const headerFacts: React.ReactNode[] = [
    BUCKET_LABELS[row.plan],
    ...(row.internal ? [<span key="i" className="rounded border border-line px-1.5 text-[0.72rem]">{row.owner ? "propriétaire" : "interne"}</span>] : []),
    ...(row.mcp ? [<span key="m" className="inline-flex items-center gap-1"><Bot className="size-3.5" aria-hidden="true" />assistant connecté</span>] : []),
    METHOD_LABELS[row.method],
    ...(row.country ? [row.country] : []),
    `inscrit ${row.createdAt === null ? "à une date inconnue" : `le ${f.date(row.createdAt, "weekday")}${row.createdEstimated ? " (estimé : première trace)" : ""}`}`,
  ];

  const points: ChartPoint[] = series.points.map((p) => ({
    short: f.date(p.t, "short"),
    full: series.bucket === "week" ? `semaine du ${f.date(p.t, "weekday")}` : f.date(p.t, "weekday"),
    v: p.collectedUsd,
    vText: money(p.collectedUsd),
    p: p.costUsd,
    pText: money(p.costUsd),
    pFull: "coût IA",
  }));
  const ticks = niceTicks(series.points.flatMap((p) => [p.collectedUsd, p.costUsd])).map((v) => ({ v, text: formatValue("money", v, true) }));
  const balanceCenti = detail ? detail.ledgerCenti + (detail.subscriptionCenti ?? 0) : null;
  const ago = row.lastActiveAt === null ? "aucune trace" : (() => {
    const d = Math.floor((facts.now - row.lastActiveAt) / DAY);
    return d <= 0 ? "aujourd'hui" : d === 1 ? "hier" : `il y a ${d} j`;
  })();

  // Frise groupée par jour (heure de Zurich), plus récent en haut.
  const shown = events.slice(0, TIMELINE_MAX);
  const days: Array<{ day: string; items: typeof shown }> = [];
  for (const e of shown) {
    const day = f.date(e.at, "weekday");
    const last = days.at(-1);
    if (last && last.day === day) last.items.push(e);
    else days.push({ day, items: [e] });
  }

  return (
    <div className="flex flex-col gap-6">
      <div>
        <Link href="/admin/comptes" className="admin-link inline-flex items-center gap-1.5 text-[0.8rem] text-ink-3">
          <ArrowLeft className="size-3.5" aria-hidden="true" /> Comptes
        </Link>
      </div>

      <header className="flex flex-wrap items-start justify-between gap-x-6 gap-y-4">
        <div className="min-w-0">
          <h1 className="truncate text-2xl font-semibold tracking-tight text-ink-1" title={label}>{label}</h1>
          <p className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[0.8rem] text-ink-3">
            {headerFacts.map((node, i) => (
              <span key={i} className="inline-flex items-center gap-2">
                {i > 0 && <span aria-hidden="true" className="text-ink-4">·</span>}
                {node}
              </span>
            ))}
          </p>
          <p className="mt-1 font-data text-[0.72rem] text-ink-4 select-all">{row.id}</p>
        </div>
        <div className="flex flex-wrap items-start gap-3">
          {links.map((l) => (
            <a key={l.key} href={l.href} target="_blank" rel="noreferrer" className="inline-flex h-9 items-center gap-1.5 rounded-full border border-line px-3 text-[0.8rem] text-ink-2 transition-colors duration-150 hover:border-line-strong hover:text-ink-1">
              {l.label} <ExternalLink className="size-3.5" aria-hidden="true" />
            </a>
          ))}
          {id !== owner && <GrantCredits userId={id} label={label} max={GRANT_MAX_CREDITS} />}
        </div>
      </header>

      <FigureStrip
        label="Le compte depuis son inscription"
        figures={[
          { key: "collected", label: "Encaissé net", value: moneyDown ? "—" : money(row.collectedUsd), detail: row.collectedUsd > 0 ? "packs et abonnements" : "n'a jamais payé", muted: moneyDown, source: `${SRC}. Somme de ses paiements, nette des remboursements, litiges, TVA et frais Stripe.` },
          { key: "cost", label: "Coût IA", value: moneyDown ? "—" : money(row.costUsd), detail: "appels au modèle", muted: moneyDown, source: `${SRC}. Jetons consommés par ses générations et aides, au tarif du modèle, estimés à l'appel.` },
          { key: "margin", label: "Marge", value: row.marginUsd === null || moneyDown ? "—" : signed(row.marginUsd), detail: row.marginUsd === null ? "compte interne" : row.losing ? "en perte" : row.collectedUsd > 0 ? "en bénéfice" : "gratuit : offre plafonnée", muted: row.marginUsd === null || moneyDown, source: `${SRC}. Encaissé net moins coût IA. « En perte » seulement s'il a payé : un gratuit relève du plafond de l'offre gratuite.` },
          { key: "balance", label: "Crédits disponibles", value: balanceCenti === null ? "—" : credits(balanceCenti), muted: balanceCenti === null, detail: !detail ? "lecture impossible" : detail.subscriptionCenti !== null ? `dont ${credits(detail.subscriptionCenti)} d'abonnement` : `${credits(detail.offeredCenti)} offerts depuis l'inscription`, source: "Postgres : credit_transactions (solde du ledger : achetés et offerts, dépenses déduites) + subscriptions.remaining (reste du mois d'abonnement au dernier calcul, sans rouvrir la fenêtre). Lu sans rien écrire." },
          { key: "gens", label: "Générations", value: down.generations ? "—" : f.number(row.generations, 0), muted: down.generations, detail: `dernière trace : ${ago}`, source: "Postgres : gen_events (examens, QCM, exercices… hors aides). Dernière trace : génération, appel au modèle, session ou connexion." },
        ]}
      />

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_24rem]">
        <Panel
          id="cumul"
          title="Encaissé et coût cumulés"
          source={`${SRC}. Cumul ${series.bucket === "week" ? "par semaine" : "par jour UTC"} depuis l'inscription. Tant que le trait plein reste au-dessus des tirets, le compte rapporte plus qu'il ne coûte.`}
          aside={row.losing ? <span className="text-[0.78rem] text-danger-hi">en perte</span> : undefined}
        >
          {moneyDown ? <p className="py-10 text-center text-[0.85rem] text-ink-3">Paiements ou coûts illisibles : rien à tracer.</p>
            : row.collectedUsd === 0 && row.costUsd === 0 ? <p className="py-10 text-center text-[0.85rem] text-ink-3">Ni paiement ni appel au modèle pour l&apos;instant.</p>
            : (
              <TimeChart
                title={`Encaissé net et coût IA cumulés de ${label}`}
                points={points}
                ticks={ticks}
                mode="line"
                compare
                partialLast
                seriesLabel="Encaissé net cumulé"
                prevLabel="Coût IA cumulé"
                prevStrong
                height={240}
              />
            )}
        </Panel>

        <Panel id="credits" title="Crédits" source="Postgres : credit_transactions, les 30 dernières lignes. La raison est celle que le client lit dans son historique (les codes traduits, comme « Crédits offerts »).">
          {!detail ? <Unreadable source="crédits" /> : detail.ledger.length === 0 ? <p className="py-6 text-center text-[0.85rem] text-ink-3">Aucun mouvement de crédits.</p> : (
            <ul className="flex max-h-[19rem] flex-col divide-y divide-line overflow-y-auto pr-1 text-[0.8rem]">
              {detail.ledger.map((l, i) => {
                const t = stamp(l.at);
                return (
                  <li key={`${l.ref ?? "x"}-${i}`} className="flex items-baseline justify-between gap-3 py-1.5">
                    <span className="min-w-0">
                      <span className="block truncate text-ink-2" title={l.ref ?? undefined}>{ledgerReasonLabel(l.reason)}</span>
                      <span className="text-[0.7rem] text-ink-4">{t === null ? l.at : `${f.date(t, "short")} ${f.time(t)}`}</span>
                    </span>
                    <span className={cn("shrink-0 font-data", l.delta > 0 ? "text-ink-1" : "text-ink-3")}>{l.delta > 0 ? "+" : "−"}{credits(Math.abs(l.delta))}</span>
                  </li>
                );
              })}
            </ul>
          )}
        </Panel>
      </div>

      <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_24rem]">
        <Panel id="frise" title="Frise" source="Postgres : users (inscription), courses, oauth_grants (assistant connecté), stripe_payments (avec la part remboursée), gen_events (générations, canal web ou assistant), jobs en échec de chaque cours, question_reports, admin_audit (crédits offerts). Heure de Zurich, du plus récent au plus ancien.">
          {timelineGaps.length > 0 && (
            <p className="mb-3 flex items-center gap-2 text-[0.75rem] text-warning">
              <CircleAlert className="size-3.5 shrink-0" aria-hidden="true" />
              Frise partielle : {timelineGaps.join(", ")} illisible{timelineGaps.length > 1 ? "s" : ""}.
            </p>
          )}
          {events.length === 0 ? <p className="py-6 text-center text-[0.85rem] text-ink-3">{timelineGaps.length ? "Rien de daté parmi les sources lisibles." : "Rien de daté pour ce compte."}</p> : (
            <div className="flex flex-col gap-4">
              {days.map((d) => (
                <section key={d.day} aria-label={d.day}>
                  <h3 className="mb-1.5 text-[0.72rem] text-ink-4">{d.day}</h3>
                  <ol className="flex flex-col gap-1.5 border-l border-line pl-3">
                    {d.items.map((e, i) => {
                      const Icon = ICON[e.kind];
                      return (
                        <li key={`${e.kind}-${e.at}-${i}`} className="flex items-center gap-2 text-[0.8rem]">
                          <Icon className={cn("size-3.5 shrink-0", ICON_TONE[e.kind] ?? "text-ink-4")} aria-hidden="true" />
                          <span className="font-data text-[0.72rem] text-ink-4">{f.time(e.at)}</span>
                          <span className="min-w-0 truncate text-ink-2">{e.text}</span>
                          {e.detail && <span className="shrink-0 text-ink-4">{e.detail}</span>}
                        </li>
                      );
                    })}
                  </ol>
                </section>
              ))}
              {events.length > TIMELINE_MAX && <p className="text-[0.72rem] text-ink-4">{events.length - TIMELINE_MAX} événements plus anciens non montrés.</p>}
            </div>
          )}
        </Panel>

        <Panel id="journal" title="Journal de la console" source="Postgres : admin_audit. Chaque geste fait depuis la console sur ce compte, avec son motif. Effacé avec le compte.">
          {!detail ? <Unreadable source="journal de la console" /> : detail.audit.length === 0 ? <p className="py-6 text-center text-[0.85rem] text-ink-3">Aucun geste de la console sur ce compte.</p> : (
            <ul className="flex flex-col divide-y divide-line text-[0.8rem]">
              {detail.audit.map((a) => {
                const t = stamp(a.at);
                const n = Number(a.detail.credits);
                return (
                  <li key={a.id} className="flex flex-col gap-0.5 py-2">
                    <span className="flex items-center gap-1.5 text-ink-1">
                      <Gift className="size-3.5 text-ink-4" aria-hidden="true" />
                      {a.action === "grant_credits" ? `${f.number(n, 0)} crédit${n > 1 ? "s" : ""} offert${n > 1 ? "s" : ""}` : a.action}
                    </span>
                    {typeof a.detail.reason === "string" && <span className="text-ink-3">« {a.detail.reason} »</span>}
                    <span className="text-[0.7rem] text-ink-4">
                      {t === null ? a.at : `${f.date(t, "short")} ${f.time(t)}`} · {typeof a.detail.actorEmail === "string" ? a.detail.actorEmail : a.actorId}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </Panel>
      </div>
    </div>
  );
}
