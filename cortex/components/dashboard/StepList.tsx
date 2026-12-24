"use client";

import { useTranslations } from "use-intl/react";

/**
 * Étapes numérotées d'un premier pas (premier lancement, cours pas encore préparé) : une liste à
 * filets, sans cartes. Le numéro est en bleu, comme les étapes de l'installation.
 */
export function StepList({ steps }: { steps: { title: string; desc: string }[] }) {
  const t = useTranslations("dashboard");
  return (
    <ol className="max-w-[36rem] border-t border-line">
      {steps.map(({ title, desc }, i) => (
        <li key={title} className="grid grid-cols-[1.25rem_minmax(0,1fr)] gap-x-2 border-b border-line py-3">
          <span data-step="" aria-hidden="true" className="font-data text-[0.8rem] leading-[1.7] text-accent-hi">{i + 1}</span>
          <div>
            <p className="text-[0.875rem] font-medium leading-[1.45] text-ink-1">
              <span className="sr-only">{t("step", { count: i + 1 })}</span>
              {title}
            </p>
            <p className="mt-0.5 text-[0.8125rem] leading-[1.5] text-ink-3">{desc}</p>
          </div>
        </li>
      ))}
    </ol>
  );
}
