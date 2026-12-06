// i18n-allow-file: console interne du seul propriétaire (404 pour tout autre compte), en français
/**
 * Sections de la page Revenus et coûts : composants serveur, chaînes formatées ici. Les barres
 * horizontales sont des proportions simples (pas d'axe) ; chaque valeur est écrite à côté.
 */
import { TriangleAlert } from "lucide-react";
import Link from "next/link";
import type { StackSeries } from "@/components/admin/charts/StackedBars";
import type { AccountEconomics, MonthProjection, PlanMargin, Share } from "@/lib/admin/economics";
import type { MovementKind, Movements } from "@/lib/admin/movements";
import { BUCKET_LABELS } from "@/lib/admin/labels";
import { f, formatValue } from "@/lib/admin/present";
import { round2 } from "@/lib/admin/revenue";
import type { Forecast, RevenueBreakdown } from "@/lib/admin/revenue-report";
import { cn } from "@/lib/ux/cn";

export const money = (v: number) => formatValue("money", v);
/** Montant signé, vrai signe moins : « +30,00 $ », « −20,00 $ », « 0,00 $ ». */
export const signed = (v: number) => `${v > 0 ? "+" : v < 0 ? "−" : ""}${formatValue("money", Math.abs(v))}`;
/** Fiche d'un compte dans la console. */
export const accountHref = (id: string) => `/admin/comptes/${encodeURIComponent(id)}`;
const pct = (v: number) => `${f.number(v * 100, v > 0 && v < 0.1 ? 1 : 0)} %`;

const MOVEMENT_LABEL: Record<MovementKind, string> = { new: "Nouveaux", reactivation: "Réactivations", expansion: "Hausses", contraction: "Baisses", churn: "Pertes" };
export const MOVEMENT_SERIES: StackSeries[] = (["new", "reactivation", "expansion", "contraction", "churn"] as const).map((k) => ({
  key: k, label: MOVEMENT_LABEL[k], color: `var(--color-mv-${k})`,
}));

/** Lecture en échec : pas de zéro trompeur à la place du chiffre (le bandeau dit laquelle). */
export function Unreadable({ source }: { source: string }) {
  return <p className="py-6 text-center text-[0.85rem] text-ink-3">Lecture impossible : {source}. Pas de chiffre plutôt qu&apos;un faux zéro.</p>;
}

/** Pont du MRR : début, chaque famille (compte et montant, barre proportionnelle), fin. */
export function Bridge({ start, end, moves, startLabel, endLabel }: { start: number; end: number; moves: Movements; startLabel: string; endLabel: string }) {
  const max = Math.max(start, end, ...MOVEMENT_SERIES.map((s) => Math.abs(moves[s.key as MovementKind])), 1);
  const row = (key: string, label: string, value: string, width: number, color: string | null, count?: number) => (
    <li key={key} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 py-1.5">
      <span className="flex min-w-0 items-center gap-2 text-[0.8rem] text-ink-2">
        {color && <span aria-hidden="true" className="size-2.5 shrink-0 rounded-[2px]" style={{ background: color }} />}
        <span className="truncate">{label}</span>
        {count !== undefined && count > 0 && <span className="font-data text-ink-4">{count}</span>}
      </span>
      <span className="font-data text-[0.8rem] text-ink-1">{value}</span>
      <span aria-hidden="true" className="col-span-2 h-1.5 rounded-full bg-surface-3">
        <span className="block h-full rounded-full" style={{ width: `${Math.max(width > 0 ? 2 : 0, (width / max) * 100)}%`, background: color ?? "var(--color-ink-3)" }} />
      </span>
    </li>
  );
  return (
    <ul className="divide-y divide-line">
      {row("start", `MRR au ${startLabel}`, money(start), start, null)}
      {MOVEMENT_SERIES.map((s) => {
        const k = s.key as MovementKind;
        return row(k, s.label, signed(moves[k]), Math.abs(moves[k]), s.color, moves.counts[k]);
      })}
      {row("end", `MRR au ${endLabel}`, money(end), end, null)}
    </ul>
  );
}

