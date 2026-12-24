"use client";

/* eslint-disable react-hooks/set-state-in-effect -- le compositeur se recale sur le plan et l’état du job externes */

import styles from "./examens.module.css";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Play, Check, ChevronDown } from "lucide-react";
import { Input, Panel } from "@/components/ui/primitives";
import { Button } from "@/components/ui/Button";
import { Alert } from "@/components/ui/Notice";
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

// Titres de carte de l'écran (maquette M1) : Funnel Display, jamais plus de 28 px.
const CARD_TITLE = "font-display font-medium leading-[1.15] tracking-[-0.015em] text-ink-1";
const HINT = "text-[0.8125rem] leading-[1.45] text-ink-3";

/**
 * Compositeur RÉEL : la PROPOSITION par défaut (format réel du final) suffit, le réglage fin
 * est replié derrière « Ajuster la composition ». Le champ « Mets l'accent sur… » (focus
 * GÉNÉRIQUE, facultatif) garantit 1-2 exos/QCM sur un thème sans monopoliser (qcm ET exam).
 *  - qcm  : POST /api/qcm/generate  {count, openCount, focus} (JOB)
 *  - exam : POST /api/exams/generate {count, focus} (JOB)
 *
 * Gabarit M1 : la carte du compositeur à gauche (trois lignes « libellé / réglage », puis
 * l'action), à droite le suivi de la génération (carte en couches, seulement pendant qu'elle
 * tourne) au-dessus du format détecté. `onRunningChange` dit à la page quand le bouton
 * « Générer » est remplacé par le suivi : un seul bouton plein par écran.
 */
