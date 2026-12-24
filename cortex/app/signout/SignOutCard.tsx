"use client";

import { useEffect } from "react";
import { signOut } from "next-auth/react";
import { ArrivalFrame, ArrivalLead, ArrivalTitle } from "@/components/arrivee/ArrivalFrame";
import { CortexMark } from "@/components/shell/CortexMark";
import { useTranslations } from "use-intl/react";

/**
 * Repli de `pages.signOut` (lib/auth) : atteint seulement si quelque chose navigue
 * directement vers /api/auth/signout (lien externe, favori) au lieu d'appeler `signOut()`
 * côté client comme le fait le reste de l'app. Termine la déconnexion elle-même — arriver
 * ici ne clôt pas la session, seul l'appel `signOut()` ci-dessous le fait — puis revient à /login.
 */
export function SignOutCard() {
  const t = useTranslations("signout");

  useEffect(() => {
    void signOut({ callbackUrl: "/login" });
  }, []);

  return (
    <ArrivalFrame>
      <div className="flex flex-1 flex-col justify-center py-12 lg:py-16">
        <CortexMark size={28} spinning />
        <ArrivalTitle size="title" className="mt-6">{t("title")}</ArrivalTitle>
        <ArrivalLead>{t("description")}</ArrivalLead>
      </div>
    </ArrivalFrame>
  );
}
