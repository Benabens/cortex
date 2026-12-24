import { Button } from "@/components/ui/Button";

type Tr = (key: string, values?: Record<string, string | number>) => string;

/**
 * Les deux façons d'avoir la méthode, sous le verrou de la page Méthode et du Semestre : Pro
 * (crédits mensuels + méthode) ou la méthode seule en paiement unique. `price` est le prix de
 * l'offre déjà formaté ; null (offre absente) → seul le choix Pro, sans mention de l'accès à vie.
 * Chaque CTA mène à la carte de l'offre sur /compte (ancre `#offre-<plan>`).
 */
export function MethodPaywall({ t, price }: { t: Tr; price: string | null }) {
  return (
    <div className="flex w-full flex-col divide-y divide-line border-t border-line">
      <div className="flex flex-col items-start gap-1.5 py-4 last:pb-0">
        <h3 className="text-[0.9375rem] font-medium text-ink-1">{t("proTitle")}</h3>
        <p className="text-[0.875rem] leading-[1.55] text-ink-2">{t("proBody")}</p>
        <Button variant="primary" size="sm" href="/compte#offre-pro_monthly">{t("proCta")}</Button>
      </div>
      {price && (
        <div className="flex flex-col items-start gap-1.5 pt-4">
          <h3 className="text-[0.9375rem] font-medium text-ink-1">{t("lifetimeTitle")}</h3>
          <p className="text-[0.875rem] leading-[1.55] text-ink-2">{t("lifetimeBody")}</p>
          <p className="font-data text-[0.875rem] font-medium text-ink-1">{t("lifetimePrice", { price })}</p>
          <Button variant="secondary" size="sm" href="/compte#offre-methode_lifetime">{t("lifetimeCta")}</Button>
        </div>
      )}
    </div>
  );
}

/** Compte qui a acheté la méthode : une ligne discrète, aucun bouton d'achat. */
export function LifetimeAccessNote({ t }: { t: Tr }) {
  return <p className="text-[0.8125rem] font-medium text-ink-3">{t("owned")}</p>;
}
