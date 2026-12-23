"use client";

import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { Panel } from "@/components/ui/primitives";
import type { UsageAccount, UsageEntry, UsageHistory } from "@/lib/billing/usage-history";
import { useFmt } from "@/lib/i18n/use-fmt";
import { cn } from "@/lib/ux/cn";
import { useTranslations } from "use-intl/react";

/**
 * SOLDE ET MOUVEMENTS — en tête de « Mon usage » : les deux poches séparées (crédits Pro du mois,
 * crédits de packs), la jauge du mois avec sa remise à zéro, puis chaque mouvement du ledger
 * (GET /api/usage `account` + `history`, suite par GET /api/usage/history?cursor=). Vue pure :
 * `onMore` charge la page suivante, le parent garde la liste.
 */

export function UsageBalanceView({ account }: { account: UsageAccount }) {
  const t = useTranslations("account.usage.account");
  const f = useFmt();
  const credits = (n: number) => t("credits", { count: n, formatted: f.number(n) });
  if (!account.billing) return null;
  if (account.owner) {
    return (
      <Panel className="px-5 py-4" data-usage-balance="owner">
        <h3 className="text-base font-semibold text-ink-1">{t("title")}</h3>
        <p className="mt-2 font-data text-2xl font-semibold tabular text-ink-1">{t("unlimited")}</p>
        <p className="mt-1 text-[0.8rem] text-ink-3">{t("ownerNote")}</p>
      </Panel>
    );
  }
  const { balance, month } = account;
  if (!balance || !month) return null;
  const pro = month.pro;
  const ratio = pro && pro.granted > 0 ? Math.min(1, pro.used / pro.granted) : 0;
  return (
    <Panel className="overflow-hidden p-0" data-usage-balance={pro ? "pro" : "packs"}>
      <div className="px-5 pt-4">
        <h3 className="text-base font-semibold text-ink-1">{t("title")}</h3>
        <p className="mt-0.5 text-[0.8rem] text-ink-3">{t("total", { total: credits(balance.total) })}</p>
      </div>
      <dl className="mt-3 grid grid-cols-1 divide-y divide-line border-t border-line sm:grid-cols-2 sm:divide-x sm:divide-y-0">
        <div className="px-5 py-4" data-pocket="pro">
          <dt className="text-[0.8rem] text-ink-2">{t("proTitle")}</dt>
          <dd className="mt-1">
            <span className="font-data text-2xl font-semibold tabular text-ink-1">{f.number(balance.pro)}</span>
            <span className="ml-1.5 text-[0.8rem] text-ink-3">{pro ? t("ofGranted", { granted: f.number(pro.granted) }) : t("noPro")}</span>
          </dd>
        </div>
        <div className="px-5 py-4" data-pocket="packs">
          <dt className="text-[0.8rem] text-ink-2">{t("packsTitle")}</dt>
          <dd className="mt-1">
            <span className={cn("font-data text-2xl font-semibold tabular", balance.packs < 0 ? "text-warning" : "text-ink-1")}>{f.number(balance.packs)}</span>
            <span className="ml-1.5 text-[0.8rem] text-ink-3">{t("packsNote")}</span>
          </dd>
        </div>
      </dl>
      <div className="border-t border-line px-5 py-4">
        {pro ? (
          <>
            <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 text-[0.85rem]">
              <span className="text-ink-2">{t("monthPro")}</span>
              <span className="font-data font-semibold tabular text-ink-1">{t("usedOf", { used: f.number(pro.used), granted: f.number(pro.granted) })}</span>
            </div>
            <div
              role="progressbar"
              aria-label={t("monthPro")}
              aria-valuemin={0}
              aria-valuemax={pro.granted}
              aria-valuenow={pro.used}
              aria-valuetext={t("usedOf", { used: f.number(pro.used), granted: f.number(pro.granted) })}
              className="usage-track mt-2"
            >
              <div className="usage-fill" data-full={ratio >= 1 || undefined} style={{ transform: `scaleX(${ratio})` }} />
            </div>
            <p className="mt-2 text-[0.8rem] text-ink-3" data-reset>
              {pro.resetAt
                ? t(pro.ends ? "proEnds" : "proReset", { date: f.date(pro.resetAt), granted: f.number(pro.granted) })
                : t("proNoReset")}
            </p>
          </>
        ) : (
          <p className="text-[0.8rem] leading-relaxed text-ink-3" data-reset>{t("noReset")}</p>
        )}
        <p className="mt-1 text-[0.8rem] text-ink-3">
          {t("packsUsed", { used: credits(month.packsUsed), since: f.date(month.since, "short") })}
        </p>
      </div>
    </Panel>
  );
}

function signed(n: number, f: ReturnType<typeof useFmt>): string {
  if (n === 0) return "0";
  // Signe typographique (U+2212) pour la dépense : aligné sur la largeur du « + ».
  return `${n > 0 ? "+" : "−"}${f.number(Math.abs(n))}`;
}

