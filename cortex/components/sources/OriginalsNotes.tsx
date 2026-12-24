import { HardDrive } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import type { OriginalsInfo } from "@/lib/ux/sources";
import { useTranslations } from "use-intl/react";
import { useFmt } from "@/lib/i18n/use-fmt";

/**
 * Textes des originaux d'un compte gratuit (décision du 17/11/2026, lib/originals) : ses fichiers
 * restent sur son ordinateur, Cortex n'en garde que l'index. Mêmes mots partout : « sur ton
 * ordinateur », « index », « Premium » (abonnement en cours, ou achat dans l'année).
 */

export const PREMIUM_HREF = "/compte#credits";

/** Sous la zone d'import : ce que devient le fichier déposé. */
export function LocalImportNote({ transitHours }: { transitHours: number }) {
  const t = useTranslations("originals");
  return (
    <div data-testid="originals-local-note" className="flex gap-2.5 rounded-sm border border-line px-3 py-2.5">
      <HardDrive className="mt-0.5 size-4 shrink-0 text-ink-3" strokeWidth={1.75} aria-hidden="true" />
      <div className="text-[0.8125rem] leading-normal text-ink-2">
        <p>
          {t("localNote", { hours: transitHours })}
        </p>
        <p className="mt-1 text-ink-3">
          <a href={PREMIUM_HREF} className="font-medium text-accent-hi underline underline-offset-4">{t("premiumLink")}</a>{" "}
          {t("premiumHint")}
        </p>
      </div>
    </div>
  );
}

/** Dans la liste des fichiers : l'original n'est plus sur le serveur. */
export function OnComputerBadge() {
  const t = useTranslations("originals");
  return (
    <span title={t("badgeTitle")} className="inline-flex">
      <Badge size="xs" Icon={HardDrive}>{t("onComputer")}</Badge>
    </span>
  );
}

// Une annonce de la page, pas une carte de plus : un filet marqué, le texte, l'action à droite.
const NOTICE_BOX = "flex flex-wrap items-center justify-between gap-x-6 gap-y-3 rounded-sm border border-line-strong px-4 py-3.5";

/** Fichiers encore dans le cloud d'un compte qui n'est plus (ou pas) Premium : le jour où ils partent. */
export function CloudRetentionBanner({ originals }: { originals: OriginalsInfo }) {
  const t = useTranslations("originals");
  const f = useFmt();
  if (originals.home !== "local" || !originals.purgeOn || originals.cloudFiles <= 0) return null;
  const date = f.date(originals.purgeOn);
  const n = originals.cloudFiles;
  return (
    <div role="status" data-testid="originals-retention" className={NOTICE_BOX}>
      <div className="min-w-0 max-w-[44rem] text-[0.875rem]">
        <p className="font-semibold text-ink-1">
          {originals.wasPremium ? t("premiumEnded") : t("freeCloudEnded")}
        </p>
        <p className="mt-0.5 leading-normal text-ink-2">
          {t("retention", { count: n, date })}
        </p>
      </div>
      <Button variant="secondary" size="sm" href={PREMIUM_HREF}>
        {originals.wasPremium ? t("resumePremium") : t("goPremium")}
      </Button>
    </div>
  );
}

/**
 * Devenu Premium avec des fichiers restés sur l'ordinateur : les renvoyer les remet dans le cloud
 * (même empreinte : l'index ne change pas). Un dossier réimporté les renvoie tous d'un coup.
 */
export function BackToCloudNote({ originals }: { originals: OriginalsInfo }) {
  const t = useTranslations("originals");
  const n = originals.onComputer.length;
  if (originals.home !== "cloud" || n === 0) return null;
  return (
    <div role="status" data-testid="originals-back-to-cloud" className={NOTICE_BOX}>
      <div className="min-w-0 max-w-[44rem] text-[0.875rem]">
        <p className="font-semibold text-ink-1">{t("backTitle", { count: n })}</p>
        <p className="mt-0.5 leading-normal text-ink-2">
          {t("backHint", { replacement: n > 1 ? t("backMany") : t("backOne") })}
        </p>
      </div>
    </div>
  );
}
