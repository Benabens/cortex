import { RotateCw, WifiOff } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Panel } from "@/components/ui/primitives";
import { useTranslations } from "use-intl/react";

/**
 * ÉTAT D'ERREUR DE CHARGEMENT, partagé par les écrans de données : un écran qui
 * échoue doit le DIRE et offrir une reprise — jamais rester en squelette (audit
 * de pré-lancement : l'écran de révision avalait l'erreur et chargeait à l'infini).
 * Sans `onRetry` (erreur définitive), le message reste, sans bouton.
 */
export function LoadError({ title, hint, onRetry }: { title: string; hint?: string; onRetry?: () => void }) {
  const t = useTranslations("common");
  return (
    <Panel className="flex flex-col items-center gap-2 px-6 py-10 text-center" role="alert">
      <WifiOff className="mb-1 size-5 text-danger-hi" strokeWidth={1.75} aria-hidden="true" />
      <p className="text-[0.9375rem] font-medium text-ink-1">{title}</p>
      {hint && <p className="max-w-xs text-[0.875rem] leading-normal text-ink-3">{hint}</p>}
      {onRetry && (
        <Button variant="secondary" size="sm" onClick={onRetry} className="mt-2">
          <RotateCw className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
          {t("retry")}
        </Button>
      )}
    </Panel>
  );
}