export function ExamComposer({
  plan,
  onGenerated,
  onRunningChange,
}: {
  plan: PlanQcm | PlanExam;
  onGenerated: () => void;
  onRunningChange?: (running: boolean) => void;
}) {
  const t = useTranslations("examComposer");
  const to = useTranslations("examOutput");
  const apiT = useTranslations("api");
  const { courseId, course } = useCourse();
  const jobError = useJobError();
  const titleId = useId();
  const adjustId = useId();
  const focusHintId = useId();
  const formatId = useId();
  const isQcm = plan.kind === "qcm";
  const q = plan as PlanQcm;
  const unit = plan.kind === "exam" ? plan.unit ?? "exercice" : "exercice";
  // Le chiffre est en mono, le mot qui le suit en texte courant (comme la maquette).
  const unitSpan = (c: ReactNode) => <span className="font-sans text-[1.125rem] tracking-normal text-ink-1">{c}</span>;
  const unitKey = unit === "sujet" ? "unitTopic" : unit === "question" ? "unitQuestion" : "unitExercise";
  const unitsLabel = t(unit === "sujet" ? "unitTopics" : unit === "question" ? "unitQuestions" : "unitExercises");
  const lang = course?.language || undefined;

  const [nQcm, setNQcm] = useState(isQcm ? q.qcm : 0);
  const [nOpen, setNOpen] = useState(isQcm ? q.open : 0);
  const [nExos, setNExos] = useState(!isQcm && "exercises" in plan ? plan.exercises : 6);
  const [focus, setFocus] = useState("");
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
  // La page pose son seul bouton plein ailleurs tant que « Générer » est remplacé par le suivi.
  useEffect(() => {
    onRunningChange?.(running);
    return () => onRunningChange?.(false);
  }, [running, onRunningChange]);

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

  const usageLine = !running ? <UsageLine usage={launch.usage} now={launch.now} /> : null;
  const hasFooter = !running || !!canceledMsg || !!doneMsg || !!genError;

  return (
    <div className={styles.grid}>
      {/* Compositeur */}
      <Panel className={styles.card}>
        <section className={styles.composer} aria-labelledby={titleId}>
          <h2 id={titleId} className={cn(styles.cardTitle, CARD_TITLE)}>{t("title")}</h2>

          {/* composition : la proposition (défaut), le réglage fin replié derrière un lien */}
          <div className={styles.row}>
            <span className={styles.rowLabel}>{t("composition")}</span>
            <div className={styles.rowValue}>
              <span className="font-data text-[1.25rem] leading-[1.2] tracking-[-0.01em] tabular-nums text-ink-1">
                {isQcm ? (
                  <>{nQcm} {unitSpan(t("qcm"))}<span className="mx-2.5 font-sans text-[1.125rem] text-ink-4" aria-hidden="true">·</span>{t.rich("openCount", { count: nOpen, unit: unitSpan })}</>
                ) : (
                  <>{t.rich(unitKey, { count: nExos, unit: unitSpan })}</>
                )}
              </span>
              <button
                type="button"
                onClick={() => setAdjust((a) => !a)}
                aria-expanded={adjust}
                aria-controls={adjustId}
                className={cn(styles.textAction, "lnk")}
              >
                {t("adjust")}
                <ChevronDown className={cn("size-3.5 transition-transform duration-quick ease-out", adjust && "rotate-180")} strokeWidth={1.75} aria-hidden="true" />
              </button>
              {adjust && (
                <div id={adjustId} className={cn(styles.rowWide, "rise-in grid gap-5 pt-2")}>
                  {isQcm ? (
                    <>
                      <SliderRow label={t("qcm")} hint={t("proposed", { count: q.qcm })} ariaLabel={t("sliderLabel", { label: t("qcm").toLowerCase() })} value={nQcm} max={40} onChange={setNQcm} />
                      <SliderRow label={t("openQuestions")} hint={t("proposed", { count: q.open })} ariaLabel={t("sliderLabel", { label: t("openQuestions").toLowerCase() })} value={nOpen} max={12} onChange={setNOpen} />
                    </>
                  ) : (
                    <SliderRow label={unitsLabel} hint={t("proposed", { count: "exercises" in plan ? plan.exercises : 6 })} ariaLabel={t("sliderLabel", { label: unitsLabel.toLowerCase() })} value={nExos} min={1} max={12} onChange={setNExos} />
                  )}
                  <button type="button" onClick={proposal} className={cn(styles.textAction, "justify-self-start text-ink-2 underline decoration-line-strong underline-offset-[0.22em] transition-colors duration-quick hover:text-ink-1")}>
                    {t("backToProposal")}
                  </button>
                </div>
              )}
            </div>
          </div>

          {/* « Mets l'accent sur… » : facultatif, toujours visible (maquette M1). Vide, on génère au format détecté. */}
          <div className={styles.row}>
            <label htmlFor="exam-focus" className={styles.rowLabel}>{t("focus")}</label>
            <div className={styles.rowValue}>
              <Input
                id="exam-focus"
                type="text"
                autoComplete="off"
                value={focus}
                onChange={(e) => setFocus(e.target.value)}
                placeholder={isQcm ? t("focusQcmPlaceholder") : t("focusPlaceholder")}
                aria-describedby={focusHintId}
                lang={lang}
                className="max-w-[26rem]"
              />
              <p id={focusHintId} className={HINT}>{t("focusHint")}</p>
            </div>
          </div>

          {/* sortie : sur le site ou en PDF, au même prix */}
          <div className={styles.row}>
            <span className={styles.rowLabel}>{to("output")}</span>
            <div className={styles.rowValue}>
              <Segmented label={to("label")} options={examOutputOptions({ site: to("site"), pdf: to("pdfFromPastExam") })} value={output} onChange={chooseOutput} size="sm" />
              <p className={HINT}>{output === "pdf" ? to("pdfHint") : to("siteHint")}</p>
            </div>
          </div>

          {/* action unique, remplacée par le suivi (carte de droite) pendant la génération */}
          {hasFooter && (
            <div className={styles.actions}>
              {!running && (
                <Button variant="primary" onClick={generate} disabled={!launch.allowed}>
                  <Play className="size-3.5" strokeWidth={2} fill="currentColor" aria-hidden="true" />
                  {genError && !genError.paywall ? t("retry") : t("generate")}
                </Button>
              )}
              {canceledMsg && <p className="text-[0.875rem] text-ink-2" aria-live="polite">{canceledMsg}</p>}
              {doneMsg && (
                <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[0.875rem] text-ink-1" aria-live="polite">
                  <Check className="size-4 shrink-0 text-accent-hi" strokeWidth={2} aria-hidden="true" />
                  <span>{doneMsg}</span>
                  {doneHref && (
                    <a href={doneHref} className={cn(styles.textAction, "lnk font-medium")}>
                      {output === "pdf" || !doneHref.startsWith("/mock/") ? to("openPdf") : to("openExam")}
                    </a>
                  )}
                </p>
              )}
              {usageLine}
              {/* Refus pour solde : l'encart dit ce qui manque, la phrase brute (avec son lien) n'apparaît pas. */}
              {genError && !genError.shortfall && (
                <Alert>
                  {genError.message}
                  {genError.command && <code className="ml-1.5 rounded-xs bg-surface-2 px-1.5 py-0.5 font-mono text-[0.8rem] text-ink-1">{genError.command}</code>}
                </Alert>
              )}
              {/* Refus au clic (solde changé ailleurs) ; dès que l'indicateur sous le bouton bloque lui aussi, un seul encart. */}
              {genError?.shortfall && (running || launch.allowed) && <PaywallNotice shortfall={genError.shortfall} code={genError.code} />}
            </div>
          )}
        </section>
      </Panel>

      <div className={styles.side}>
        {/* suivi de la génération (composant unique, components/generation), en grand sur cette page */}
        {running && (
          <div className={cn(styles.layered, "rise-in")}>
            <Panel className={styles.card}>
              <GenerationProgress job={job} variant="display" />
            </Panel>
          </div>
        )}

        {/* Format détecté (réel) */}
        <Panel className={styles.card}>
          <aside aria-labelledby={formatId} className="grid gap-4">
            <h2 id={formatId} className="text-[0.8125rem] font-normal leading-[1.4] text-ink-3">{t("formatTitle")}</h2>
            <div className={styles.formatHead}>
              <p className={cn(CARD_TITLE, "text-[1.375rem]")}>{isQcm ? t("qcmFormat") : t("openFormat")}</p>
              <dl className={styles.formatDl}>
                <FormatFigure label={t("duration")}>
                  {plan.durationMin
                    ? <><Figure>{plan.durationMin}</Figure>{"\u00a0"}{t("minutes")}</>
                    : t("notSpecified")}
                </FormatFigure>
                <FormatFigure label={t("total")}>
                  <Figure>{plan.totalPoints}</Figure> {t("points")}
                </FormatFigure>
                {isQcm && (
                  <FormatFigure label={t("proposal")}>
                    <Figure>{t.rich("proposalSummary", { qcm: q.qcm, open: q.open, unit: (c) => <span className="font-sans text-[0.8125rem] tracking-normal text-ink-3">{c}</span> })}</Figure>
                  </FormatFigure>
                )}
              </dl>
            </div>
            <p className="border-t border-line pt-4 text-[0.875rem] leading-relaxed text-ink-2 [text-wrap:pretty]" lang={lang}>{plan.summary}</p>
            {!isQcm && "categories" in plan && plan.categories.length > 0 && (
              <ul className="flex flex-wrap gap-1.5">
                {plan.categories.map((c) => (
                  <li key={c} className="rounded-xs border border-line px-2 py-0.5 text-[0.75rem] leading-[1.5] text-ink-2" lang={lang}>{c}</li>
                ))}
              </ul>
            )}
          </aside>
        </Panel>
      </div>
    </div>
  );
}

