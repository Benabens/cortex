"use client";

import { useEffect } from "react";

/** Fuseau du navigateur (IANA), ou null si le navigateur ne le dit pas. */
export function browserTimeZone(): string | null {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || null;
  } catch {
    return null;
  }
}

/**
 * Case « offres » de l'accueil : rien à écrire tant qu'elle n'a pas été cochée (la valeur par défaut est
 * « non », absente de la base). Cochée : accord, et refus levé. Décochée après avoir été cochée : simple
 * retour en arrière, l'accord est retiré (ce n'est pas un refus : seul le Compte refuse les offres).
 */
export function offersConsentPatch(checked: boolean, everChecked: boolean): { offersOptIn: boolean; offersOff?: boolean } | null {
  if (checked) return { offersOptIn: true, offersOff: false };
  return everChecked ? { offersOptIn: false } : null;
}

/** Un changement de préférences, envoyé au serveur (POST /api/account/relances). `true` si le serveur l'a pris. */
export async function postRelancesPatch(patch: { [k: string]: boolean | string | undefined }): Promise<boolean> {
  try {
    const res = await fetch("/api/account/relances", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(patch),
      keepalive: true,
    });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Enregistre le fuseau du navigateur sur le compte, sans rien demander. Une fois par affichage (au montage),
 * et seulement s'il diffère de ce qui est déjà gardé ; un échec (hors ligne, instance sans compte) est ignoré :
 * le moteur retombe alors sur Paris.
 */
export function useRecordTimeZone(known: string | null): void {
  useEffect(() => {
    const tz = browserTimeZone();
    if (tz && tz !== known) void postRelancesPatch({ timezone: tz });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- au montage seulement
  }, []);
}
