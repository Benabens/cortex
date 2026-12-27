"use client";

import { useState } from "react";
import { Button } from "@/components/ui/Button";
import type { UsageAccount, UsageEntry, UsageHistory } from "@/lib/billing/usage-history";
import { useFmt } from "@/lib/i18n/use-fmt";
import { cn } from "@/lib/ux/cn";
import { body, groupTitle, note } from "./section";
import { useTranslations } from "use-intl/react";

/**
 * SOLDE ET MOUVEMENTS — en tête de « Mon usage » : les poches séparées (crédits Pro du mois,
 * crédits de packs, pass examens daté quand il y en a un), la jauge du mois avec sa remise à zéro, puis chaque mouvement du ledger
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
      <div className="grid gap-1" data-usage-balance="owner">
        <h3 className={groupTitle}>{t("title")}</h3>
        <p className="font-data text-[1.375rem] font-medium leading-[1.25] text-ink-1">{t("unlimited")}</p>
        <p className={note}>{t("ownerNote")}</p>
      </div>
    );
  }
  const { balance, month } = account;
  if (!balance || !month) return null;
  const pro = month.pro;
  // Pass en cours ou à venir avec des crédits : poche datée, avec son dernier jour (ou son premier).
  const passes = (account.passes ?? []).filter((p) => p.status !== "expired" && p.remaining > 0);
  const ratio = pro && pro.granted > 0 ? Math.min(1, pro.used / pro.granted) : 0;
  return (
    <div className="grid gap-3" data-usage-balance={pro ? "pro" : "packs"}>
      <div className="grid gap-1">
        <h3 className={groupTitle}>{t("title")}</h3>
        <p className={note}>{t("total", { total: credits(balance.total) })}</p>
      </div>
      <dl className={cn("grid grid-cols-1 border-t border-line", passes.length > 0 ? "sm:grid-cols-3" : "sm:grid-cols-2")}>
        <div className="grid gap-1 py-3 sm:pr-6" data-pocket="pro">
          <dt className={body}>{t("proTitle")}</dt>
          <dd>
            <span className="font-data text-[1.375rem] font-medium leading-[1.25] text-ink-1">{f.number(balance.pro)}</span>
            <span className="ml-1.5 text-[0.75rem] text-ink-3">{pro ? t("ofGranted", { granted: f.number(pro.granted) }) : t("noPro")}</span>
          </dd>
        </div>
        <div className={cn("grid gap-1 border-t border-line py-3 sm:border-l sm:border-t-0 sm:pl-6", passes.length > 0 && "sm:pr-6")} data-pocket="packs">
          <dt className={body}>{t("packsTitle")}</dt>
          <dd>
            <span className={cn("font-data text-[1.375rem] font-medium leading-[1.25]", balance.packs < 0 ? "text-warning" : "text-ink-1")}>{f.number(balance.packs)}</span>
            <span className="ml-1.5 text-[0.75rem] text-ink-3">{t("packsNote")}</span>
          </dd>
        </div>
        {passes.length > 0 && (
          <div className="grid gap-1 border-t border-line py-3 sm:border-l sm:border-t-0 sm:pl-6" data-pocket="pass">
            <dt className={body}>{t("passTitle")}</dt>
            {passes.map((p) => (
              <dd key={p.id}>
                <span className="font-data text-[1.375rem] font-medium leading-[1.25] text-ink-1">{f.number(p.remaining)}</span>
                <span className="ml-1.5 text-[0.75rem] text-ink-3">
                  {p.status === "upcoming" ? t("passFrom", { date: f.date(p.startsAt) }) : t("passUntil", { date: f.date(p.lastDay) })}
                </span>
              </dd>
            ))}
          </div>
        )}
      </dl>
      <div className="grid gap-1.5 border-t border-line pt-3">
        {pro ? (
          <>
            <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 text-[0.8125rem]">
              <span className="text-ink-2">{t("monthPro")}</span>
              <span className="font-data font-medium text-ink-1">{t("usedOf", { used: f.number(pro.used), granted: f.number(pro.granted) })}</span>
            </div>
            <div
              role="progressbar"
              aria-label={t("monthPro")}
              aria-valuemin={0}
              aria-valuemax={pro.granted}
              aria-valuenow={pro.used}
              aria-valuetext={t("usedOf", { used: f.number(pro.used), granted: f.number(pro.granted) })}
              className="usage-track"
            >
              <div className="usage-fill" data-full={ratio >= 1 || undefined} style={{ transform: `scaleX(${ratio})` }} />
            </div>
            <p className={note} data-reset>
              {pro.resetAt
                ? t(pro.ends ? "proEnds" : "proReset", { date: f.date(pro.resetAt), granted: f.number(pro.granted) })
                : t("proNoReset")}
            </p>
          </>
        ) : (
          <p className={note} data-reset>{t("noReset")}</p>
        )}
        <p className={note}>
          {t("packsUsed", { used: credits(month.packsUsed), since: f.date(month.since, "short") })}
        </p>
      </div>
    </div>
  );
}

/** D'où vient une dépense : une seule poche → son nom ; plusieurs → la part de chacune. */
function SpendSplit({ e }: { e: UsageEntry }) {
  const t = useTranslations("account.usage.history");
  const f = useFmt();
  const pass = e.fromPass ?? 0;
  const pockets = [e.fromPro > 0, e.fromPacks > 0, pass > 0].filter(Boolean).length;
  if (pockets === 0) return null;
  const line = pockets === 1
    ? (e.fromPro > 0 ? t("fromPro") : pass > 0 ? t("fromPass") : null)
    : pass === 0 ? t("split", { pro: f.number(e.fromPro), packs: f.number(e.fromPacks) })
    : [e.fromPro > 0 && t("partPro", { n: f.number(e.fromPro) }), t("partPass", { n: f.number(pass) }), e.fromPacks > 0 && t("partPacks", { n: f.number(e.fromPacks) })].filter(Boolean).join(" · ");
  return line ? <p className={note}>{line}</p> : null;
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
    <div className="grid gap-3">
      <div className="grid gap-1">
        <h3 className={groupTitle}>{t("title")}</h3>
        <p className={note}>{t("description")}</p>
      </div>
      {entries.length === 0 ? (
        <p className={body} data-history-empty>{t("empty")}</p>
      ) : (
        <ol className="divide-y divide-line border-y border-line" data-history>
          {entries.map((e) => {
            const o = origin(e);
            return (
              <li key={e.id} data-entry={e.action} className="usage-entry grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-0.5 py-2.5 text-[0.8125rem]">
                <div className="min-w-0">
                  <p className="text-ink-1">
                    <span className="font-medium">{t(`action.${e.action}`)}</span>
                    {e.course && <span className="text-ink-3"> · <span className="break-words">{e.course.short}</span></span>}
                  </p>
                  <p className="mt-0.5 text-[0.75rem] text-ink-3">
                    <time dateTime={e.at}>{f.date(e.at, "short")} · {f.time(e.at)}</time>
                    {o && <span data-origin={e.origin?.channel}> · {o}</span>}
                  </p>
                </div>
                <div className="text-right">
                  <p className={cn("font-data font-medium", e.credits > 0 ? "text-success" : "text-ink-1")}>{signed(e.credits, f)}</p>
                  <SpendSplit e={e} />
                </div>
                {e.refund && (
                  <p className="col-span-2 text-[0.75rem] text-success" data-refund>
                    {t(e.refund.partial ? "refundPartial" : "refund", { credits: f.number(e.refund.credits), date: f.date(e.refund.at, "short") })}
                  </p>
                )}
              </li>
            );
          })}
        </ol>
      )}
      {(hasMore || failed) && (
        <div className="flex flex-wrap items-center gap-3">
          {hasMore && (
            <Button variant="secondary" size="sm" onClick={onMore} disabled={loading} aria-busy={loading || undefined}>
              {loading ? t("loadingMore") : t("more")}
            </Button>
          )}
          {failed && <p className="text-[0.8125rem] text-warning" role="status">{t("failed")}</p>}
        </div>
      )}
    </div>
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
