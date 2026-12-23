"use client";

/* eslint-disable react-hooks/set-state-in-effect -- les effets reprennent et clôturent un job d’analyse externe */

import { useEffect, useRef, useState } from "react";
import { RefreshCw, Check, ScanLine, AlertTriangle } from "lucide-react";
import { cn } from "@/lib/ux/cn";
import { apiPost, useCourse, useJob, JOB_ACTIVE, jobEnd, asText, engineDown, type ApiError } from "@/lib/ux/api";
import { UsageLine, useLaunchUsage } from "@/components/billing/UsageIndicator";
import { PaywallNotice } from "@/components/billing/PaywallNotice";
import type { Shortfall } from "@/lib/billing/shortfall";
import { useTranslations } from "use-intl/react";
import { useShowJob } from "@/components/generation/useShowJob";

type Phase = "idle" | "running" | "done" | "error";

/**
 * Ré-analyse RÉELLE des annales : POST /api/program/analyze → job → poll
 * /api/jobs/[id]. Reprend un job d'analyse déjà actif au chargement (GET).
 * Erreur 412/503 (moteur LLM absent, corpus non ingéré) affichée clairement.
 */
export function ReanalyzeButton({ onDone }: { onDone: () => void }) {
  const t = useTranslations("reanalyzeButton");
  const apiT = useTranslations("api");
  const { courseId } = useCourse();
  const [phase, setPhase] = useState<Phase>("idle");
  const [jobId, setJobId] = useState<number | null>(null);
  const [errMsg, setErrMsg] = useState<string | null>(null);
  // Refus pour solde au clic : l'encart d'achat, pas la phrase brute.
  const [shortfall, setShortfall] = useState<Shortfall | null>(null);
  // Même verdict que POST /api/program/analyze : coût annoncé, bouton coupé si le solde ne suffit pas.
  const launch = useLaunchUsage("blueprint");
  const job = useJob(jobId);
  // L'analyse est suivie ici : la pastille ne la répète pas, sa fin n'est pas notifiée en double.
  useShowJob(jobId, !job || JOB_ACTIVE.includes(job.status));
  const notified = useRef(false);

  // Reprise : un job d'analyse tourne peut-être déjà (reload de page).
  useEffect(() => {
    let stop = false;
    setPhase("idle");
    setJobId(null);
    setErrMsg(null);
    notified.current = false;
    fetch(`/api/program/analyze?course=${encodeURIComponent(courseId)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!stop && d?.active?.id) {
          setJobId(d.active.id);
          setPhase("running");
        }
      })
      .catch(() => {});
    return () => {
      stop = true;
    };
  }, [courseId]);

  // Fin de job → refetch du programme.
  useEffect(() => {
    if (!job || JOB_ACTIVE.includes(job.status)) return;
    if (notified.current) return;
    notified.current = true;
    const end = jobEnd(job.status);
    if (end === "failed") {
      setPhase("error");
      setErrMsg(asText(job.error) ?? t("failed"));
    } else if (end === "canceled") {
      setPhase("idle");
    } else {
      setPhase("done");
      onDone();
      setTimeout(() => setPhase("idle"), 4000);
    }
  }, [job, onDone, t]);

  const run = async () => {
    if (phase === "running") return;
    setErrMsg(null);
    setShortfall(null);
    setPhase("running");
    notified.current = false;
    try {
      const d = await apiPost<{ ok: boolean; jobId: number }>("/api/program/analyze", courseId, undefined, (status) => apiT("httpError", { status }));
      setJobId(d.jobId);
    } catch (e) {
      const err = e as ApiError;
      if (err.shortfall) {
        setPhase("idle");
        setShortfall(err.shortfall);
        launch.refresh();
        return;
      }
      setPhase("error");
      setErrMsg(
        engineDown(err) || err.code === "corpus_not_ingested"
          ? t("startFailedWithReason", { reason: err.message })
          : err.message || t("startFailed")
      );
    }
  };

  const step = job && JOB_ACTIVE.includes(job.status) ? asText(job.currentStep) : null;

  return (
    <div className="flex flex-col items-end gap-1.5">
      <button
        type="button"
        onClick={run}
        disabled={phase === "running" || (phase !== "done" && !launch.allowed)}
        className={cn(
          "relative inline-flex h-11 items-center gap-2 rounded-full border px-4 text-sm font-medium transition-colors",
          "focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2 disabled:cursor-not-allowed",
          phase === "done"
            ? "border-[color-mix(in_oklch,var(--color-emerald)_45%,transparent)] text-emerald-hi"
            : phase === "error"
              ? "border-[color-mix(in_oklch,var(--color-danger)_45%,transparent)] text-danger-hi"
              : "border-line-strong bg-surface-2 text-ink-1 edge-top hover:bg-surface-3"
        )}
      >
        {phase === "running" && <ScanLine className="size-4 animate-pulse text-accent-hi" strokeWidth={2.25} />}
        {phase === "idle" && <RefreshCw className="size-4" strokeWidth={2.25} />}
        {phase === "done" && <Check className="size-4" strokeWidth={2.5} />}
        {phase === "error" && <AlertTriangle className="size-4" strokeWidth={2.25} />}
        <span aria-live="polite">
          {phase === "idle" && t("idle")}
          {phase === "running" && (job ? t("running", { progress: job.progress }) : t("starting"))}
          {phase === "done" && t("done")}
          {phase === "error" && t("error")}
        </span>
      </button>
      {phase === "idle" && (shortfall && launch.allowed
        ? <PaywallNotice shortfall={shortfall} className="max-w-xs" />
        : <UsageLine usage={launch.usage} now={launch.now} className="max-w-xs" />)}
      {(step || errMsg) && (
        <p
          className={cn("max-w-xs text-right text-[0.74rem]", errMsg ? "text-danger-hi" : "text-ink-3")}
          aria-live="polite"
        >
          {errMsg ?? step}
        </p>
      )}
    </div>
  );
}
