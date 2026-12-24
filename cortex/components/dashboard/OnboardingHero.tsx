import { ArrowRight } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Panel } from "@/components/ui/primitives";
import { StepList } from "./StepList";
import { useTranslations } from "use-intl/react";

/**
 * État « cours non préparé » : tient la place de la priorité quand le back n'a rien
 * d'actionnable (analyzed=false ou données inutilisables). Ce que c'est, pourquoi c'est vide,
 * et le seul geste pour démarrer : préparer le cours.
 */
export function OnboardingHero({ courseName }: { courseName: string }) {
  const t = useTranslations("dashboard");
  const steps = [
    { title: t("onboardingStep1Title"), desc: t("onboardingStep1Description") },
    { title: t("onboardingStep2Title"), desc: t("onboardingStep2Description") },
    { title: t("onboardingStep3Title"), desc: t("onboardingStep3Description") },
  ];

  return (
    <section aria-labelledby="onboarding-title">
      <Panel className="grid gap-5 p-5 sm:p-6">
        <div className="grid gap-2">
          <h2 id="onboarding-title" className="max-w-[36rem] break-words font-display text-[1.5rem] font-medium leading-[1.15] text-ink-1 [text-wrap:balance] sm:text-[1.75rem]">
            {t("onboardingTitle", { courseName })}
          </h2>
          <p className="max-w-[36rem] text-[0.875rem] leading-[1.6] text-ink-2 [text-wrap:pretty]">{t("onboardingDescription")}</p>
        </div>
        <StepList steps={steps} />
        <div>
          <Button variant="primary" href="/sources">
            {t("prepare")}
            <ArrowRight className="size-4" strokeWidth={1.75} aria-hidden="true" />
          </Button>
        </div>
      </Panel>
    </section>
  );
}
