import { ArrowRight } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Panel } from "@/components/ui/primitives";
import { StepList } from "./StepList";
import { useTranslations } from "use-intl/react";

/**
 * PREMIER LANCEMENT : un compte sans AUCUN cours. On ne montre ni tableau de bord vide ni
 * message d'erreur : on explique le produit en trois temps et on conduit au seul geste
 * possible, créer sa matière. C'est le titre de la page dans cet état (rien d'autre n'est rendu).
 */
export function FirstRunHero() {
  const t = useTranslations("dashboard");
  const steps = [
    { title: t("firstStep1Title"), desc: t("firstStep1Description") },
    { title: t("firstStep2Title"), desc: t("firstStep2Description") },
    { title: t("firstStep3Title"), desc: t("firstStep3Description") },
  ];

  return (
    <section aria-labelledby="firstrun-title">
      <Panel className="grid gap-5 p-5 sm:p-8">
        <div className="grid gap-2.5">
          <h1 id="firstrun-title" className="max-w-[36rem] break-words font-display text-[1.625rem] font-medium leading-[1.15] text-ink-1 [text-wrap:balance] sm:text-[2rem]">
            {t("firstTitle")}
          </h1>
          <p className="max-w-[36rem] text-[0.875rem] leading-[1.6] text-ink-2 [text-wrap:pretty]">{t("firstDescription")}</p>
        </div>
        <StepList steps={steps} />
        <div>
          <Button variant="primary" size="lg" href="/cours/nouveau">
            {t("firstCreate")}
            <ArrowRight className="size-4" strokeWidth={1.75} aria-hidden="true" />
          </Button>
        </div>
      </Panel>
    </section>
  );
}
