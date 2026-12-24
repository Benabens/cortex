"use client"; // Les error boundaries doivent être des Client Components (Next App Router).

import { useEffect } from "react";
import { ArrivalDeadEnd } from "@/components/arrivee/ArrivalDeadEnd";
import { Button } from "@/components/ui/Button";
import { captureClientError } from "@/lib/observability-browser";
import { useTranslations } from "use-intl/react";

/**
 * Erreur de segment (route sous le layout racine, donc avec son CSS et ses jetons) : ce qui
 * s'est passé, la référence à citer, et deux sorties (réessayer, l'accueil). Dans la coquille
 * quand elle est là, pleine page sinon (components/arrivee/ArrivalDeadEnd). L'erreur qui emporte
 * le layout lui-même est rendue par global-error.tsx, autonome.
 */
export default function Error({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const t = useTranslations("errorPage");
  useEffect(() => {
    console.error(error);
    // Rattrapée par cette frontière, l'erreur n'atteint jamais window.onerror : on la signale ici.
    captureClientError(error);
  }, [error]);

  return (
    <ArrivalDeadEnd title={t("title")} description={t("description")} reference={error?.digest ? t("reference", { digest: error.digest }) : null}>
      <Button type="button" variant="primary" onClick={() => reset()}>{t("retry")}</Button>
      <Button href="/" variant="secondary">{t("home")}</Button>
    </ArrivalDeadEnd>
  );
}
