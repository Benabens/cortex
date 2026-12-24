"use client";

/* eslint-disable react-hooks/set-state-in-effect -- un changement d’état du job clôt explicitement la génération */

import { useEffect, useRef, useState } from "react";
import { Sparkles, ExternalLink, AlertTriangle, RotateCw } from "lucide-react";
import { SectionHeader, Skeleton } from "@/components/ui/primitives";
import { DOC_LINK, DOC_LINK_PLAIN } from "@/components/exam/doc-link";
import { cn } from "@/lib/ux/cn";
import { Button } from "@/components/ui/Button";
import { StatusLine } from "@/components/ui/Notice";
import { GenerationProgress } from "@/components/generation/GenerationProgress";
import { useApi, useCourse, useJob, findActiveJob, JOB_ACTIVE, jobEnd, apiErrorFromBody, type ApiError, engineDown } from "@/lib/ux/api";
import type { Shortfall } from "@/lib/billing/shortfall";
import { PaywallNotice } from "@/components/billing/PaywallNotice";
import { notifyJobStarted } from "@/lib/ux/generation-tracker";
import { useJobError } from "@/components/generation/useJobError";
import { examLinkFromResultPath, type LabsResp } from "@/lib/ux/training";
import { UsageLine, useLaunchUsage } from "@/components/billing/UsageIndicator";
import { useTranslations } from "use-intl/react";

/**
 * Série Labs (spécifique CS-202 — le moule « Q6 2025 » sur le vrai code des labs).
 * GET /api/labs/generate → série ; POST {lab} → JOB de génération d'un exo neuf.
 * Page quittée ou rechargée pendant la génération : le suivi reprend sur la carte de son lab.
 */
