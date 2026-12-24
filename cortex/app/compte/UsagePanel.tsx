"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { RotateCw } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { ProgressBar, Skeleton } from "@/components/ui/primitives";
import { formatReset, type KindUsage, type LaunchKind, type UsageLimit, type UsageLimits } from "@/lib/billing/limits-text";
import { watchPageRestore } from "@/lib/ux/bfcache";
import { cn } from "@/lib/ux/cn";
import { useLocale, useTranslations } from "use-intl/react";
import { useFmt } from "@/lib/i18n/use-fmt";
import { body, figure, groupTitle, note, sectionHint, sectionTitle, sectionWide } from "./section";
import type { UsageAccount, UsageHistory } from "@/lib/billing/usage-history";
import { UsageBalanceView, UsageHistoryList } from "./UsageAccount";

/**
 * MON USAGE — ce qu'on peut encore lancer, type par type, et chaque limite qui
 * peut bloquer, avec sa remise à zéro. Les chiffres viennent de GET /api/usage,
 * c'est-à-dire de la fonction qui décide aussi au lancement (lib/billing/limits) :
 * ce qui est écrit ici est ce que la génération appliquera.
 */

const ORDER: LaunchKind[] = ["exam", "qcm", "exercise", "prepare", "check", "drill", "hint", "series", "figure"];
/** Ligne d'usage : le libellé à gauche, la valeur calée à droite, un filet au-dessus. */
const row = "flex flex-wrap items-baseline justify-between gap-x-6 gap-y-0.5 border-t border-line py-2 text-[0.8125rem] leading-[1.45]";

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export function UsageView({ data }: { data: UsageLimits }) {
  const t = useTranslations("account.usage");
  const locale = useLocale();
  const f = useFmt();
  const remainingText = (u: KindUsage) => u.remaining === null ? t("unlimited") : t("remaining", { count: u.remaining, formatted: f.number(u.remaining) });
  const limitValue = (l: UsageLimit) => l.key === "credits" ? t("creditValue", { value: f.number(l.remaining ?? 0), unit: l.unit })
    : l.unit === "%" ? t("percentUsed", { value: f.number(l.used ?? 0) }) : t("limitValue", { used: f.number(l.used ?? 0), limit: f.number(l.limit ?? 0), unit: l.unit });
  const resetText = (l: UsageLimit) => !l.resetAt ? null : t(l.key === "credits" ? "recharge" : "reset", { when: formatReset(l.resetAt, data.now, locale) });
  const kinds = ORDER.map((k) => data.generations[k]).filter(Boolean);
  // Limites des crédits offerts : une ligne courte par type, l'explication complète une seule fois.
  const freeBlocked = (u: KindUsage) => !u.allowed && (u.blockedBy === "free_budget" || u.blockedBy === "free_capacity");
  const freeNotes = (["free_budget", "free_capacity"] as const).filter((k) => kinds.some((u) => freeBlocked(u) && u.blockedBy === k));
  const recharge = (chunks: ReactNode) => <a href="#credits" className="lnk">{chunks}</a>;
  // La jauge redit la part écrite à côté (jamais les crédits : un solde n'a pas de plafond).
  const usedRatio = (l: UsageLimit) => l.key === "credits" ? null : l.unit === "%" ? (l.used ?? 0) / 100 : l.limit ? (l.used ?? 0) / l.limit : null;
  const blocked = "text-right text-warning";
  return (
    <>
      <div className="grid gap-2">
        <div className="grid gap-1">
          <h3 className={groupTitle}>{t("remainingTitle")}</h3>
          {data.owner && (
            <p className={note}>{t("owner")}</p>
          )}
        </div>
        <ul>
          {kinds.map((u) => (
            <li key={u.kind} data-kind={u.kind} className={row}>
              <span className="text-ink-1">
                {ORDER.includes(u.kind as LaunchKind) ? t(`kinds.${u.kind as LaunchKind}`) : capitalize(u.label)}
                {u.costCredits > 0 && <span className="text-ink-3">{t("cost", { count: u.costCredits, formatted: f.number(u.costCredits) })}</span>}
              </span>
              {u.allowed ? (
                <span className="text-right text-ink-2">
                  <span className={cn(figure, "text-ink-1")}>{remainingText(u)}</span>
                  {u.limitedBy === "credits" && <span className="text-ink-3">{t("withBalance")}</span>}
                  {u.remaining !== null && u.resetAt && u.limitedBy !== "credits" && (
                    <span className="text-ink-3">{t("resetSuffix", { when: formatReset(u.resetAt, data.now, locale) })}</span>
                  )}
                </span>
              ) : u.blockedBy === "credits" ? (
                <span className={blocked}>
                  {t.rich("needed", { count: u.costCredits, formatted: f.number(u.costCredits), link: recharge })}
                </span>
              ) : u.blockedBy === "free_budget" ? (
                <span className={blocked}>
                  {t.rich("purchasedNeeded", { count: u.costCredits, formatted: f.number(u.costCredits), link: recharge })}
                </span>
              ) : u.blockedBy === "free_capacity" ? (
                <span className={blocked}>{t.rich("freeCapacity", { when: u.blockedUntil ? formatReset(u.blockedUntil, data.now, locale) : "", link: recharge })}</span>
              ) : (
                <span className={cn(blocked, "max-w-md")}>{u.reason}</span>
              )}
            </li>
          ))}
        </ul>
        {freeNotes.map((k) => (
          <p key={k} data-free-limit={k} className={cn(note, "max-w-[46rem]")}>{t(k === "free_budget" ? "freeBudgetNote" : "freeCapacityNote")}</p>
        ))}
      </div>
      {data.limits.length > 0 && (
        <div className="grid gap-2">
          <h3 className={groupTitle}>{t("limitsTitle")}</h3>
          <dl>
            {data.limits.map((l) => {
              const reset = resetText(l);
              const full = l.remaining !== null && l.remaining <= 0;
              const ratio = usedRatio(l);
              return (
                <div key={l.key} data-limit={l.key} className="grid gap-x-6 gap-y-1 border-t border-line py-2 text-[0.8125rem] leading-[1.45] sm:grid-cols-[11rem_minmax(0,1fr)] sm:items-center">
                  <dt className="text-ink-2">{l.label}</dt>
                  <dd className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1">
                    {ratio !== null && <ProgressBar value={ratio} className="w-auto min-w-24 max-w-64 flex-1" />}
                    <span className="ml-auto text-right">
                      <span className={cn(figure, full ? "text-warning" : "text-ink-1")}>{limitValue(l)}</span>
                      {reset && <span className="text-ink-3"> · {reset}</span>}
                    </span>
                  </dd>
                </div>
              );
            })}
          </dl>
          <p className={note}>
            {data.limits.some((l) => l.key === "daily_compute") && t("dailyCompute")}{t("timezone")}
          </p>
        </div>
      )}
    </>
  );
}