/** Cascade brut → net : chaque déduction part du total courant et recule vers la gauche. */
export function GrossToNet({ b }: { b: RevenueBreakdown }) {
  if (b.count === 0) return <p className="py-6 text-center text-[0.85rem] text-ink-3">Aucun paiement sur cette période.</p>;
  const base = Math.max(b.grossUsd, 0.01);
  const steps: Array<{ label: string; v: number; kind: "total" | "minus" }> = [
    { label: "Brut facturé", v: b.grossUsd, kind: "total" },
    { label: "Remboursé et contesté", v: b.refundedUsd, kind: "minus" },
    { label: "TVA", v: b.taxUsd, kind: "minus" },
    { label: "Frais Stripe", v: b.feeUsd, kind: "minus" },
    { label: "Encaissé net", v: b.netUsd, kind: "total" },
  ];
  let running = b.grossUsd;
  return (
    <ul className="flex flex-col gap-2.5">
      {steps.map((s) => {
        const left = s.kind === "total" ? 0 : Math.max(0, running - s.v);
        const width = Math.max(0, s.kind === "total" ? s.v : Math.min(s.v, running));
        if (s.kind === "minus") running -= s.v;
        return (
          <li key={s.label} className="grid grid-cols-[12rem_minmax(0,1fr)_6.5rem] items-center gap-3 text-[0.8rem] max-sm:grid-cols-[minmax(0,1fr)_6rem]">
            <span className={s.kind === "total" ? "text-ink-1" : "text-ink-3"}>{s.kind === "minus" ? `− ${s.label}` : s.label}</span>
            <span aria-hidden="true" className="relative h-3 rounded-[3px] max-sm:hidden">
              <span
                className={cn("absolute inset-y-0 rounded-[3px]", s.kind === "total" ? "bg-accent" : "bg-ink-4/60")}
                style={{ left: `${(left / base) * 100}%`, width: `${Math.max(width > 0 ? 0.6 : 0, (width / base) * 100)}%` }}
              />
            </span>
            <span className={cn("text-right font-data", s.kind === "total" ? "font-semibold text-ink-1" : "text-ink-2")}>{s.kind === "minus" && s.v > 0 ? `−${money(s.v)}` : money(s.v)}</span>
          </li>
        );
      })}
      <li className="text-[0.75rem] text-ink-4">{b.count} paiement{b.count > 1 ? "s" : ""} sur la période.</li>
    </ul>
  );
}

