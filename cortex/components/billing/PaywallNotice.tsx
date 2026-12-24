import { Button } from "@/components/ui/Button";
import { useTranslations } from "use-intl/react";
import { useFmt } from "@/lib/i18n/use-fmt";
import { cn } from "@/lib/ux/cn";
import { BUY_LINKS, type Shortfall } from "@/lib/billing/shortfall";
import type { ErrorCode } from "@/lib/i18n/user-error";

/** Refus où le solde n'est pas vide : la limite des crédits offerts demande des crédits ACHETÉS. */
const PURCHASED_ONLY: ErrorCode = "billing_free_budget_exceeded";

/**
 * ENCART « SOLDE INSUFFISANT » — remplace le lancement quand le solde ne couvre pas ce qu'on
 * s'apprête à lancer : ce qui manque (« Il te manque 18 crédits »), le coût et le solde, puis
 * les deux façons de recharger (un pack, ou le Pro quand aucun abonnement ne court).
 *
 * `shortfall` : le manque lu dans le verdict de /api/usage (avant le clic) ou dans le corps du
 * refus 402 (après, course entre deux onglets). Sans lui (réponse d'avant ces champs), l'encart
 * dit seulement le coût `credits`.
 */
export function PaywallNotice({ shortfall, credits, code, className }: { shortfall?: Shortfall | null; credits?: number; code?: string | null; className?: string }) {
  const t = useTranslations("billing");
  const f = useFmt();
  const purchasedOnly = shortfall ? shortfall.purchasedOnly : code === PURCHASED_ONLY;
  const title = shortfall
    ? shortfall.needed > 0
      ? t(purchasedOnly ? "shortByPurchased" : "shortBy", { count: shortfall.needed, formatted: f.number(shortfall.needed) })
      : t("balanceEmpty")
    : t(purchasedOnly ? "purchasedCreditsNeeded" : "creditsNeeded", { count: credits ?? 1, formatted: f.number(credits ?? 1) });
  const detail = shortfall && shortfall.cost > 0 && !purchasedOnly
    ? t("shortDetail", { cost: shortfall.cost, costFormatted: f.number(shortfall.cost), balanceFormatted: f.number(shortfall.balance) })
    : purchasedOnly ? t("purchasedDetail") : t("paidEngine");
  const offerPro = !shortfall?.subscribed;
  return (
    <div role="status" data-testid="paywall-notice" className={cn("rounded-sm border border-accent/40 bg-accent/10 p-4 text-[0.875rem] leading-[1.5] text-ink-1", className)}>
      <p className="font-semibold tabular-nums">{title}</p>
      <p className="mt-1 text-pretty text-ink-2 tabular-nums">{detail}</p>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button variant="primary" size="md" href={BUY_LINKS.packs}>
          {t("buyPack")}
        </Button>
        {offerPro && (
          <Button variant="secondary" size="md" href={BUY_LINKS.pro}>
            {t("goPro")}
          </Button>
        )}
      </div>
    </div>
  );
}