/** GET /api/usage sans `kind` : limites + solde séparé + première page de l'historique. */
type UsagePayload = UsageLimits & { account?: UsageAccount; history?: UsageHistory | null };

export function UsagePanel() {
  const t = useTranslations("account.usage");
  const [data, setData] = useState<UsagePayload | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(() => {
    fetch("/api/usage", { cache: "no-store" })
      .then((r) => (r.ok ? (r.json() as Promise<UsagePayload>) : Promise.reject(new Error(String(r.status)))))
      .then((d) => { setData(d); setFailed(false); })
      .catch(() => setFailed(true));
  }, []);

  useEffect(() => {
    load();
    const onFocus = () => load();
    window.addEventListener("focus", onFocus);
    const unwatch = watchPageRestore(load);
    return () => { window.removeEventListener("focus", onFocus); unwatch(); };
  }, [load]);

  return (
    <section id="usage" className={sectionWide} aria-labelledby="usage-title">
      <div className="flex items-start justify-between gap-4">
        <div className="grid min-w-0 gap-1">
          <h2 id="usage-title" className={sectionTitle}>{t("title")}</h2>
          <p className={sectionHint}>{t("description")}</p>
        </div>
        <Button variant="ghost" size="sm" className="shrink-0 pointer-coarse:min-w-11" onClick={load} aria-label={t("refresh")}>
          <RotateCw className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
        </Button>
      </div>
      {failed ? (
        <p className={body}>{t("failed")}</p>
      ) : data ? (
        <>
          {data.account && <UsageBalanceView account={data.account} />}
          <UsageView data={data} />
          {data.history && data.account?.billing && !data.account.owner && <UsageHistoryList first={data.history} />}
        </>
      ) : (
        <div className="grid gap-2.5" role="status" aria-busy="true" aria-label={t("loading")}>
          <Skeleton className="h-4 w-56" />
          <Skeleton className="h-28 w-full" />
        </div>
      )}
    </section>
  );
}
