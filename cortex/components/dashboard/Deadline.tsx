import Link from "next/link";
import { examLine, shortDay } from "@/lib/ux/next-up";
import { SectionHeader } from "@/components/ui/primitives";
import { useTranslations } from "use-intl/react";
import { useFmt } from "@/lib/i18n/use-fmt";
import { factLabel, factRow, factValue } from "./facts";

/**
 * Échéance : la date du final et les jours qui restent (le chiffre qui compte, en bleu). Date
 * inconnue ou dépassée : la ligne devient le lien pour la saisir (Mes cours, champ ouvert).
 */
export function Deadline({ courseId, countdown }: { courseId: string; countdown: { date: string; days: number } | null }) {
  const t = useTranslations("dashboard");
  const nextT = useTranslations("nextUp");
  const f = useFmt();
  const exam = examLine(countdown, nextT, f);
  const day = countdown ? shortDay(countdown.date, f) : null;
  return (
    <section aria-label={t("deadline")}>
      <SectionHeader title={t("deadline")} />
      {exam.state === "upcoming" ? (
        <dl className="border-b border-line">
          <div className={factRow}>
            <dt className={factLabel}>{t("examDate")}</dt>
            <dd className={factValue}>{day}</dd>
          </div>
          <div className={factRow}>
            <dt className={factLabel}>{t("daysLeft")}</dt>
            <dd className="shrink-0 font-data text-[0.8rem] text-accent-hi">{countdown?.days}</dd>
          </div>
        </dl>
      ) : (
        <p className="flex flex-wrap items-center gap-x-[1ch] border-y border-line text-[0.8125rem] leading-[1.4] text-ink-2">
          <span>{exam.text}</span>
          <Link href={`/cours?date=${encodeURIComponent(courseId)}`} className="lnk inline-flex min-h-11 items-center rounded-xs">
            {exam.action}
          </Link>
        </p>
      )}
    </section>
  );
}