export function UsageHistoryView({ entries, hasMore, loading, failed, onMore }: {
  entries: UsageEntry[];
  hasMore: boolean;
  loading: boolean;
  failed: boolean;
  onMore: () => void;
}) {
  const t = useTranslations("account.usage.history");
  const f = useFmt();
  const origin = (e: UsageEntry) => !e.origin ? null
    : e.origin.channel === "web" ? t("origin.web")
    : e.origin.client ? t("origin.mcpClient", { client: e.origin.client }) : t("origin.mcp");
  return (
    <Panel className="overflow-hidden p-0">
      <div className="px-5 pt-4">
        <h3 className="text-base font-semibold text-ink-1">{t("title")}</h3>
        <p className="mt-0.5 text-[0.8rem] text-ink-3">{t("description")}</p>
      </div>
      {entries.length === 0 ? (
        <p className="px-5 pb-4 pt-3 text-[0.85rem] text-ink-2" data-history-empty>{t("empty")}</p>
      ) : (
        <ol className="mt-3 divide-y divide-line border-t border-line" data-history>
          {entries.map((e) => {
            const o = origin(e);
            return (
              <li key={e.id} data-entry={e.action} className="usage-entry grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-0.5 px-5 py-3 text-[0.85rem]">
                <div className="min-w-0">
                  <p className="text-ink-1">
                    <span className="font-medium">{t(`action.${e.action}`)}</span>
                    {e.course && <span className="text-ink-3"> · <span className="break-words">{e.course.short}</span></span>}
                  </p>
                  <p className="mt-0.5 text-[0.78rem] text-ink-3">
                    <time dateTime={e.at}>{f.date(e.at, "short")} · {f.time(e.at)}</time>
                    {o && <span data-origin={e.origin?.channel}> · {o}</span>}
                  </p>
                </div>
                <div className="text-right">
                  <p className={cn("font-data font-semibold tabular", e.credits > 0 ? "text-success" : "text-ink-1")}>{signed(e.credits, f)}</p>
                  {e.fromPro > 0 && e.fromPacks > 0 && (
                    <p className="text-[0.72rem] text-ink-3">{t("split", { pro: f.number(e.fromPro), packs: f.number(e.fromPacks) })}</p>
                  )}
                  {e.fromPro > 0 && e.fromPacks === 0 && <p className="text-[0.72rem] text-ink-3">{t("fromPro")}</p>}
                </div>
                {e.refund && (
                  <p className="col-span-2 text-[0.78rem] text-success" data-refund>
                    {t(e.refund.partial ? "refundPartial" : "refund", { credits: f.number(e.refund.credits), date: f.date(e.refund.at, "short") })}
                  </p>
                )}
              </li>
            );
          })}
        </ol>
      )}
      {(hasMore || failed) && (
        <div className="flex flex-wrap items-center gap-3 border-t border-line px-5 py-3">
          {hasMore && (
            <Button variant="secondary" size="sm" onClick={onMore} disabled={loading} aria-busy={loading || undefined}>
              {loading ? t("loadingMore") : t("more")}
            </Button>
          )}
          {failed && <p className="text-[0.8rem] text-warning" role="status">{t("failed")}</p>}
        </div>
      )}
    </Panel>
  );
}

/** Historique avec « Voir plus » : la première page vient de GET /api/usage, la suite de /api/usage/history. */
export function UsageHistoryList({ first }: { first: UsageHistory }) {
  const [pages, setPages] = useState<{ base: UsageHistory; more: UsageEntry[]; cursor: number | null }>({ base: first, more: [], cursor: first.nextCursor });
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  // Nouvelle première page (actualisation au retour sur l'onglet) : la suite déjà chargée reste,
  // complétée par ce que l'ancienne première page avait sous la nouvelle (le ledger ne fait que
  // s'allonger par le haut : aucun trou, aucun doublon).
  if (pages.base !== first) {
    const kept = pages.more.length > 0 && first.entries.length > 0 && first.nextCursor !== null;
    const floor = kept ? Math.min(...first.entries.map((e) => e.id)) : 0;
    setPages({
      base: first,
      more: kept ? [...pages.base.entries, ...pages.more].filter((e) => e.id < floor) : [],
      cursor: kept ? pages.cursor : first.nextCursor,
    });
  }
  const onMore = () => {
    if (loading || pages.cursor === null) return;
    setLoading(true);
    fetch(`/api/usage/history?cursor=${pages.cursor}`, { cache: "no-store" })
      .then((r) => (r.ok ? (r.json() as Promise<UsageHistory>) : Promise.reject(new Error(String(r.status)))))
      .then((h) => {
        setPages((p) => ({ ...p, more: [...p.more, ...h.entries.filter((e) => !p.more.some((m) => m.id === e.id))], cursor: h.nextCursor }));
        setFailed(false);
      })
      .catch(() => setFailed(true))
      .finally(() => setLoading(false));
  };
  return (
    <UsageHistoryView
      entries={[...pages.base.entries, ...pages.more]}
      hasMore={pages.cursor !== null}
      loading={loading}
      failed={failed}
      onMore={onMore}
    />
  );
}
