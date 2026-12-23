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
      <div className="flex flex-col items-start gap-1.5 py-4">
        <h3 className="text-[0.95rem] font-semibold text-ink-1">{t("proTitle")}</h3>
        <p className="text-[0.88rem] leading-relaxed text-ink-2">{t("proBody")}</p>
        <Button variant="primary" size="sm" href="/compte#offre-pro_monthly">{t("proCta")}</Button>
      </div>
      {price && (
        <div className="flex flex-col items-start gap-1.5 pt-4">
          <h3 className="text-[0.95rem] font-semibold text-ink-1">{t("lifetimeTitle")}</h3>
          <p className="text-[0.88rem] leading-relaxed text-ink-2">{t("lifetimeBody")}</p>
          <p className="text-[0.88rem] font-medium tabular-nums text-ink-1">{t("lifetimePrice", { price })}</p>
          <Button variant="secondary" size="sm" href="/compte#offre-methode_lifetime">{t("lifetimeCta")}</Button>
        </div>
      )}
    </div>
  );
}

/** Compte qui a acheté la méthode : une ligne discrète, aucun bouton d'achat. */
export function LifetimeAccessNote({ t }: { t: Tr }) {
  return <p className="mt-3 text-[0.82rem] font-medium text-ink-3">{t("owned")}</p>;
}
