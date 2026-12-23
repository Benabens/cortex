"use client";

/* eslint-disable react-hooks/set-state-in-effect -- le compositeur se recale sur le plan et l’état du job externes */

import styles from "@/app/secondary.module.css";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Play, Check, AlertTriangle, Clock3, SlidersHorizontal, Target, ChevronDown } from "lucide-react";
import { Panel } from "@/components/ui/primitives";
import { Button } from "@/components/ui/Button";
import { GenerationProgress } from "@/components/generation/GenerationProgress";
import { useJobError } from "@/components/generation/useJobError";
import { notifyJobStarted } from "@/lib/ux/generation-tracker";
import { apiPost, useCourse, useJob, findActiveJob, JOB_ACTIVE, jobEnd, asText, type ApiError, engineCode, engineDown } from "@/lib/ux/api";
import type { PlanExam, PlanQcm } from "@/lib/ux/exams";
import { cn } from "@/lib/ux/cn";
import { PaywallNotice } from "@/components/billing/PaywallNotice";
import type { Shortfall } from "@/lib/billing/shortfall";
import { UsageLine, useLaunchUsage } from "@/components/billing/UsageIndicator";
import { useTranslations } from "use-intl/react";
import { Segmented } from "@/components/ui/Segmented";
import { examOutputOptions, useExamOutput, type ExamOutput } from "@/lib/ux/exam-output";

const V = "var(--color-accent)";


/**
 * Où ouvrir l'examen fini : QCM et questions composées (`/mock/N`) dans la sortie choisie ; un
 * examen écrit (resultPath = son fichier, scripts/run-job) n'a que son PDF, ouvert tel quel.
 */
function examHref(resultPath: string | null, output: ExamOutput, courseId: string | null): string | null {
  if (!resultPath) return null;
  if (!resultPath.startsWith("/mock/")) return resultPath;
  const qs = new URLSearchParams({ course: courseId ?? "", ...(output === "pdf" ? { sortie: "pdf" } : {}) });
  return `${resultPath}?${qs}`;
}

/**
 * Compositeur RÉEL (REFONTE ALLÉGÉE) : la PROPOSITION par défaut (format réel du final) suffit —
 * le réglage fin est REPLIÉ derrière « Ajuster la composition ». Un champ « Mets l'accent sur… »
 * (focus GÉNÉRIQUE) garantit 1-2 exos/QCM sur un thème sans monopoliser (supporté qcm ET exam).
 *  - qcm  : POST /api/qcm/generate  {count, openCount, focus} (JOB)
 *  - exam : POST /api/exams/generate {count, focus} (JOB)
 */
