import { ArrivalDeadEnd } from "@/components/arrivee/ArrivalDeadEnd";
import { Button } from "@/components/ui/Button";
import { getT } from "@/lib/i18n/server";

/**
 * 404 : page introuvable. Dans la coquille quand on est connecté, pleine page sinon
 * (components/arrivee/ArrivalDeadEnd). Une seule sortie : l'accueil. Server Component.
 */
export default async function NotFound() {
  const t = await getT("notFound");
  return (
    // i18n-allow: code HTTP, identique dans toutes les langues
    <ArrivalDeadEnd code="404" title={t("title")} description={t("description")}>
      <Button href="/" variant="primary">{t("home")}</Button>
    </ArrivalDeadEnd>
  );
}
