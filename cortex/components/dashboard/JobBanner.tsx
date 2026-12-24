"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { AlertTriangle } from "lucide-react";
import { asText, useJob, useCourse, jobEnd, type Job } from "@/lib/ux/api";
import { UsageLine, useLaunchUsage, type UsageKind } from "@/components/billing/UsageIndicator";
import { PaywallNotice } from "@/components/billing/PaywallNotice";
import { shortfallFromBody, type Shortfall } from "@/lib/billing/shortfall";
import { GenerationProgress } from "@/components/generation/GenerationProgress";
import { useJobError } from "@/components/generation/useJobError";
import { Button } from "@/components/ui/Button";
import { useTranslations } from "use-intl/react";

/**
 * Suivi de la génération en cours : sonde GET /api/jobs/[id] jusqu'au statut terminal, puis
 * prévient le parent (rechargement du tableau de bord). Champs texte coercés.
 */
export function JobBanner({
  initial,
  onDone,
  className,
}: {
  initial: { id: number; type: unknown; status: string; progress: number; currentStep: unknown };
  onDone: () => void;
  className?: string;
}) {
  const t = useTranslations("dashboard");
  const job = useJob(initial.id);
  const jobError = useJobError();
  const { courseId } = useCourse();
  const current: Pick<Job, "status" | "progress"> & { type: unknown; currentStep: unknown } =
    job ?? initial;

  const end = job ? jobEnd(job.status) : null;
  const terminal = end !== null;
  // Une annulation n'est pas un échec : le bandeau disparaît comme après un succès.
  const failed = end === "failed";

  const doneNotified = useRef(false);
  useEffect(() => {
    if (terminal && !doneNotified.current) {
      doneNotified.current = true;
      onDone();
    }
  }, [terminal, onDone]);

  const [dismissed, setDismissed] = useState(false);
  const [retrying, setRetrying] = useState(false);
  // Relance refusée pour solde : l'encart d'achat reste dans le bandeau au lieu de le fermer.
  const [shortfall, setShortfall] = useState<Shortfall | null>(null);

  if (dismissed) return null;
  // Succès ou annulation → la bannière disparaît (comportement historique). Un ÉCHEC reste
  // visible avec son message : avant, le job échouait en silence.
  if (terminal && !failed) return null;

  if (failed) {
    const retry = async () => {
      setRetrying(true);
      setShortfall(null);
      try {
        const res = await fetch(`/api/jobs/${initial.id}/retry?course=${encodeURIComponent(courseId)}`, {
          method: "POST",
        });
        const lacking = res.status === 402 ? shortfallFromBody(await res.json().catch(() => null)) : null;
        if (lacking) {
          setShortfall(lacking);
          setRetrying(false);
          return;
        }
      } catch {
        /* échec réseau du retry : le parent refetch reflétera l'état réel */
      }
      setRetrying(false);
      onDone();
      setDismissed(true); // le nouveau job (s'il a démarré) réapparaîtra via le refetch parent
    };
    return (
      <div className={className}>
        <JobFailure
          type={asText(current.type)}
          message={jobError(job!.error) ?? t("generationFailedDefault")}
          retrying={retrying}
          onRetry={retry}
          onClose={() => setDismissed(true)}
        >
          {shortfall
            ? <PaywallNotice shortfall={shortfall} />
            : job && isUsageKind(job.type) && <RetryCost kind={job.type} target={job.target ?? null} />}
        </JobFailure>
      </div>
    );
  }

  // Avant le premier tour du sondeur : l'état connu par l'Accueil, sans fourchette ni étape lisible.
  const shown: Job = job ?? {
    id: initial.id,
    type: asText(initial.type) ?? "",
    status: initial.status,
    progress: initial.progress,
    currentStep: asText(initial.currentStep),
    resultPath: null,
  };
  // Au succès le bandeau s'efface : la notification de fin dit que c'est prêt, avec le lien.
  return (
    <div className={className}>
      <GenerationProgress job={shown} meanwhile={false} announceDone onCanceled={onDone} />
    </div>
  );
}

/**
 * Génération échouée : une alerte à filet rouge, ce qui a échoué, le message du moteur, les
 * deux sorties (relancer, fermer) en boutons du kit, puis ce que coûte la relance.
 */
export function JobFailure({
  type,
  message,
  retrying,
  onRetry,
  onClose,
  children,
}: {
  /** Type du job tel que le back le nomme ; null : le titre se passe de précision. */
  type: string | null;
  message: string;
  retrying: boolean;
  onRetry: () => void;
  onClose: () => void;
  /** Sous le message : le coût de la relance, ou l'encart d'achat quand elle a été refusée pour solde. */
  children?: ReactNode;
}) {
  const t = useTranslations("dashboard");
  return (
    <section
      role="alert"
      aria-label={t("generationFailedLabel")}
      className="grid gap-2 rounded-sm border border-[color-mix(in_oklch,var(--color-danger)_45%,var(--color-line))] bg-surface-1 p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <p className="flex min-w-0 items-center gap-2 text-[0.875rem] font-medium text-danger-hi">
          <AlertTriangle className="size-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
          {t("generationFailed", { type: type ?? "empty" })}
        </p>
        <div className="flex items-center gap-2">
          <Button variant="secondary" size="sm" onClick={onRetry} disabled={retrying}>{retrying ? t("retrying") : t("retry")}</Button>
          <Button variant="ghost" size="sm" onClick={onClose}>{t("close")}</Button>
        </div>
      </div>
      <p className="text-[0.8125rem] leading-[1.5] text-ink-2">{message}</p>
      {children}
    </section>
  );
}

/** Types relançables dont /api/usage sait dire le coût (l'import, gratuit, n'en a pas). */
const RETRY_KINDS: ReadonlySet<string> = new Set<UsageKind>(["exam", "qcm", "exercise", "lab-exercise", "prepare", "format", "blueprint"]);
const isUsageKind = (type: string): type is UsageKind => RETRY_KINDS.has(type);

/** Coût de la relance (une nouvelle génération, à la taille du job échoué), sous le bouton « Réessayer ». */
function RetryCost({ kind, target }: { kind: UsageKind; target: string | null }) {
  let parsed: Record<string, unknown> | null = null;
  try { parsed = target ? (JSON.parse(target) as Record<string, unknown>) : null; } catch { /* cible texte : tarif de base */ }
  const launch = useLaunchUsage(kind, parsed && typeof parsed === "object" ? parsed : null);
  return <UsageLine usage={launch.usage} now={launch.now} />;
}