export function LabsSeries() {
  const t = useTranslations("labsSeries");
  const apiT = useTranslations("api");
  const { courseId, course } = useCourse();
  const { data, loading, error, refetch } = useApi<LabsResp>("/api/labs/generate");

  const [activeLab, setActiveLab] = useState<string | null>(null);
  const [jobId, setJobId] = useState<number | null>(null);
  const [genError, setGenError] = useState<string | null>(null);
  // Refus pour solde au clic (solde changé ailleurs) : l'encart d'achat, pas la phrase brute.
  const [shortfall, setShortfall] = useState<Shortfall | null>(null);
  const job = useJob(jobId);
  const jobError = useJobError();
  const running = jobId != null && (!job || JOB_ACTIVE.includes(job.status));
  const notified = useRef(false);
  // Même verdict que POST /api/labs/generate, pour tous les boutons « Générer » de la série.
  const launch = useLaunchUsage("lab-exercise");
  const { refresh: refreshUsage } = launch;
  useEffect(() => { if (!running) refreshUsage(); }, [running, refreshUsage]);

  // Un exercice de lab lancé avant (page quittée, rechargement) : son suivi reprend sur sa carte.
  useEffect(() => {
    setJobId(null); setActiveLab(null);
    let alive = true;
    if (courseId) void findActiveJob(courseId, ["lab-exercise"]).then((j) => {
      if (!alive || !j) return;
      notified.current = false;
      setActiveLab(labOfTarget(j.target));
      setJobId(j.id);
    });
    return () => { alive = false; };
  }, [courseId]);

  useEffect(() => {
    if (!job || JOB_ACTIVE.includes(job.status) || notified.current) return;
    notified.current = true;
    const end = jobEnd(job.status);
    if (end === "failed") {
      setGenError(jobError(job.error) ?? t("jobFailed"));
      setJobId(null);
      setActiveLab(null);
    } else if (end === "canceled") {
      setJobId(null);
      setActiveLab(null);
    } else {
      refetch();
    }
  }, [job, refetch, t, jobError]);

  const generate = async (labId: string) => {
    if (running) return;
    setGenError(null);
    setShortfall(null);
    setActiveLab(labId);
    notified.current = false;
    try {
      const res = await fetch(`/api/labs/generate?course=${encodeURIComponent(courseId)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ lab: labId }),
      });
      const d = await res.json().catch(() => null);
      if (!res.ok) throw apiErrorFromBody(res.status, apiT("httpError", { status: res.status }), d);
      setJobId(d.jobId);
      // Un exercice déjà en cours pour ce cours : la route rend le sien, son suivi va sur sa carte.
      if (d.existing) setActiveLab(null);
      notifyJobStarted();
    } catch (e) {
      const err = e as ApiError;
      setActiveLab(null);
      if (err.shortfall) {
        setShortfall(err.shortfall);
        refreshUsage();
        return;
      }
      setGenError(
        engineDown(err)
          ? t("llmUnavailable")
          : err.message || t("startFailed")
      );
      setActiveLab(null);
    }
  };

  const doneLink = job && !JOB_ACTIVE.includes(job.status) ? examLinkFromResultPath(job.resultPath, courseId) : null;
  // La carte qui suit le job : celle du clic, sinon celle de son lab (job repris, ou déjà en cours).
  const shownLab = activeLab ?? labOfTarget(job?.target ?? null);

  return (
    <section>
      <SectionHeader title={t("title")} hint={t("hint")} />
      {loading ? (
        <div className="grid gap-2" aria-busy="true" aria-label={t("loading")}>
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-11 rounded-sm" />
          ))}
        </div>
      ) : error || !data ? (
        <div role="alert" className="grid justify-items-start gap-2 border-t border-line pt-3">
          <p className="flex items-center gap-2 text-[0.875rem] leading-[1.45] text-ink-2">
            <AlertTriangle className="size-4 shrink-0 text-danger-hi" strokeWidth={2} aria-hidden="true" />
            {t("loadFailed")}
          </p>
          <Button variant="secondary" size="sm" onClick={refetch}>
            <RotateCw className="size-3.5" strokeWidth={2} aria-hidden="true" />
            {t("retry")}
          </Button>
        </div>
      ) : (
        <>
          {shortfall && (running || launch.allowed)
            ? <PaywallNotice shortfall={shortfall} className="mb-2" />
            : !running && <UsageLine usage={launch.usage} now={launch.now} className="mb-2" />}
          {/* Une ligne par lab : son nom, ce qui existe déjà, le bouton. Le suivi s'ouvre sous sa ligne. */}
          <ul>
            {data.series.map(({ lab, exams }) => {
              const isActive = shownLab === lab.id;
              return (
                <li key={lab.id} className="grid gap-2.5 border-t border-line py-2.5">
                  <div className="flex items-center gap-3">
                    <div className="min-w-0 flex-1">
                      <h3 className="truncate text-[0.875rem] font-medium leading-[1.3] text-ink-1" lang={course?.language || undefined} title={lab.label}>{lab.label}</h3>
                      <p className="text-[0.8125rem] leading-[1.35] text-ink-3">
                        {exams.length > 0 ? t("generated", { count: exams.length }) : t("none")}
                      </p>
                    </div>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => generate(lab.id)}
                      loading={isActive && running}
                      disabled={(running && !isActive) || (!running && !launch.allowed)}
                      className="shrink-0"
                    >
                      {!(isActive && running) && <Sparkles className="size-3.5" strokeWidth={2} aria-hidden="true" />}
                      {t("generate")}
                    </Button>
                  </div>
                  {isActive && running && <GenerationProgress job={job} meanwhile={false} />}
                  {isActive && doneLink && (
                    <a href={doneLink} target="_blank" rel="noopener noreferrer" className={cn(DOC_LINK, DOC_LINK_PLAIN, "justify-self-start")}>
                      {t("openPdf")}
                      <ExternalLink className="size-3.5" strokeWidth={2} aria-hidden="true" />
                    </a>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}
      {genError && <StatusLine tone="error" className="mt-3">{genError}</StatusLine>}
    </section>
  );
}

/** Le lab d'un job « lab-exercise », lu dans sa cible (`{lab, topic?}`, app/api/labs/generate). */
function labOfTarget(target: string | null): string | null {
  try {
    const lab = (JSON.parse(target ?? "{}") as { lab?: unknown }).lab;
    return typeof lab === "string" && lab ? lab : null;
  } catch {
    return null;
  }
}