export function ExamComposer({ plan, onGenerated }: { plan: PlanQcm | PlanExam; onGenerated: () => void }) {
  const t = useTranslations("examComposer");
  const to = useTranslations("examOutput");
  const apiT = useTranslations("api");
  const { courseId, course } = useCourse();
  const jobError = useJobError();
  const isQcm = plan.kind === "qcm";
  const q = plan as PlanQcm;
  const unit = plan.kind === "exam" ? plan.unit ?? "exercice" : "exercice";
  // Le chiffre garde le style du total, le mot celui de l'unité (comme avant la traduction).
  const unitSpan = (c: ReactNode) => <span className="text-[0.78rem] font-normal text-ink-3">{c}</span>;
  const unitKey = unit === "sujet" ? "unitTopic" : unit === "question" ? "unitQuestion" : "unitExercise";
  const unitsLabel = t(unit === "sujet" ? "unitTopics" : unit === "question" ? "unitQuestions" : "unitExercises");

  const [nQcm, setNQcm] = useState(isQcm ? q.qcm : 0);
  const [nOpen, setNOpen] = useState(isQcm ? q.open : 0);
  const [nExos, setNExos] = useState(!isQcm && "exercises" in plan ? plan.exercises : 6);
  const [focus, setFocus] = useState("");
  const [focusOpen, setFocusOpen] = useState(false); // P-A : « Mets l'accent sur… » replié par défaut
  const [adjust, setAdjust] = useState(false);

  const [jobId, setJobId] = useState<number | null>(null);
  const [launching, setLaunching] = useState(false);
  const [genError, setGenError] = useState<{ message: string; command?: string; paywall?: boolean; code?: string | null; shortfall?: Shortfall | null } | null>(null);
  const [doneMsg, setDoneMsg] = useState<string | null>(null);
  const [canceledMsg, setCanceledMsg] = useState<string | null>(null);
  const [doneHref, setDoneHref] = useState<string | null>(null);
  // Sur le site ou en PDF : le même examen, au même prix (le PDF est compilé à la génération).
  const [output, chooseOutput] = useExamOutput();
  const job = useJob(jobId);
  const notified = useRef(false);

  const proposal = () => {
    if (isQcm) { setNQcm(q.qcm); setNOpen(q.open); }
    else if ("exercises" in plan) setNExos(plan.exercises);
  };

  // réinitialise quand le cours / plan change
  useEffect(() => {
    setNQcm(isQcm ? q.qcm : 0);
    setNOpen(isQcm ? q.open : 0);
    if (!isQcm && "exercises" in plan) setNExos(plan.exercises);
    setFocus("");
    setFocusOpen(false);
    setAdjust(false);
    setJobId(null);
    setGenError(null);
    setDoneMsg(null);
    setCanceledMsg(null);
    setDoneHref(null);
    notified.current = false;
    // Une génération lancée avant (autre onglet, page quittée, rechargement) : son suivi reprend ici.
    let alive = true;
    if (courseId) void findActiveJob(courseId, [isQcm ? "qcm" : "exam"]).then((j) => { if (alive && j) setJobId(j.id); });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [courseId, plan.kind]);

  // fin de job → refetch des examens prêts
  useEffect(() => {
    if (!job || JOB_ACTIVE.includes(job.status) || notified.current) return;
    notified.current = true;
    setJobId(null);
    const end = jobEnd(job.status);
    if (end === "failed") {
      setGenError({ message: jobError(job.error) ?? t("generationFailed") });
    } else if (end === "canceled") {
      setCanceledMsg(t("canceled"));
    } else {
      // Examen incomplet : le worker termine son étape par « ⚠ <n questions manquantes, crédits rendus> ».
      const step = asText(job.currentStep) ?? "";
      const shortfall = step.includes("⚠") ? step.slice(step.indexOf("⚠") + 1).trim() : null;
      setDoneMsg(shortfall
        ? t("doneIncomplete", { shortfall })
        : t("done"));
      setDoneHref(examHref(job.resultPath, output, courseId));
      onGenerated();
    }
  }, [job, onGenerated, output, courseId, t, jobError]);

  const running = launching || (job != null && JOB_ACTIVE.includes(job.status));
  // Même verdict que la route de génération, pour la composition affichée.
  const launch = useLaunchUsage(isQcm ? "qcm" : "exam", isQcm ? { count: nQcm, openCount: nOpen } : { count: nExos });
  const { refresh: refreshUsage } = launch;
  useEffect(() => { if (!running) refreshUsage(); }, [running, refreshUsage]);

  const generate = async () => {
    if (running) return;
    setGenError(null);
    setDoneMsg(null);
    setCanceledMsg(null);
    setDoneHref(null);
    notified.current = false;
    if (isQcm && nQcm === 0 && nOpen === 0) {
      setGenError({ message: t("empty") });
      return;
    }
    const foc = focus.trim() || undefined;
    setLaunching(true);
    try {
      const d = isQcm
        ? await apiPost<{ ok: boolean; jobId: number }>("/api/qcm/generate", courseId, { count: nQcm, openCount: nOpen, focus: foc }, (status) => apiT("httpError", { status }))
        : await apiPost<{ ok: boolean; jobId: number }>("/api/exams/generate", courseId, { count: nExos, focus: foc }, (status) => apiT("httpError", { status }));
      setJobId(d.jobId);
      notifyJobStarted();
    } catch (e) {
      const err = e as ApiError & { command?: string };
      setGenError({
        message: engineCode(err.code) ? err.message : engineDown(err) ? t("llmUnavailable", { error: err.message }) : err.message || t("startFailed"),
        paywall: err.status === 402,
        code: err.code,
        shortfall: err.shortfall ?? null,
      });
      // Le solde a bougé (autre onglet) : l'indicateur relit le verdict.
      if (err.status === 402) refreshUsage();
    } finally {
      setLaunching(false);
    }
  };

  return (
    <div className={styles.split}>
      {/* Composer */}
      <Panel className="p-6">
        <h2 className="text-[1.2rem] font-semibold leading-tight text-ink-1">{t("title")}</h2>

        {/* composition : proposition compacte (défaut) + disclosure de réglage fin */}
        <div className="mt-6 rounded-2xl border border-line bg-surface-2/40">
          <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-5">
            <span className="text-[0.82rem] text-ink-2">{t("composition")}</span>
            <span className="font-data text-[1.02rem] font-semibold tabular text-ink-1">
              {isQcm ? (
                <>{nQcm} <span className="text-[0.78rem] font-normal text-ink-3">{t("qcm")} ·</span> {t.rich("openCount", { count: nOpen, unit: unitSpan })}</>
              ) : (
                <>{t.rich(unitKey, { count: nExos, unit: unitSpan })}</>
              )}
            </span>
          </div>
          <button
            type="button"
            onClick={() => setAdjust((a) => !a)}
            aria-expanded={adjust}
            className="flex w-full items-center justify-between gap-2 border-t border-line min-h-11 px-5 py-3 text-sm text-ink-3 transition-colors hover:text-ink-1"
          >
            <span className="inline-flex items-center gap-2"><SlidersHorizontal className="size-3.5" strokeWidth={2.25} /> {t("adjust")}</span>
            <ChevronDown className={cn("size-4 transition-transform", adjust && "rotate-180")} strokeWidth={2.25} />
          </button>
          {adjust && (
            <div className="border-t border-line px-4 py-4">
              {isQcm ? (
                <div className="space-y-5">
                  <SliderRow label={t("qcm")} hint={t("proposed", { count: q.qcm })} ariaLabel={t("sliderLabel", { label: t("qcm").toLowerCase() })} color={V} value={nQcm} max={40} onChange={setNQcm} />
                  <SliderRow label={t("openQuestions")} hint={t("proposed", { count: q.open })} ariaLabel={t("sliderLabel", { label: t("openQuestions").toLowerCase() })} color={V} value={nOpen} max={12} onChange={setNOpen} />
                </div>
              ) : (
                <SliderRow label={unitsLabel} hint={t("proposed", { count: "exercises" in plan ? plan.exercises : 6 })} ariaLabel={t("sliderLabel", { label: unitsLabel.toLowerCase() })} color={V} value={nExos} min={1} max={12} onChange={setNExos} />
              )}
              <button type="button" onClick={proposal} className="mt-4 text-[0.78rem] text-ink-3 underline-offset-2 transition-colors hover:text-accent-hi hover:underline">
                {t("backToProposal")}
              </button>
            </div>
          )}
        </div>

        {/* P-A — « Mets l'accent sur… » optionnel, REPLIÉ par défaut : par défaut on génère au format
            détecté, aucun champ visible, aucune pression. Ouvert seulement si on VEUT cibler un thème. */}
        <div className="mt-3">
          <button
            type="button"
            onClick={() => setFocusOpen((o) => !o)}
            aria-expanded={focusOpen}
            aria-controls="exam-focus-panel"
            className="flex w-full items-center justify-between gap-2 min-h-11 rounded-lg px-1 py-2 text-sm text-ink-3 transition-colors hover:text-ink-1"
          >
            <span className="inline-flex min-w-0 items-center gap-2">
              <Target className="size-3.5 shrink-0" strokeWidth={2.25} />
              <span className="truncate">
                {t("focus")}
                {!focusOpen && focus.trim() && <span className="ml-1 text-accent-hi">· {focus.trim()}</span>}
              </span>
            </span>
            <ChevronDown className={cn("size-4 shrink-0 transition-transform", focusOpen && "rotate-180")} strokeWidth={2.25} />
          </button>
          {focusOpen && (
            <div id="exam-focus-panel" className="mt-1.5">
              <input
                id="exam-focus"
                value={focus}
                onChange={(e) => setFocus(e.target.value)}
                autoFocus
                placeholder={isQcm ? t("focusQcmPlaceholder") : t("focusPlaceholder")}
                aria-label={t("focus")}
                lang={course?.language || undefined}
                className="w-full rounded-lg border border-line-strong bg-surface-2/40 px-3.5 py-2.5 text-[0.9rem] text-ink-1 placeholder:text-ink-4 focus:border-[color-mix(in_oklch,var(--color-accent)_50%,transparent)] focus:outline-none focus:ring-2 focus:ring-[color-mix(in_oklch,var(--color-accent)_28%,transparent)]"
              />
              <p className="mt-1.5 text-[0.74rem] text-ink-4">{t("focusHint")}</p>
            </div>
          )}
        </div>

        {/* sortie : sur le site ou en PDF, au même prix */}
        <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
          <span className="text-[0.82rem] text-ink-2">{to("output")}</span>
          <Segmented label={to("label")} options={examOutputOptions({ site: to("site"), pdf: to("pdfFromPastExam") })} value={output} onChange={chooseOutput} size="sm" />
        </div>
        <p className="mt-1.5 text-[0.74rem] leading-relaxed text-ink-4">
          {output === "pdf"
            ? to("pdfHint")
            : to("siteHint")}
        </p>

        {/* suivi de la génération (composant unique, components/generation) */}
        {running && <GenerationProgress job={job} className="mt-5" />}

        {/* action unique, remplacée par le suivi pendant la génération */}
        <div className="mt-6 flex flex-wrap items-center gap-3">
          {!running && (
            <Button variant="primary" onClick={generate} disabled={!launch.allowed}>
              <Play className="size-4" strokeWidth={2.5} fill="currentColor" />
              {genError && !genError.paywall ? t("retry") : t("generate")}
            </Button>
          )}
          {canceledMsg && <span className="text-[0.82rem] text-ink-2" aria-live="polite">{canceledMsg}</span>}
          {doneMsg && (
            <span className="inline-flex items-center gap-1.5 text-[0.82rem] text-emerald-hi" aria-live="polite">
              <Check className="size-4" strokeWidth={2.5} /> {doneMsg}
              {doneHref && (
                <a href={doneHref} className="ml-1 font-medium text-ink-1 underline underline-offset-2">
                  {output === "pdf" || !doneHref.startsWith("/mock/") ? to("openPdf") : to("openExam")}
                </a>
              )}
            </span>
          )}
        </div>
        {!running && <UsageLine usage={launch.usage} now={launch.now} className="mt-3" />}
        {/* Refus pour solde : l'encart dit ce qui manque, la phrase brute (avec son lien) n'apparaît pas. */}
        {genError && !genError.shortfall && (
          <div role="alert" className="mt-3 flex items-start gap-2.5 rounded-lg border border-[color-mix(in_oklch,var(--color-danger)_38%,transparent)] bg-[color-mix(in_oklch,var(--color-danger)_8%,transparent)] p-3 text-[0.84rem] leading-relaxed text-ink-2">
            <AlertTriangle className="mt-0.5 size-4 shrink-0 text-danger-hi" strokeWidth={2} />
            <span>
              {genError.message}
              {genError.command && <code className="ml-1.5 rounded bg-surface-2 px-1.5 py-0.5 font-mono text-[0.78rem] text-ink-1">{genError.command}</code>}
            </span>
          </div>
        )}
        {/* Refus au clic (solde changé ailleurs) ; dès que l'indicateur sous le bouton bloque lui aussi, un seul encart. */}
        {genError?.shortfall && (running || launch.allowed) && <div className="mt-3"><PaywallNotice shortfall={genError.shortfall} code={genError.code} /></div>}
      </Panel>

      {/* Format détecté (réel) */}
      <div className="flex flex-col gap-5">
        <Panel className="p-6">
          <h2 className="text-[1.2rem] font-semibold text-ink-1">{t("formatTitle")}</h2>
          <span className="mt-2 inline-flex rounded-full border border-line bg-surface-2/50 px-2.5 py-1 text-xs font-medium text-ink-2">
            {isQcm ? t("qcmFormat") : t("openFormat")}
          </span>
          <p className="mt-3 text-[0.85rem] leading-relaxed text-ink-2" lang={course?.language || undefined}>{plan.summary}</p>

          <div className="mt-4 space-y-2 border-t border-line pt-4">
            <div className="flex items-center justify-between text-[0.82rem]">
              <span className="inline-flex items-center gap-2 text-ink-2"><Clock3 className="size-3.5 text-ink-3" strokeWidth={2.25} /> {t("duration")}</span>
              {plan.durationMin
                ? <span className="font-data tabular text-ink-1">{plan.durationMin} <span className="text-ink-3">{t("minutes")}</span></span>
                : <span className="text-ink-3">{t("notSpecified")}</span>}
            </div>
            <div className="flex items-center justify-between text-[0.82rem]">
              <span className="text-ink-2">{t("total")}</span>
              <span className="font-data tabular text-ink-1">{plan.totalPoints} <span className="text-ink-3">{t("points")}</span></span>
            </div>
            {isQcm && (
              <div className="flex items-center justify-between text-[0.82rem]">
                <span className="text-ink-2">{t("proposal")}</span>
                <span className="font-data tabular text-ink-1">{t.rich("proposalSummary", { qcm: q.qcm, open: q.open, unit: (c) => <span className="text-ink-3">{c}</span> })}</span>
              </div>
            )}
            {!isQcm && "categories" in plan && plan.categories.length > 0 && (
              <div className="flex flex-wrap gap-1.5 pt-1">
                {plan.categories.map((c) => (
                  <span key={c} className="rounded-full border border-line bg-surface-1/60 px-2 py-0.5 text-[0.7rem] text-ink-3" lang={course?.language || undefined}>{c}</span>
                ))}
              </div>
            )}
          </div>
        </Panel>
      </div>
    </div>
  );
}

function SliderRow({
  label,
  hint,
  ariaLabel,
  color,
  value,
  onChange,
  min = 0,
  max,
}: {
  label: string;
  hint: string;
  ariaLabel: string;
  color: string;
  value: number;
  onChange: (v: number) => void;
  min?: number;
  max: number;
}) {
  return (
    <div>
      <div className="mb-2 flex items-center justify-between gap-3">
        <span className="flex items-center gap-2 text-[0.88rem] text-ink-1">
          <span className="inline-block size-2.5 rounded-full" style={{ background: color }} />
          {label}
          <span className="text-[0.76rem] text-ink-4">· {hint}</span>
        </span>
        <span className="font-data text-[0.95rem] font-semibold tabular text-ink-1">{value}</span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={1}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        aria-label={ariaLabel}
        className="slider"
        style={{ ["--fill" as string]: `${((value - min) / (max - min)) * 100}%` }}
      />
    </div>
  );
}
