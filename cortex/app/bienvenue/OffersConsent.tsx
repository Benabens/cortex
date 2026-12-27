"use client";

import { useTranslations } from "use-intl/react";

/**
 * Case « offres » de l'accueil : jamais pré-cochée (un accord se donne, il ne se suppose pas). Le libellé
 * est lié à la case, l'explication aussi (aria-describedby) ; la case est un vrai champ, donc clavier et
 * lecteur d'écran sans rien de plus.
 */
export function OffersConsent({ checked, onChange, className }: { checked: boolean; onChange: (checked: boolean) => void; className?: string }) {
  const t = useTranslations("intro");
  return (
    <div className={className}>
      <input id="intro-offers" type="checkbox" checked={checked} aria-describedby="intro-offers-hint" onChange={(e) => onChange(e.target.checked)} />
      <div>
        <label htmlFor="intro-offers">{t("offersLabel")}</label>
        <p id="intro-offers-hint">{t("offersHint")}</p>
      </div>
    </div>
  );
}
