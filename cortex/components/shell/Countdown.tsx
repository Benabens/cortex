"use client";

import { useTranslations } from "use-intl/react";
import { useApi } from "@/lib/ux/api";
import { cn } from "@/lib/ux/cn";

type DashCountdown = { countdown: { date: string; days: number } | null };

/**
 * « Final dans N j » : compte à rebours RÉEL du prochain examen (même requête que le tableau
 * de bord, dédupliquée par le cache). Rien si la date manque ou si l'examen est passé.
 */
export function Countdown({ className }: { className?: string }) {
  const t = useTranslations("shell");
  const { data } = useApi<DashCountdown>("/api/dashboard");
  const days = data?.countdown?.days;
  if (typeof days !== "number" || days < 0) return null;
  return (
    <p title={t("nextExam")} className={cn("truncate text-[0.75rem] text-ink-3", className)}>
      {t("finalIn")} <span className="font-data text-[0.8rem] text-ink-1">{t("days", { count: days })}</span>
    </p>
  );
}
