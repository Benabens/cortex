"use client";

import { useTranslations } from "use-intl/react";
import { LocaleSwitcher } from "@/components/i18n/LocaleSwitcher";
import { section, sectionHint, sectionTitle } from "./section";

/** Langue de l'interface et des e-mails, enregistrée sur le compte quand il y en a un. */
export function LocaleSetting({ persist }: { persist: boolean }) {
  const t = useTranslations("locale");
  return (
    <section className={section} aria-labelledby="locale-title">
      <div className="grid gap-1">
        <h2 id="locale-title" className={sectionTitle}>{t("title")}</h2>
        <p className={sectionHint}>{t("hint")}</p>
      </div>
      <LocaleSwitcher persist={persist} />
    </section>
  );
}
