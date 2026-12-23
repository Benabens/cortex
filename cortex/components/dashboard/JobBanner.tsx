"use client";

import { useEffect, useRef, useState } from "react";
import { asText, useJob, useCourse, jobEnd, type Job } from "@/lib/ux/api";
import { UsageLine, useLaunchUsage, type UsageKind } from "@/components/billing/UsageIndicator";
import { PaywallNotice } from "@/components/billing/PaywallNotice";
import { shortfallFromBody, type Shortfall } from "@/lib/billing/shortfall";
import { GenerationProgress } from "@/components/generation/GenerationProgress";
import { useJobError } from "@/components/generation/useJobError";
import { useTranslations } from "use-intl/react";

/**
 * Bannière « génération en cours » — poll GET /api/jobs/[id] jusqu'au statut
 * terminal, puis notifie le parent (refetch du dashboard). Champs texte coercés.
 */
export function JobBanner({
  initial,
  onDone,
}: {
  initial: { id: number; type: unknown; status: string; progress: number; currentStep: unknown };
  onDone: () => void;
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
    const errMsg = jobError(job!.error) ?? t("generationFailedDefault");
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
      <section
        className="panel flex flex-col gap-2.5 p-4 sm:p-5"
        role="alert"
        aria-label={t("generationFailedLabel")}
        style={{ borderColor: "color-mix(in oklch, var(--color-danger) 45%, var(--color-line))" }}
      >
        <div className="flex items-center justify-between gap-3">
          <span
            className="inline-flex items-center gap-2.5 text-[0.9rem] font-medium"
            style={{ color: "var(--color-danger)" }}
          >
            <span aria-hidden>⚠</span>
            {t("generationFailed", { type: asText(current.type) ?? "empty" })}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={retry}
              disabled={retrying}
              className="rounded-full border border-line-strong px-3 py-1 text-[0.8rem] font-semibold text-ink-1 disabled:opacity-50"
            >
              {retrying ? t("retrying") : t("retry")}
            </button>
            <button
              type="button"
              onClick={() => setDismissed(true)}
              className="rounded-full px-3 py-1 text-[0.8rem] font-medium text-ink-3 hover:text-ink-1"
            >
              {t("close")}
            </button>
          </div>
        </div>
        <p className="text-[0.82rem] leading-relaxed text-ink-2">{errMsg}</p>
        {shortfall
          ? <PaywallNotice shortfall={shortfall} />
          : job && isUsageKind(job.type) && <RetryCost kind={job.type} target={job.target ?? null} />}
      </section>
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
  return <GenerationProgress job={shown} meanwhile={false} announceDone onCanceled={onDone} />;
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