/** Part des packs et des abonnements dans l'encaissé net : une barre à 100 %, étiquettes directes. */
export function KindSplit({ b }: { b: RevenueBreakdown }) {
  const { pack, subscription } = b.byKind;
  const total = Math.max(0, pack.netUsd) + Math.max(0, subscription.netUsd);
  if (b.count === 0) return <p className="py-6 text-center text-[0.85rem] text-ink-3">Aucun paiement sur cette période.</p>;
  const share = (v: number) => (total > 0 ? Math.max(0, v) / total : 0);
  const rows = [
    { key: "subscription", label: "Abonnements", t: subscription, cls: "bg-accent" },
    { key: "pack", label: "Packs de crédits", t: pack, cls: "bg-ink-3" },
  ];
  return (
    <div className="flex flex-col gap-4">
      <div aria-hidden="true" className="flex h-3 gap-0.5 overflow-hidden rounded-[3px] bg-surface-3">
        {rows.map((r) => share(r.t.netUsd) > 0 && <span key={r.key} className={r.cls} style={{ width: `${share(r.t.netUsd) * 100}%` }} />)}
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[26rem] text-[0.8rem] [&_td]:whitespace-nowrap">
          <thead className="text-left text-ink-4">
            <tr>
              <th scope="col" className="pb-1.5 font-normal">Nature</th>
              <th scope="col" className="pb-1.5 text-right font-normal">Paiements</th>
              <th scope="col" className="pb-1.5 text-right font-normal">Brut</th>
              <th scope="col" className="pb-1.5 text-right font-normal">Net</th>
              <th scope="col" className="pb-1.5 text-right font-normal">Part</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line font-data">
            {rows.map((r) => (
              <tr key={r.key}>
                <th scope="row" className="py-1.5 text-left font-sans font-normal text-ink-2">
                  <span className="inline-flex items-center gap-2"><span aria-hidden="true" className={cn("size-2.5 rounded-[2px]", r.cls)} />{r.label}</span>
                </th>
                <td className="py-1.5 text-right text-ink-2">{r.t.count}</td>
                <td className="py-1.5 text-right text-ink-2">{money(r.t.grossUsd)}</td>
                <td className="py-1.5 text-right text-ink-1">{money(r.t.netUsd)}</td>
                <td className="py-1.5 text-right text-ink-3">{total > 0 ? pct(share(r.t.netUsd)) : "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** Prévision : trois mois, puis les hypothèses en clair (rien d'autre n'entre dans le calcul). */
export function ForecastTable({ fc, now }: { fc: Forecast; now: number }) {
  const gain = `${signed(fc.monthlyGain)} par mois`;
  return (
    <div className="grid gap-x-8 gap-y-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      <div className="overflow-x-auto">
        <table className="w-full min-w-[26rem] text-[0.8rem] [&_td]:whitespace-nowrap">
          <thead className="text-left text-ink-4">
            <tr>
              <th scope="col" className="pb-1.5 font-normal">Mois</th>
              <th scope="col" className="pb-1.5 text-right font-normal">MRR</th>
              <th scope="col" className="pb-1.5 text-right font-normal">Packs</th>
              <th scope="col" className="pb-1.5 text-right font-normal">Total du mois <span className="font-normal">(HT)</span></th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line font-data">
            <tr>
              <th scope="row" className="py-1.5 text-left font-sans font-normal text-ink-3">Aujourd&apos;hui ({f.date(now, "short")})</th>
              <td className="py-1.5 text-right text-ink-3">{money(fc.mrrNow)}</td>
              <td className="py-1.5 text-right text-ink-4">—</td>
              <td className="py-1.5 text-right text-ink-4">—</td>
            </tr>
            {fc.months.map((m) => (
              <tr key={m.offset}>
                <th scope="row" className="py-1.5 text-left font-sans font-normal text-ink-2">Dans {m.offset} mois <span className="text-ink-4">({f.date(m.at, "month")})</span></th>
                <td className="py-1.5 text-right text-ink-1">{money(m.mrr)}</td>
                <td className="py-1.5 text-right text-ink-2">{money(m.packs)}</td>
                <td className="py-1.5 text-right font-semibold text-ink-1">{money(m.total)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="text-[0.8rem] leading-relaxed text-ink-3">
        <p className="mb-1.5 text-ink-2">Hypothèses</p>
        <ul className="flex list-disc flex-col gap-1 pl-4 marker:text-ink-4">
          <li>
            {fc.history > 0
              ? <>MRR : gain net moyen des {fc.history} dernier{fc.history > 1 ? "s" : ""} mois ({gain}), prolongé en ligne droite depuis le MRR actuel, jamais sous zéro.</>
              : <>MRR : moins d&apos;un mois de ventes à des clients, donc tenu constant.</>}
          </li>
          <li>{fc.packDays > 0 ? <>Packs : moyenne des {fc.packDays} derniers jours ({money(fc.packsPerMonth)} par mois de 30 jours){fc.packDays < 90 ? ", depuis la première vente" : ""}.</> : <>Packs : aucune vente, comptés à 0.</>}</li>
          <li>Montants hors taxes, avant frais Stripe : la même base pour le MRR et les packs.</li>
          <li>Ni saisonnalité (examens, vacances), ni changement de prix, ni perte au-delà de la tendance observée.</li>
        </ul>
      </div>
    </div>
  );
}

/** Jauge du plafond : dépense du mois, projection de fin de mois, repère du plafond. */
export function CapGauge({ month, capUsd }: { month: MonthProjection; capUsd: number | null }) {
  const scale = Math.max(capUsd ?? 0, month.projectedUsd ?? 0, month.monthUsd, 1) * 1.05;
  const over = capUsd !== null && month.projectedUsd !== null && month.projectedUsd > capUsd;
  const at = (v: number) => `${Math.min(100, (v / scale) * 100)}%`;
  return (
    <div className="flex flex-col gap-3">
      <p className="font-data text-[1.45rem] leading-tight font-semibold tracking-tight text-ink-1">
        {money(month.monthUsd)}
        <span className="ml-1.5 text-[0.85rem] font-normal text-ink-3">{capUsd !== null ? `sur ${money(capUsd)}` : "aucun plafond"}</span>
      </p>
      <div aria-hidden="true" className="relative mt-1 h-3 rounded-[3px] bg-surface-3">
        {month.projectedUsd !== null && <span className="absolute inset-y-0 left-0 rounded-[3px] bg-accent/35" style={{ width: at(month.projectedUsd) }} />}
        <span className="absolute inset-y-0 left-0 rounded-[3px] bg-accent" style={{ width: at(month.monthUsd) }} />
        {capUsd !== null && <span className="absolute -inset-y-1 w-0.5 rounded-full bg-ink-1" style={{ left: at(capUsd) }} />}
      </div>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-[0.78rem]">
        <dt className="text-ink-3">Projection fin de mois</dt>
        <dd className={cn("text-right font-data", over ? "text-danger-hi" : "text-ink-1")}>
          {month.projectedUsd === null ? "—" : <>{over && <TriangleAlert className="mr-1 inline size-3.5 align-[-2px]" aria-label="au-dessus du plafond" />}{money(month.projectedUsd)}</>}
        </dd>
        <dt className="text-ink-3">Jours écoulés</dt>
        <dd className="text-right font-data text-ink-2">{f.number(month.elapsedDays, 1)} / {month.daysInMonth}</dd>
        <dt className="text-ink-3">Plafond</dt>
        <dd className="text-right font-data text-ink-2">{capUsd !== null ? money(capUsd) : "SPEND_CAP_USD absent"}</dd>
      </dl>
      <p className="text-[0.72rem] text-ink-4">Barre pleine : dépensé. Barre claire : projection. Trait : plafond.</p>
    </div>
  );
}

/** Liste à barres d'une répartition du coût (part du total, montant, appels). */
export function CostBars({ rows, total, aside, perAccount, label = (k) => k, href }: {
  rows: Share[]; total: number; aside?: number; perAccount?: { usd: number | null; accounts: number }; label?: (key: string) => string;
  /** Lien de chaque ligne (fiche du compte), absent pour « autre » ou un modèle. */
  href?: (key: string) => string | null;
}) {
  if (rows.length === 0) return <p className="py-6 text-center text-[0.85rem] text-ink-3">Aucun appel au modèle sur cette période.</p>;
  const max = Math.max(...rows.map((r) => r.usd), 0.01);
  return (
    <div className="flex flex-col gap-3">
      <ul className="flex flex-col gap-2.5">
        {rows.slice(0, 8).map((r) => (
          <li key={r.key} className="flex flex-col gap-1">
            <div className="flex items-baseline justify-between gap-3 text-[0.8rem]">
              {href?.(r.key)
                ? <Link href={href(r.key)!} className="admin-link min-w-0 truncate font-data text-ink-2" title={label(r.key)}>{label(r.key)}</Link>
                : <span className="min-w-0 truncate font-data text-ink-2" title={label(r.key)}>{label(r.key)}</span>}
              <span className="shrink-0 font-data text-ink-1">{money(r.usd)} <span className="text-ink-4">· {pct(r.share)} · {f.number(r.calls, 0)} appel{r.calls > 1 ? "s" : ""}</span></span>
            </div>
            <span aria-hidden="true" className="h-1.5 rounded-full bg-surface-3">
              <span className="block h-full rounded-full bg-accent" style={{ width: `${Math.max(1.5, (r.usd / max) * 100)}%` }} />
            </span>
          </li>
        ))}
      </ul>
      {rows.length > 8 && <p className="text-[0.72rem] text-ink-4">{rows.length - 8} autre{rows.length - 8 > 1 ? "s" : ""} : {money(rows.slice(8).reduce((s, r) => s + r.usd, 0))}</p>}
      <p className="flex justify-between border-t border-line pt-2 text-[0.78rem] text-ink-3">
        <span>Total clients</span><span className="font-data text-ink-1">{money(total)}</span>
      </p>
      {perAccount && perAccount.usd !== null && (
        <p className="-mt-2 flex justify-between text-[0.75rem] text-ink-3">
          <span>Par compte client qui a consommé ({perAccount.accounts})</span><span className="font-data text-ink-2">{money(perAccount.usd)}</span>
        </p>
      )}
      {aside !== undefined && aside > 0.005 && (
        <p className="-mt-2 flex justify-between text-[0.75rem] text-ink-4">
          <span>Hors clients (propriétaire, tests, outil gratuit)</span><span className="font-data">{money(aside)}</span>
        </p>
      )}
    </div>
  );
}

const PLAN_LABEL = BUCKET_LABELS;

/** Somme des formules : la marge de la période, sur la même fenêtre pour l'encaissé et le coût. */
export function planTotal(plans: PlanMargin[]) {
  const sum = (k: "accounts" | "revenueUsd" | "costUsd") => plans.reduce((s, p) => s + p[k], 0);
  const revenueUsd = sum("revenueUsd");
  const costUsd = sum("costUsd");
  return { accounts: sum("accounts"), revenueUsd: round2(revenueUsd), costUsd: round2(costUsd), marginUsd: round2(revenueUsd - costUsd) };
}

export function PlanTable({ plans }: { plans: PlanMargin[] }) {
  const total = planTotal(plans);
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[26rem] text-[0.8rem] [&_td]:whitespace-nowrap">
        <thead className="text-left text-ink-4">
          <tr>
            <th scope="col" className="pb-1.5 font-normal">Formule</th>
            <th scope="col" className="pb-1.5 text-right font-normal">Comptes</th>
            <th scope="col" className="pb-1.5 text-right font-normal">Encaissé</th>
            <th scope="col" className="pb-1.5 text-right font-normal">Coût IA</th>
            <th scope="col" className="pb-1.5 text-right font-normal">Marge</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line font-data">
          {plans.map((p) => (
            <tr key={p.plan}>
              <th scope="row" className="py-1.5 text-left font-sans font-normal text-ink-2">{PLAN_LABEL[p.plan]}</th>
              <td className="py-1.5 text-right text-ink-2">{p.accounts}</td>
              <td className="py-1.5 text-right text-ink-2">{money(p.revenueUsd)}</td>
              <td className="py-1.5 text-right text-ink-2">{money(p.costUsd)}</td>
              <td className={cn("py-1.5 text-right", p.marginUsd < 0 ? "text-danger-hi" : "text-ink-1")}>{signed(p.marginUsd)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot className="border-t border-line-strong font-data">
          <tr>
            <th scope="row" className="pt-2 text-left font-sans font-medium text-ink-1">Total</th>
            <td className="pt-2 text-right text-ink-1">{total.accounts}</td>
            <td className="pt-2 text-right text-ink-1">{money(total.revenueUsd)}</td>
            <td className="pt-2 text-right text-ink-1">{money(total.costUsd)}</td>
            <td className={cn("pt-2 text-right font-semibold", total.marginUsd < 0 ? "text-danger-hi" : "text-ink-1")}>{signed(total.marginUsd)}</td>
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

export function AccountsTable({ accounts, now }: { accounts: AccountEconomics[]; now: number }) {
  if (accounts.length === 0) return <p className="py-6 text-center text-[0.85rem] text-ink-3">Aucun compte client n&apos;a encore payé ni consommé.</p>;
  const losing = accounts.filter((a) => a.losing).length;
  const ago = (t: number | null) => {
    if (t === null) return "—";
    const d = Math.floor((now - t) / 86_400_000);
    return d <= 0 ? "aujourd'hui" : d === 1 ? "hier" : `il y a ${d} j`;
  };
  return (
    <div className="flex flex-col gap-2">
      <p className={cn("flex items-center gap-1.5 text-[0.78rem]", losing ? "text-danger-hi" : "text-ink-3")}>
        {losing > 0 && <TriangleAlert className="size-3.5" aria-hidden="true" />}
        {losing > 0 ? `${losing} compte${losing > 1 ? "s" : ""} en perte : ${losing > 1 ? "ils ont" : "il a"} payé et coûte${losing > 1 ? "nt" : ""} plus que l'encaissé.` : "Aucun compte payant ne coûte plus qu'il ne rapporte."}
      </p>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[34rem] text-[0.8rem] [&_td]:whitespace-nowrap">
          <thead className="text-left text-ink-4">
            <tr>
              <th scope="col" className="pb-1.5 font-normal">Compte</th>
              <th scope="col" className="pb-1.5 font-normal">Formule</th>
              <th scope="col" className="pb-1.5 text-right font-normal">Encaissé</th>
              <th scope="col" className="pb-1.5 text-right font-normal">Coût IA</th>
              <th scope="col" className="pb-1.5 text-right font-normal">Marge</th>
              <th scope="col" className="pb-1.5 text-right font-normal">Dernier coût</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {accounts.slice(0, 10).map((a) => (
              <tr key={a.userId}>
                <th scope="row" className="max-w-[14rem] truncate py-1.5 text-left font-normal text-ink-2" title={a.email ?? a.userId}>
                  {a.losing && <TriangleAlert className="mr-1.5 inline size-3.5 align-[-2px] text-danger-hi" aria-label="en perte" />}
                  <Link href={accountHref(a.userId)} className="admin-link">{a.email ?? a.userId}</Link>
                </th>
                <td className="py-1.5 text-ink-3">{PLAN_LABEL[a.plan]}</td>
                <td className="py-1.5 text-right font-data text-ink-2">{money(a.collectedUsd)}</td>
                <td className="py-1.5 text-right font-data text-ink-2">{money(a.costUsd)}</td>
                <td className={cn("py-1.5 text-right font-data", a.losing ? "text-danger-hi" : a.marginUsd < 0 ? "text-ink-2" : "text-ink-1")}>{signed(a.marginUsd)}</td>
                <td className="py-1.5 text-right text-ink-4">{ago(a.lastCostAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {accounts.length > 10 && (
        <p className="text-[0.72rem] text-ink-4">
          {accounts.length - 10} autres comptes, plus rentables : <Link href="/admin/comptes?sort=margin&dir=asc" className="admin-link text-ink-3">table complète</Link>
        </p>
      )}
    </div>
  );
}
