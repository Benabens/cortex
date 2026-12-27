"use client";

import { useCallback, useEffect, useState } from "react";
import { actionOf, isRefundLine } from "@/lib/billing/ledger-action";
import { watchPageRestore } from "@/lib/ux/bfcache";
import { ExternalLink, RotateCw, WifiOff } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { StatusLine } from "@/components/ui/Notice";
import { Input, ProgressBar, Skeleton } from "@/components/ui/primitives";
import type { Standing } from "@/lib/billing/subscription-windows";
import { cn } from "@/lib/ux/cn";
import { useLocale, useTranslations } from "use-intl/react";
import { translator } from "@/lib/i18n/translate";
import { useFmt } from "@/lib/i18n/use-fmt";
import { fmt } from "@/lib/i18n/format";
import type { AccountPayment } from "@/lib/billing/invoices";
import { passWindow, validExamDate } from "@/lib/billing/pass-window";
import { body, checkBox, checkRow, defRow, figure, groupTitle, note, section, sectionFrame, sectionHint, sectionTitle, sectionWide, td, th } from "./section";

/**
 * ABONNEMENT & CRÉDITS — un seul écran pour comprendre son solde et payer :
 * les poches (abonnement du mois, crédits achetés, pass examens daté), la date de recharge,
 * les offres au prix lu dans Stripe, l'historique, et la porte vers le portail
 * Stripe. Pas de carte : des blocs à filets, une ligne par offre, les mouvements en tableau.
 * On n'encaisse pas sans CGV acceptées ni sans documents légaux publiés : le
 * serveur le refuse et l'interface le dit avant que l'utilisateur ne clique.
 */

type Offer = {
  plan: "pro_monthly" | "pro_yearly" | "credits_40" | "credits_10" | "pass_examens" | "methode_lifetime";
  kind: "subscription" | "pack" | "lifetime" | "pass";
  label: string;
  credits: number;
  interval: "month" | "year" | null;
  price: { amount: number; currency: string } | null;
};
type Tx = { delta: number; subAmount: number; passAmount?: number; reason: string; ref: string | null; created_at: string };
/** Un pass examens du compte (lib/billing/exam-pass, PassView). */
type PassInfo = {
  id: string; credits: number; remaining: number;
  startsAt: string; endsAt: string; lastDay: string; examDate: string | null;
  status: "upcoming" | "active" | "expired";
};
type Billing = {
  billing: boolean;
  purchase: { enabled: boolean; reason: string | null };
  legal: { terms: string | null; privacy: string | null; refund: string | null; notice: string | null };
  /** Version anglaise des documents (vitrine), si elle est connue. */
  legalEnglish?: string | null;
  /** Adresse de contact (lib/contact). */
  contact?: string;
  terms: {
    version: string; accepted: boolean; acceptedAt: string | null;
    /** accord exprès à l'exécution immédiate + perte du droit de rétractation (L221-28 13°) */
    withdrawalAccepted: boolean; withdrawalAcceptedAt: string | null;
  };
  balance: number | null;
  purchased: number | null;
  subscription: {
    status: string; live: boolean; plan: string | null; creditsThisMonth: number; monthlyCredits: number;
    periodEnd: string | null; nextRechargeAt: string | null; manageable: boolean;
    /** État lu par le serveur : en règle, paiement en cours, impayé, suspendu, terminé. */
    standing: Standing;
    cancelsAtPeriodEnd: boolean;
  } | null;
  costs: {
    exam: number; qcm: number; exercise: number; assist: number;
    /** Préparation d'un cours, et relecture du format de ses annales (lancée à la demande, le dépôt est gratuit). */
    prepare?: number; format?: number;
  };
  /** Limites quotidiennes appliquées au compte (null : levée). Import (D9) : plus haut sur Pro. */
  quotas?: { gen: number | null; assist: number | null; ingest?: number | null };
  /** Espace de stockage du compte, en Mo (null : pas de plafond). */
  storageQuotaMb?: number | null;
  transactions: Tx[];
  /** Paiements encaissés du compte (lib/billing/invoices), facture PDF de chacun à la demande. */
  payments?: AccountPayment[];
  offers: Offer[];
  /** La méthode achetée à vie (lib/billing/entitlements) : son offre ne se rachète pas. */
  methode?: boolean;
  /** Pass examens : crédits datés en cours, pass du compte, date d'examen proposée pour un nouveau pass. */
  pass?: { credits: number; passes: PassInfo[]; defaultExamDate: string | null } | null;
};

