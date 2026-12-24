"use client";

import { Monitor, Moon, Sun } from "lucide-react";
import { Segmented, type SegmentedOption } from "@/components/ui/Segmented";
import { useTheme } from "@/lib/ux/use-theme";
import type { ThemePref } from "@/lib/ux/theme";
import { useTranslations } from "use-intl/react";
import { section, sectionHint, sectionTitle } from "./section";

/** Apparence : thème sombre, clair, ou celui du système (défaut). Gardé sur cet appareil. */
export function AppearanceSetting() {
  const { pref, setPref } = useTheme();
  const t = useTranslations("account.appearance");
  const options: SegmentedOption<ThemePref>[] = [
    { value: "system", label: t("system"), Icon: Monitor },
    { value: "light", label: t("light"), Icon: Sun },
    { value: "dark", label: t("dark"), Icon: Moon },
  ];

  return (
    <section className={section} aria-labelledby="appearance-title">
      <div className="grid gap-1">
        <h2 id="appearance-title" className={sectionTitle}>{t("title")}</h2>
        <p className={sectionHint}>{t("description")}</p>
      </div>
      <Segmented
        className="justify-self-start"
        label={t("label")}
        options={options}
        value={pref}
        onChange={setPref}
      />
    </section>
  );
}
