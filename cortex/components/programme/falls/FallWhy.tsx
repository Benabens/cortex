"use client";

import { useLocale, useTranslations } from "use-intl/react";
import { pctText } from "@/lib/ux/what-falls";
import type { FallType, WhatFalls } from "@/lib/what-falls";

/**
 * Ce que pèse un type, en une phrase : épreuves en fraction (« 3 épreuves sur 4, 2 sur 2 chez ton prof »), points
 * en pourcentage seulement quand un barème existe, erreurs notées. Jamais « va tomber » : ce qui est tombé.
 */
export function FallWhy({ type, falls }: { type: FallType; falls: WhatFalls }) {
  const t = useTranslations("falls");
  const locale = useLocale();
  const parts: string[] = [];
  let first = t("fell", { exams: type.exams, counted: falls.counted });
  if (falls.teacherKnown && type.myExams != null && falls.myCounted) first += `, ${t("fellMine", { mine: type.myExams, myCounted: falls.myCounted })}`;
  parts.push(`${first}.`);
  const all = pctText(type.avgPct, locale);
  if (all) {
    const mine = falls.teacherKnown ? pctText(type.myAvgPct, locale) : null;
    parts.push(`${t("shareAll", { pct: all })}${mine ? `, ${t("shareMine", { pct: mine })}` : ""}.`);
  } else {
    const s = t("noScale");
    parts.push(`${s.charAt(0).toLocaleUpperCase(locale)}${s.slice(1)}.`);
  }
  if (type.errors.length) parts.push(`${t("errorsInLog", { count: type.errors.length })}.`);
  return <>{parts.join(" ")}</>;
}