/** Instant courant au format de la base (UTC, « AAAA-MM-JJ HH:MM:SS »), pour la fenêtre du pass. */
const nowSql = () => new Date(Date.now()).toISOString().slice(0, 19).replace("T", " ");

/** Montant en français : « 14,90 € », « 149 € » (pas de décimales inutiles), « 9 € ». */
export const money = (amount: number, currency: string) => fmt("fr").price(amount, currency);

/**
 * Ce qui borne l'usage, dit au-dessus des offres : un cours coûte des crédits (sa
 * préparation, puis la relecture du format de ses annales), ses générations aussi, et le
 * compte a des limites par jour et un espace de stockage. Seules les limites citées ici sont
 * nommées : la phrase ne se donne pas pour une liste complète. Chaque offre dit ce qu'elle
 * ouvre en plus des crédits : le cloud pour les fichiers importés (lib/originals/policy,
 * Premium = abonnement en règle ou achat des 12 derniers mois), pas un nombre de cours.
 */
/** Chargement : pur, sans état — testable et réutilisable par le bouton « actualiser ». */
async function fetchBilling(): Promise<Billing> {
  const res = await fetch("/api/billing");
  if (!res.ok) throw new Error(`Erreur ${res.status}`);
  return (await res.json()) as Billing;
}

/** Retour de Stripe (?achat=ok|annule), lu côté client seulement. */
function retourFromLocation(): "ok" | "annule" | null {
  try {
    const v = new URLSearchParams(window.location.search).get("achat");
    return v === "ok" || v === "annule" ? v : null;
  } catch { return null; }
}

export function BillingPanel() {
  const t = useTranslations("account.billing");
  const [data, setData] = useState<Billing | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [retour, setRetour] = useState<"ok" | "annule" | null>(null);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const d = await fetchBilling();
        if (!alive) return;
        setData(d);
        setRetour(retourFromLocation());
      } catch (e) {
        if (alive) setError((e as Error).message);
      }
    })();
    return () => { alive = false; };
  }, []);

  const load = useCallback(async () => {
    try {
      setData(await fetchBilling());
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  // Retour depuis Stripe par « précédent » : la page est restaurée depuis le cache
  // avec son état, donc avec le verrou de redirection encore posé. On le lève et on
  // relit le solde, l'achat ayant pu aboutir (cf. lib/ux/bfcache).
  useEffect(() => watchPageRestore(() => {
    setBusy(null);
    setRetour(retourFromLocation());
    void load();
  }), [load]);

  const acceptTerms = async () => {
    if (!data) return;
    setBusy("terms");
    setActionError(null);
    try {
      const res = await fetch("/api/billing/terms", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ version: data.terms.version }) });
      if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `Erreur ${res.status}`);
      await load();
    } catch (e) {
      setActionError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const go = async (path: string, body: unknown, key: string) => {
    if (busy) return; // un seul départ vers Stripe à la fois (pas de double session)
    setBusy(key);
    setActionError(null);
    try {
      const res = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const d = (await res.json().catch(() => ({}))) as { url?: string; error?: string };
      if (!res.ok || !d.url) throw new Error(d.error ?? `Erreur ${res.status}`);
      window.location.assign(d.url);
    } catch (e) {
      setActionError((e as Error).message);
      setBusy(null);
    }
  };

  if (error) {
    return (
      <section id="credits" className={section} aria-labelledby="billing-title">
        <h2 id="billing-title" className={sectionTitle}>{t("title")}</h2>
        <div className="grid justify-items-start gap-2">
          <p className="flex items-center gap-2 text-[0.8125rem] font-medium leading-[1.4] text-ink-1">
            <WifiOff className="size-4 shrink-0 text-danger-hi" strokeWidth={1.75} aria-hidden="true" />
            {t("loadFailed")}
          </p>
          <p className={sectionHint}>{t("serverUnavailable")}</p>
          <Button variant="secondary" size="sm" onClick={load}><RotateCw className="size-3.5" strokeWidth={1.75} aria-hidden="true" />{t("retry")}</Button>
        </div>
      </section>
    );
  }
  if (!data) {
    return (
      <section id="credits" className={sectionFrame}>
        <div className="grid gap-3" role="status" aria-busy="true" aria-label={t("loading")}>
          <Skeleton className="h-4 w-44" />
          <Skeleton className="h-3.5 w-full max-w-[30rem]" />
          <Skeleton className="mt-3 h-7 w-36" />
          <Skeleton className="h-24 w-full" />
        </div>
      </section>
    );
  }
  return (
    <BillingView
      data={data}
      busy={busy}
      actionError={actionError}
      retour={retour}
      onRefresh={() => { void load(); }}
      onAcceptTerms={() => { void acceptTerms(); }}
      onCheckout={(plan, extra) => { void go("/api/billing/checkout", { plan, consent: true, ...extra }, plan); }}
      onPortal={() => { void go("/api/billing/portal", {}, "portal"); }}
    />
  );
}