/** Un chiffre du format : grand, en mono ; son unité suit en petit. */
function Figure({ children }: { children: ReactNode }) {
  return <span className="font-data text-[1.375rem] leading-none tracking-[-0.01em] tabular-nums text-ink-1">{children}</span>;
}

function FormatFigure({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid gap-1">
      <dt className="text-[0.75rem] leading-[1.4] text-ink-3">{label}</dt>
      <dd className="whitespace-nowrap text-[0.8125rem] leading-[1.2] text-ink-3">{children}</dd>
    </div>
  );
}

function SliderRow({
  label,
  hint,
  ariaLabel,
  value,
  onChange,
  min = 0,
  max,
}: {
  label: string;
  hint: string;
  ariaLabel: string;
  value: number;
  onChange: (v: number) => void;
  min?: number;
  max: number;
}) {
  return (
    // Le libellé enveloppe le curseur : toucher la ligne le prend aussi.
    <label className="grid gap-1 pointer-coarse:gap-0">
      <span className="flex items-baseline justify-between gap-3">
        <span className="flex flex-wrap items-baseline gap-x-2 text-[0.875rem] text-ink-1">
          {label}
          <span className="text-[0.8125rem] text-ink-3">{hint}</span>
        </span>
        <span className="font-data text-[0.9375rem] font-medium tabular-nums text-ink-1" aria-hidden="true">{value}</span>
      </span>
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
    </label>
  );
}
