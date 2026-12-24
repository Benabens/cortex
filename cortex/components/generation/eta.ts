import { useTranslations } from "use-intl/react";
import type { Job } from "@/lib/ux/api";
import { rangeText } from "@/lib/ux/generation";

/**
 * Le temps restant d'une génération, en clair : une fourchette lue sur les durées mesurées
 * (lib/eta), « plus long que d'habitude » sinon, jamais un compte à rebours inventé. Partagé par
 * le suivi d'une page (GenerationProgress) et la pastille de la barre latérale.
 */
export function useEtaText(job: Pick<Job, "status" | "etaRange" | "etaLate"> | null): string | null {
  const t = useTranslations("generation");
  if (!job) return null;
  if (job.etaLate) return t("etaLate");
  const range = rangeText(job.etaRange?.lowMs, job.etaRange?.highMs);
  if (!range) return null;
  if (job.status === "queued") {
    return range.kind === "range" ? t("etaQueuedRange", range) : t("etaQueuedAbout", { minutes: range.kind === "about" ? range.minutes : 1 });
  }
  return range.kind === "under" ? t("etaUnder") : range.kind === "about" ? t("etaAbout", range) : t("etaRange", range);
}