export type BillingViewProps = {
  data: Billing;
  busy: string | null;
  actionError: string | null;
  retour: "ok" | "annule" | null;
  onRefresh: () => void;
  onAcceptTerms: () => void;
  /** `examDate` : la date d'examen choisie pour un pass (le serveur la revalide et la fige dans la session). */
  onCheckout: (plan: Offer["plan"], extra?: { examDate?: string }) => void;
  onPortal: () => void;
};

/** Rendu PUR de l'écran à partir des données — testé état par état sans navigateur. */
export function BillingView({ data, busy, actionError, retour, onRefresh, onAcceptTerms, onCheckout, onPortal }: BillingViewProps) {
  const [consents, setConsents] = useState<Record<string, boolean>>({});
  // Carte visée par l'ancre `#offre-<plan>` (liens des pages verrouillées) : on y défile et on la met en évidence.
  const [focusPlan, setFocusPlan] = useState<string | null>(null);
  useEffect(() => {
    const m = /^#offre-(\w+)$/.exec(window.location.hash);
    const el = m ? document.getElementById(`offre-${m[1]}`) : null;
    if (!m || !el) return;
    setFocusPlan(m[1]);
    el.scrollIntoView({ block: "center", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  }, []);
  // Date d'examen du pass : la prochaine du compte proposée, l'étudiant peut en taper une autre.
  const [examDate, setExamDate] = useState(data.pass?.defaultExamDate ?? "");
  const t = useTranslations("account.billing");
  const tr = t; // la ligne d'historique s'appelle `t` dans le tableau
  const ta = useTranslations("account.usage.history.action");
  const locale = useLocale();
  const frenchT = translator("fr");
  const f = useFmt();
  const credits = (n: number) => t("credits", { count: Math.abs(n), formatted: f.number(n) });
  const price = (p: Offer["price"], interval: Offer["interval"]) => p ? t(interval === "month" ? "monthlyPrice" : interval === "year" ? "yearlyPrice" : "price", { price: f.price(p.amount, p.currency) }) : t("priceUnavailable");
  const usageNote = () => {
    const { prepare, format } = data.costs;
    const cost = prepare != null && format != null ? t("usageCosts", { prepare, prepareFormatted: f.number(prepare), format, formatFormatted: f.number(format) }) : t("usageCostsUnknown");
    const gen = data.quotas?.gen;
    const assist = data.quotas?.assist;
    const ingest = data.quotas?.ingest;
    const daily = gen != null && assist != null ? t("dailyBoth", { gen, genFormatted: f.number(gen), assist, assistFormatted: f.number(assist) }) : gen != null ? t("dailyGen", { gen, genFormatted: f.number(gen) }) : assist != null ? t("dailyAssist", { assist, assistFormatted: f.number(assist) }) : null;
    const imports = ingest == null ? null : t("dailyImports", { ingest, ingestFormatted: f.number(ingest) });
    return [cost, daily, imports, data.storageQuotaMb == null ? null : t("storage", { value: f.number(data.storageQuotaMb) })].filter(Boolean).join(" ");
  };
  if (!data.billing) {
    return (
      <section id="credits" className={section} aria-labelledby="billing-title">
        <h2 id="billing-title" className={sectionTitle}>{t("title")}</h2>
        <p className={cn(body, "max-w-[46rem]")}>
          {t("disabled")}
        </p>
      </section>
    );
  }

  const sub = data.subscription;
  const standing: Standing = sub?.standing ?? "none";
  const subLive = standing === "live";
  // Tant que Stripe tient l'abonnement pour vivant (même impayé), on n'en propose pas un second.
  const hasSub = standing !== "none";
  // Pro en règle (comme lib/method/access) : la méthode est incluse, l'offre à vie n'a rien à vendre.
  const proIncludesMethode = standing === "live" || standing === "renewing";
  const canceling = subLive && !!sub?.cancelsAtPeriodEnd;
  const canBuy = data.purchase.enabled && data.terms.accepted;
  const legalOk = !!(data.legal.terms && data.legal.refund);
  // La case suit la décision de l'API (purchase.enabled) : en production sans
  // documents publiés l'achat est fermé côté serveur ; hors production
  // (staging), on peut accepter et acheter en test même sans liens.
  const canAccept = data.purchase.enabled;
  // Fenêtre du pass montrée AVANT le paiement, calculée comme le webhook (lib/billing/pass-window).
  // Champ vide = la date proposée (le serveur fait de même), sinon 42 jours dès le paiement.
  const now = nowSql();
  const chosenDate = examDate || data.pass?.defaultExamDate || "";
  const examDateInvalid = examDate !== "" && !validExamDate(examDate, now);
  const preview = passWindow({ examDate: chosenDate, purchasedAt: now });
  const hasPassTx = data.transactions.some((x) => (x.passAmount ?? 0) > 0);
  const passes = (data.pass?.passes ?? []).filter((p) => p.status !== "expired" && p.remaining > 0);

  return (
    <section id="credits" className={sectionWide} aria-labelledby="billing-title">
      <div className="grid gap-3.5">
        <div className="flex items-start justify-between gap-4">
          <div className="grid min-w-0 gap-1">
            <h2 id="billing-title" className={sectionTitle}>{t("title")}</h2>
            <p className={sectionHint}>
              {t("costSummary", { exam: data.costs.exam, examFormatted: f.number(data.costs.exam), qcm: data.costs.qcm, qcmFormatted: f.number(data.costs.qcm), exercise: data.costs.exercise, exerciseFormatted: f.number(data.costs.exercise), assist: data.costs.assist, assistFormatted: f.number(data.costs.assist) })}
            </p>
          </div>
          <Button variant="ghost" size="sm" className="shrink-0 pointer-coarse:min-w-11" onClick={onRefresh} aria-label={t("refresh")}>
            <RotateCw className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
          </Button>
        </div>

        {retour === "ok" && (
          <p role="status" className="rounded-sm border border-[color-mix(in_oklch,var(--color-accent-hi)_40%,transparent)] bg-[color-mix(in_oklch,var(--color-accent-hi)_10%,transparent)] px-3.5 py-2.5 text-[0.8125rem] leading-[1.5] text-ink-1">
            {t("paymentConfirmed")}
          </p>
        )}
        {retour === "annule" && (
          <p role="status" className="rounded-sm border border-line bg-card px-3.5 py-2.5 text-[0.8125rem] leading-[1.5] text-ink-2">
            {t("paymentCanceled")}
          </p>
        )}

        {/* ── Solde : deux poches ── */}
        <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-2 pt-1.5">
          <div className="grid gap-2">
            <p className="text-[0.8125rem] leading-[1.4] text-ink-3">{t("availableBalance")}</p>
            <p className="font-data text-[1.375rem] font-medium leading-none tracking-[-0.01em] text-ink-1 tabular">{credits(data.balance ?? 0)}</p>
          </div>
          {(data.balance ?? 0) < 0 && (
            <Badge tone="danger" size="xs">{t("negativeBalance")}</Badge>
          )}
        </div>
        <div>
        <dl className="text-[0.8125rem] leading-[1.5]">
          <div className={defRow}>
            <dt className="flex flex-wrap items-center gap-2 self-start text-ink-3">
              {t("subscription")}
              {standing === "live" && <Badge tone={canceling ? "warning" : "accent"} size="xs">{t(canceling ? "cancelScheduled" : "active")}</Badge>}
              {standing === "renewing" && <Badge tone="neutral" size="xs">{t("paymentPending")}</Badge>}
              {standing === "unpaid" && <Badge tone="danger" size="xs">{t("paymentFailed")}</Badge>}
              {standing === "suspended" && <Badge tone="warning" size="xs">{t("suspended")}</Badge>}
            </dt>
            <dd className="grid min-w-0 gap-1.5 text-ink-1">
              {sub && subLive && (
                <>
                  <p>
                    {t.rich("monthlyCredits", { current: f.number(sub.creditsThisMonth), total: f.number(sub.monthlyCredits), num: (chunks) => <span className={figure}>{chunks}</span> })}
                    {sub.nextRechargeAt && <span className="text-ink-3">{t("rechargesOn", { date: f.date(sub.nextRechargeAt) })}</span>}
                    {canceling && sub.periodEnd && <span className="text-ink-3">{t("endsOn", { date: f.date(sub.periodEnd) })}</span>}
                    {!canceling && !sub.nextRechargeAt && sub.periodEnd && <span className="text-ink-3">{t("until", { date: f.date(sub.periodEnd) })}</span>}
                  </p>
                  {/* La jauge redit la fraction écrite juste au-dessus : un décor, pas une donnée de plus. */}
                  <ProgressBar thin value={sub.creditsThisMonth / sub.monthlyCredits} className="max-w-[18rem]" />
                  <p className={note}>{t("nonRollover")}</p>
                  {canceling && (
                    <p className={note}>
                      {t("afterPremium")}
                    </p>
                  )}
                </>
              )}
              {standing === "renewing" && (
                <p className="text-ink-2">
                  {t("renewingHint")}
                </p>
              )}
              {standing === "unpaid" && (
                <p className="text-ink-2">
                  {t("unpaidHint")}
                </p>
              )}
              {standing === "suspended" && (
                <p className="text-ink-2">{t("suspendedHint")}</p>
              )}
              {standing === "none" && <p className="text-ink-3">{t("noSubscription")}</p>}
            </dd>
          </div>
          <div className={defRow}>
            <dt className="text-ink-3">{t("purchasedCredits")}</dt>
            <dd className="min-w-0 text-ink-1">
              {t.rich("permanentCredits", { count: Math.abs(data.purchased ?? 0), formatted: f.number(data.purchased ?? 0), num: (chunks) => <span className={figure}>{chunks}</span>, muted: (chunks) => <span className="text-ink-3">{chunks}</span> })}
            </dd>
          </div>
          {passes.length > 0 && (
            <div className={defRow}>
              <dt className="text-ink-3">{t("passPocket")}</dt>
              <dd className="grid min-w-0 gap-1.5 text-ink-1">
                {passes.map((p) => (
                  <p key={p.id}>
                    {p.status === "upcoming"
                      ? t("passUpcoming", { count: p.remaining, formatted: f.number(p.remaining), date: f.date(p.startsAt) })
                      : t.rich("passActive", { count: p.remaining, formatted: f.number(p.remaining), date: f.date(p.lastDay), num: (chunks) => <span className={figure}>{chunks}</span>, muted: (chunks) => <span className="text-ink-3">{chunks}</span> })}
                  </p>
                ))}
                <p className={note}>{t("passNote")}</p>
              </dd>
            </div>
          )}
        </dl>
        {sub?.manageable && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-line pt-3.5">
            <Button variant="secondary" size="sm" onClick={onPortal} loading={busy === "portal"}>
              {t("manageSubscription")} <ExternalLink className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
            </Button>
            <span className={cn(note, "min-w-0 flex-1 basis-[16rem]")}>{t("manageHint")}</span>
          </div>
        )}
        </div>
      </div>

      {/* ── Offres : une ligne par offre, le nom à gauche, le prix calé à droite ── */}
      <div className="grid gap-3">
        <div className="grid gap-1">
          <h3 className={groupTitle}>{t("topUp")}</h3>
          <p className={sectionHint}>{usageNote()}</p>
          {!data.purchase.enabled && (
            <p role="status" className="text-[0.8125rem] leading-[1.45] text-warning">{data.purchase.reason}</p>
          )}
        </div>
        <div>
        <ul>
          {data.offers.map((o) => {
            const isSub = o.kind === "subscription";
            const isLifetime = o.kind === "lifetime";
            const isPass = o.kind === "pass";
            const owned = isLifetime && !!data.methode;
            const included = isLifetime && !owned && proIncludesMethode;
            // Méthode déjà à soi (achetée ou incluse dans le Pro) : ni consentement ni bouton d'achat.
            const settled = owned || included;
            // `busy` couvre TOUTES les offres : pendant une redirection vers Stripe,
            // aucune autre ne doit pouvoir ouvrir une seconde session de paiement.
            const disabled = !canBuy || !consents[o.plan] || !!busy || (isSub && hasSub) || (isPass && examDateInvalid);
            return (
              <li key={o.plan} id={`offre-${o.plan}`} className={cn("grid scroll-mt-24 grid-cols-[minmax(0,1fr)_auto] gap-x-6 gap-y-2 border-t border-line py-4 transition-[background-color,box-shadow] duration-300", focusPlan === o.plan && "-mx-3 rounded-sm border-transparent bg-card px-3 ring-1 ring-accent-hi")}>
                <p className="min-w-0 text-[0.875rem] font-semibold leading-[1.35] text-ink-1">{t.has(`plans.${o.plan}`) ? t(`plans.${o.plan}`) : o.label}</p>
                <p className={cn("self-baseline text-right leading-[1.5]", o.price ? cn(figure, settled ? "text-ink-3" : "text-ink-1") : "text-[0.8125rem] text-ink-3")}>{price(o.price, o.interval)}</p>
                <div className="col-span-2 grid min-w-0 max-w-[44rem] content-start gap-1.5 sm:col-span-1">
                  <p className={body}>
                    {isSub ? t("subscriptionOffer", { count: o.credits, formatted: f.number(o.credits) })
                      : isLifetime ? t("lifetimeOffer")
                      : isPass ? t("passOffer", { count: o.credits, formatted: f.number(o.credits) })
                      : t("packOffer", { count: o.credits, formatted: f.number(o.credits) })}
                    {isSub && hasSub && <span>{t("alreadySubscribed")}</span>}
                    {owned && <span>{t("alreadyOwned")}</span>}
                    {included && <span>{t("includedInPro")}</span>}
                  </p>
                  {/* Conditions de reconduction, à côté du bouton et AVANT tout achat :
                      elles ne vivaient que dans le bloc « Gérer mon abonnement », invisible
                      pour un compte neuf (audit de pré-lancement). */}
                  {isSub && (
                    <p className={note}>
                      {t(o.interval === "year" ? "yearlyRenewal" : "monthlyRenewal")}
                    </p>
                  )}
                  {isPass && (
                    <div className="mt-1 grid gap-1.5">
                      <label htmlFor="pass-exam-date" className={note}>{t("passExamDate")}</label>
                      <Input id="pass-exam-date" type="date" className="max-w-[12rem]"
                        value={examDate} min={now.slice(0, 10)} disabled={!!busy} aria-describedby="pass-window" aria-invalid={examDateInvalid || undefined}
                        onChange={(e) => setExamDate(e.target.value)} />
                      <p id="pass-window" aria-live="polite" className={cn(note, examDateInvalid && "text-danger-hi")}>
                        {examDateInvalid ? t("passDateInvalid")
                          : preview.examDate ? t("passWindow", { start: f.date(preview.startsAt), end: f.date(preview.lastDay) })
                          : t("passWindowDefault", { end: f.date(preview.lastDay) })}
                      </p>
                    </div>
                  )}
                  {!settled && <label className={cn(checkRow, "mt-1 text-[0.75rem] leading-[1.5] text-ink-2")}>
                    <input type="checkbox" className={checkBox} checked={!!consents[o.plan]}
                      disabled={!data.purchase.enabled || !!busy || (isSub && hasSub)}
                      onChange={(e) => setConsents((current) => ({ ...current, [o.plan]: e.target.checked }))} />
                    <span>
                      {t(isSub ? "subscriptionConsent" : isLifetime ? "methodeConsent" : "packConsent")}
                      {/* Consentement juridique (L221-28 13°) : hors français, la version qui fait foi est montrée aussi. */}
                      {locale !== "fr" && (
                        <span className="mt-1 block text-ink-3">
                          {t("consentBinding")} <q lang="fr">{frenchT(isSub ? "account.billing.subscriptionConsent" : isLifetime ? "account.billing.methodeConsent" : "account.billing.packConsent")}</q>
                        </span>
                      )}
                    </span>
                  </label>}
                </div>
                {/* Un seul bouton plein par vue (la confirmation des conditions, plus bas) : les
                    offres portent toutes le même bouton, c'est le prix qui les distingue. */}
                <div className="col-span-2 flex justify-end sm:col-span-1 sm:items-start">
                  {!settled && <Button
                    variant="secondary"
                    size="sm"
                    disabled={disabled || !o.price}
                    loading={busy === o.plan}
                    onClick={() => onCheckout(o.plan, isPass && examDate ? { examDate } : undefined)}
                  >
                    {t(isSub ? "subscribe" : "buy")}
                  </Button>}
                </div>
              </li>
            );
          })}
        </ul>
        <div className="grid gap-2 border-t border-line pt-3.5 text-[0.8125rem] leading-[1.5]">
          {data.terms.accepted ? (
            <p className="max-w-[46rem] text-ink-3">
              {t("termsAccepted", { date: f.date(data.terms.acceptedAt ?? ""), version: data.terms.version })}
              {data.legal.terms && <> <a className="lnk" href={data.legal.terms} target="_blank" rel="noreferrer">{t("rereadTerms")}</a>.</>}
              {data.legal.refund && <> <a className="lnk" href={data.legal.refund} target="_blank" rel="noreferrer">{t("refundPolicy")}</a>.</>}
            </p>
          ) : (
            <TermsConsent data={data} busy={busy} canAccept={canAccept} legalOk={legalOk} onAcceptTerms={onAcceptTerms} />
          )}
          {actionError && <StatusLine tone="error">{actionError}</StatusLine>}
        </div>
        </div>
      </div>

      {/* ── Historique ── (colonne « Pass » seulement si un mouvement en a pris) */}
      <div className="grid gap-2">
        <h3 className={groupTitle}>{t("history")}</h3>
        {data.transactions.length === 0 ? (
          <p className={sectionHint}>{t("historyEmpty")}</p>
        ) : (
          <div className="overflow-x-auto" role="region" aria-label={t("historyLabel")} tabIndex={0}>
            <table className="w-full text-[0.8125rem] leading-[1.4]">
              <thead className="text-left">
                <tr>
                  <th scope="col" className={th}>{t("date")}</th>
                  <th scope="col" className={th}>{t("movement")}</th>
                  <th scope="col" className={cn(th, "text-right")}>{t("purchased")}</th>
                  <th scope="col" className={cn(th, "text-right")}>{t("subscription")}</th>
                  {hasPassTx && <th scope="col" className={cn(th, "text-right")}>{t("passColumn")}</th>}
                </tr>
              </thead>
              <tbody>
                {data.transactions.map((t, i) => (
                  <tr key={t.ref ?? i} className="border-t border-line text-ink-2">
                    <td className={cn(td, figure, "whitespace-nowrap text-ink-3")}>{f.date(t.created_at)}</td>
                    <td className={td}>{isRefundLine(t.ref) ? tr("historyRefund") : ta(actionOf(t, null))}</td>
                    <td className={cn(td, figure, "whitespace-nowrap text-right", t.delta > 0 ? "text-accent-hi" : t.delta < 0 ? "text-ink-1" : "text-ink-3")}>
                      {t.delta === 0 ? f.number(0) : `${t.delta > 0 ? "+" : ""}${f.number(t.delta)}`}
                    </td>
                    <td className={cn(td, figure, "whitespace-nowrap text-right text-ink-3")}>{t.subAmount > 0 ? `−${f.number(t.subAmount)}` : f.number(0)}</td>
                    {hasPassTx && <td className={cn(td, figure, "whitespace-nowrap text-right text-ink-3")}>{(t.passAmount ?? 0) > 0 ? `−${f.number(t.passAmount ?? 0)}` : f.number(0)}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* ── Paiements et factures ── */}
      {!!data.payments?.length && (
        <div className="grid gap-2">
          <div className="grid gap-1">
            <h3 className={groupTitle}>{t("payments")}</h3>
            <p className={sectionHint}>{t("paymentsHint")}</p>
          </div>
          <div className="overflow-x-auto" role="region" aria-label={t("paymentsLabel")} tabIndex={0}>
            <table className="w-full text-[0.8125rem] leading-[1.4]">
              <thead className="text-left">
                <tr>
                  <th scope="col" className={th}>{t("date")}</th>
                  <th scope="col" className={th}>{t("movement")}</th>
                  <th scope="col" className={cn(th, "text-right")}>{t("amount")}</th>
                  <th scope="col" className={cn(th, "text-right")}>{t("invoice")}</th>
                </tr>
              </thead>
              <tbody>
                {data.payments.map((p) => (
                  <tr key={p.id} className="border-t border-line text-ink-2">
                    <td className={cn(td, figure, "whitespace-nowrap text-ink-3")}>{f.date(p.paidAt)}</td>
                    <td className={td}>{t(p.kind === "subscription" ? "paymentSubscription" : p.plan === "methode_lifetime" ? "paymentMethode" : p.plan === "pass_examens" ? "paymentPass" : "paymentPack")}</td>
                    <td className={cn(td, figure, "whitespace-nowrap text-right text-ink-1")}>{f.money(p.amountCents, p.currency)}</td>
                    <td className={cn(td, "text-right")}>
                      <a href={`/api/billing/invoices/${encodeURIComponent(p.id)}`} download aria-label={t("invoiceFor", { date: f.date(p.paidAt) })}
                        className="lnk pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:min-w-11 pointer-coarse:items-center pointer-coarse:justify-end">
                        {t("invoicePdf")}
                      </a>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </section>
  );
}

/**
 * CONSENTEMENTS AVANT LE PREMIER PAIEMENT — deux cases, une confirmation :
 *  1. CGV + politique de remboursement (version courante) ;
 *  2. demande d'accès immédiat au service et reconnaissance de la perte du droit
 *     de rétractation dès l'utilisation des crédits (art. L221-28 13° C. conso) —
 *     sans elle, le droit de 14 jours ne s'éteint pas et le paiement est refusé.
 * Un compte ayant accepté les CGV avant l'arrivée de la seconde case ne voit
 * que celle-ci. Rien n'est envoyé tant que les cases requises ne sont pas cochées.
 */
function TermsConsent({ data, busy, canAccept, legalOk, onAcceptTerms }: {
  data: Billing; busy: string | null; canAccept: boolean; legalOk: boolean; onAcceptTerms: () => void;
}) {
  const [terms, setTerms] = useState(data.terms.accepted);
  const t = useTranslations("account.billing");
  const f = useFmt();
  const ready = terms;
  const link = (href: string | null, label: string) =>
    href ? <a className="lnk" href={href} target="_blank" rel="noreferrer">{label}</a> : label;
  return (
    <div className="grid max-w-[46rem] justify-items-start gap-2.5 text-ink-2">
      {data.terms.accepted ? (
        <p className="text-ink-3">
          {t("termsAcceptedExtra", { date: f.date(data.terms.acceptedAt ?? ""), version: data.terms.version })}
        </p>
      ) : (
        <label className={checkRow}>
          <input
            type="checkbox"
            className={checkBox}
            disabled={busy === "terms" || !canAccept}
            checked={terms}
            onChange={(e) => setTerms(e.target.checked)}
            aria-describedby="terms-help"
          />
          <span id="terms-help">
            {t.rich("acceptTerms", { terms: () => link(data.legal.terms, t("termsLink")), refund: () => link(data.legal.refund, t("refundLink")), version: data.terms.version })}
          </span>
        </label>
      )}
      <p className={note}>
        {t("purchaseConsents")}
        {!legalOk && (canAccept
          ? t("legalTest")
          : t("legalMissing"))}
      </p>
      <Button size="sm" variant="primary" aria-label={t("confirmConsents")} disabled={!ready || !canAccept} loading={busy === "terms"} onClick={onAcceptTerms}>
        {t("confirm")}
      </Button>
    </div>
  );
}
