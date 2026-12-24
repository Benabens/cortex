import type { DashStats } from "@/lib/ux/types";
import { ProgressBar, SectionHeader } from "@/components/ui/primitives";
import { useTranslations } from "use-intl/react";
import { useFmt } from "@/lib/i18n/use-fmt";
import { factLabel, factRow, factValue } from "./facts";

/**
 * Couverture : la part de l'examen déjà abordée (en barre et en chiffre, bleus comme toute
 * progression), puis les notions travaillées et maîtrisées. Cours sans notion : rien à mesurer,
 * rien n'est rendu.
 */
export function Coverage({ stats }: { stats: DashStats }) {
  const t = useTranslations("dashboard");
  const nextT = useTranslations("nextUp");
  const f = useFmt();
  if (!stats.total) return null;
  return (
    <section aria-label={t("coverage")}>
      <SectionHeader title={t("coverage")} />
      {/* Sans libellé, la barre est décorative : la ligne juste dessous dit la même part en chiffre, une seule fois. */}
      <ProgressBar value={stats.coveragePct / 100} thin className="mb-3" />
      <dl className="border-b border-line">
        <div className={factRow}>
          <dt className={factLabel}>{t("coverageShare")}</dt>
          <dd className="shrink-0 font-data text-[0.8rem] text-accent-hi">{nextT("share", { share: f.number(stats.coveragePct, 0) })}</dd>
        </div>
        <div className={factRow}>
          <dt className={factLabel}>{t("notionsPractised")}</dt>
          <dd className={factValue}>{t("outOf", { done: stats.covered, total: stats.total })}</dd>
        </div>
        <div className={factRow}>
          <dt className={factLabel}>{t("notionsMastered")}</dt>
          <dd className={factValue}>{t("outOf", { done: stats.mastered, total: stats.total })}</dd>
        </div>
      </dl>
    </section>
  );
}
