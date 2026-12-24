"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Check, ChevronRight, X } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { StatusLine } from "@/components/ui/Notice";
import { SafeHtml } from "@/components/ui/SafeHtml";
import { MathText } from "@/components/ui/MathText";
import { Textarea } from "@/components/ui/primitives";
import { cn } from "@/lib/ux/cn";
import { UsageLine, useLaunchUsage } from "@/components/billing/UsageIndicator";
import { PaywallNotice } from "@/components/billing/PaywallNotice";
import { shortfallFromBody, type Shortfall } from "@/lib/billing/shortfall";
import { GenerationProgress } from "@/components/generation/GenerationProgress";
import { useJobError } from "@/components/generation/useJobError";
import { webAssistJobs, jobEnd, jobInUrl, rememberJobInUrl, useJob, withCourse } from "@/lib/ux/api";
import { notifyJobStarted } from "@/lib/ux/generation-tracker";
import { questionOfTarget, statementOfTarget } from "@/lib/ux/generation";
import { useFmt } from "@/lib/i18n/use-fmt";
import type { CheckResult } from "@/lib/check-solution";
import { useTranslations } from "use-intl/react";

/**
 * `inline` : une question parmi d'autres dans un examen (bouton secondaire, barème en encadré).
 * `focus` : l'exercice est le sujet de l'écran (entraînement) : « Vérifier ma réponse » est le bouton
 * plein, la correction se lit sans carte avec sa note en grand, l'adresse garde l'exercice (pas sa
 * correction, retrouvée par son énoncé).
 */
export type OpenResponseVariant = "inline" | "focus";

/**
 * Réponse rédigée et sa correction par critères. La correction est un JOB (POST /api/check-solution,
 * lib/check-job) qui porte la question corrigée : quitter la page ou recharger ne la perd plus. Au
 * retour, la question reprend le suivi de sa correction en cours ; une correction prête est relue
 * par son job (`?job=`, lien de la notification de fin), réponse comprise.
 */
export function OpenResponse({ questionId, examId, statement, courseId, graded, solution, solutionContent, part, onChecked, language, variant = "inline" }: {
  questionId: number;
  /** Examen de la question (questions ouvertes de /mock) : la correction la retrouve au retour sur la page. */
  examId?: number;
  statement: string;
  courseId: string;
  graded: boolean;
  /** Corrigé en HTML produit par le serveur, formules comprises (texToHtml katex : questions ouvertes de /mock). */
  solution: string | null;
  /** Corrigé déjà rendu par la vue (question composée), à la place de `solution`. */
  solutionContent?: ReactNode;
  /** Réponse courte d'une question composée : corrigée sur son barème (lu côté serveur). */
  part?: { examId: number; partId: number };
  /** Points obtenus à la vérification (score de l'examen à questions composées). */
  onChecked?: (score: { earned: number; total: number }) => void;
  language?: string;
  variant?: OpenResponseVariant;
}) {
  const t = useTranslations("openResponse");
  const jobErrorText = useJobError();
  const focus = variant === "focus";
  const [answer, setAnswer] = useState("");
  const [jobId, setJobId] = useState<number | null>(null);
  const [launching, setLaunching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Refus pour solde au clic (solde changé ailleurs) : l'encart d'achat, pas la phrase brute.
  const [shortfall, setShortfall] = useState<Shortfall | null>(null);
  const job = useJob(jobId);
  const end = job ? jobEnd(job.status) : null;
  const check = end === "done" ? job?.check ?? null : null;
  const checking = launching || (job != null && end === null);
  const failed = end === "failed" || (end === "done" && !check) ? jobErrorText(job?.error) ?? t("failed") : null;
  const instanceId = useId();
  const textareaId = `open-response-${questionId}-${instanceId}`;
  // Même verdict que POST /api/check-solution (aide) : bouton coupé avant le clic, raison affichée.
  const launch = useLaunchUsage("check");
  const { refresh: refreshUsage } = launch;
  // Coût lu dans le verdict (/api/usage) ; inconnu tant qu'il n'est pas lu : rien d'annoncé plutôt qu'un chiffre en dur.
  const cost = launch.usage?.costCredits ?? 0;
  // Une ligne par question : on ne la montre que quand elle compte (bloqué, ou presque à court).
  const showUsage = launch.usage && (!launch.allowed || (launch.usage.remaining !== null && launch.usage.remaining <= 5));

  // La question corrigée, portée par le job : c'est par elle que la page la retrouve.
  const question = part ? { examId: part.examId, questionId: part.partId } : examId != null ? { examId, questionId } : null;
  const qKey = question ? `${question.examId}:${question.questionId}` : null;

  // Retour sur la page : la dernière correction de CETTE question, en cours ou finie (pendant
  // l'absence, avant un rechargement), et ses points dans le score ; sinon celle de l'adresse.
  // Exercice d'entraînement (`focus`, sans question d'examen) : sa correction se retrouve par son énoncé.
  const sentStatement = statement.trim();
  useEffect(() => {
    if (!courseId || (!qKey && !focus)) return;
    let alive = true;
    const mine = (target: string | null | undefined) => {
      if (!qKey) return statementOfTarget(target) === sentStatement;
      const q = questionOfTarget(target);
      return !!q && `${q.examId}:${q.questionId}` === qKey;
    };
    void (async () => {
      const last = (await webAssistJobs(courseId, "check")).find((j) => mine(j.target));
      if (last) { if (alive) setJobId(last.id); return; }
      // L'adresse de l'entraînement désigne l'exercice, jamais sa correction.
      if (!qKey) return;
      const linked = jobInUrl(courseId);
      if (!linked) return;
      const j = await fetch(withCourse(`/api/jobs/${linked}`, courseId)).then((r) => (r.ok ? r.json() : null)).catch(() => null) as { id: number; type: string; target: string | null } | null;
      if (alive && j?.type === "check" && mine(j.target)) setJobId(j.id);
    })();
    return () => { alive = false; };
  }, [qKey, courseId, focus, sentStatement]);

  // Correction reprise : la réponse corrigée revient dans le champ (une fois par job, au rendu).
  const [restored, setRestored] = useState<number | null>(null);
  if (job && restored !== job.id) {
    setRestored(job.id);
    if (!answer) setAnswer(sentAnswer(job.target));
  }

  // Correction prête : ses points comptent dans le score (examen à questions composées), une fois.
  const reported = useRef<number | null>(null);
  useEffect(() => {
    if (!check || !job || reported.current === job.id) return;
    reported.current = job.id;
    onChecked?.(check.score);
  }, [check, job, onChecked]);

  async function verifyAnswer() {
    if (!answer.trim() || checking) return;
    setLaunching(true);
    setError(null);
    setShortfall(null);
    setJobId(null);
    try {
      const response = await fetch(`/api/check-solution?course=${encodeURIComponent(courseId)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(part ? { examId: part.examId, partId: part.partId, answer } : { statement, answer, ...question }),
      });
      const data = await response.json().catch(() => null) as { jobId?: number; error?: string } | null;
      const lacking = response.status === 402 ? shortfallFromBody(data) : null;
      if (lacking) setShortfall(lacking);
      else if (!response.ok || !data?.jobId) setError(data?.error ?? t("failed"));
      else {
        setJobId(data.jobId);
        // Entraînement : l'adresse garde l'exercice (son job), un rechargement doit le retrouver lui.
        if (!focus) rememberJobInUrl(data.jobId, courseId);
        notifyJobStarted();
      }
    } catch {
      setError(t("failed"));
    } finally {
      setLaunching(false);
      refreshUsage();
    }
  }

  // Habillage en utilitaires seulement (pas de module CSS) : ce composant est aussi rendu par les tests node.
  return (
    <div className={focus ? "grid justify-items-start gap-2.5" : "mt-4"}>
      <label htmlFor={textareaId} className={cn("block text-[0.8125rem] font-medium text-ink-2", !focus && "mb-1.5")}>
        {t("label")}
      </label>
      <Textarea
        id={textareaId}
        // 16 px au doigt : en dessous, iOS zoome sur le champ dès qu'on y entre.
        className={cn("pointer-coarse:text-[1rem]", focus && "min-h-[6.5rem]")}
        rows={focus ? 5 : 4}
        placeholder={t(focus ? "placeholderPractice" : "placeholder")}
        value={answer}
        onChange={(e) => {
          setAnswer(e.target.value);
          // Réponse modifiée : la correction affichée n'est plus la sienne.
          setJobId(null);
          setError(null);
        }}
        readOnly={graded || checking}
      />
      <div className={cn("flex flex-wrap items-center gap-x-3 gap-y-1.5", !focus && "mt-2.5")}>
        <Button type="button" variant={focus ? "primary" : "secondary"} size={focus ? "md" : "sm"} onClick={verifyAnswer} disabled={!answer.trim() || checking || !launch.allowed}>
          {checking ? t("checking") : cost > 0 ? t("checkWithCost", { credits: cost }) : t("check")}
        </Button>
        {/* Correction affichée à l'entraînement : son titre dit déjà ce que c'est. */}
        {!(focus && check) && <span className="text-[0.8125rem] leading-[1.4] text-ink-3">{t("criteriaHint")}</span>}
      </div>
      {/* Une aide : elle ne s'annule pas (son prix est réglé au lancement). */}
      {checking && <GenerationProgress job={job} cancelable={false} meanwhile={false} className={focus ? "w-full" : "mt-3"} />}
      {shortfall && launch.allowed
        ? <PaywallNotice shortfall={shortfall} className={focus ? undefined : "mt-2"} />
        : showUsage && <UsageLine usage={launch.usage} now={launch.now} className={focus ? undefined : "mt-2"} showCost={false} />}
      {(error ?? failed) && <StatusLine tone="error" className={focus ? undefined : "mt-2"}>{error ?? failed}</StatusLine>}
      {check && <CheckRubric check={check} language={language} variant={variant} />}
      {graded && (solution || solutionContent) && (
        <details className="group mt-3" open>
          <summary className="flex min-h-11 w-fit cursor-pointer list-none items-center gap-1.5 rounded-xs text-[0.875rem] font-medium text-accent-hi focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-hi [&::-webkit-details-marker]:hidden">
            <ChevronRight className="size-4 transition-transform duration-quick ease-out group-open:rotate-90 motion-reduce:transition-none" strokeWidth={2} aria-hidden="true" />
            {t("solution")}
          </summary>
          <div lang={language}>{solution
            ? <SafeHtml className="prose-exam text-[0.9375rem] leading-[1.6] text-ink-2" html={solution} math />
            : <div className="prose-exam text-[0.9375rem] leading-[1.6] text-ink-2">{solutionContent}</div>}</div>
        </details>
      )}
    </div>
  );
}

/**
 * La correction par critères : la note, un critère par ligne (atteint ou non, ses points, pourquoi),
 * puis le retour. `focus` : sans carte, lignes fines et note en grand (la même figure que le score
 * d'un examen, components/exam/ExamPieces ScoreSummary, écrite en utilitaires pour les tests node).
 */
export function CheckRubric({ check, language, variant = "inline" }: { check: CheckResult; language?: string; variant?: OpenResponseVariant }) {
  const t = useTranslations("openResponse");
  const f = useFmt();
  const score = t("score", { earned: check.score.earned, total: check.score.total });
  if (variant === "focus") {
    return (
      <section className="rise-in grid w-full gap-4 border-t border-line pt-6" aria-label={t("rubricLabel")}>
        <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2">
          <h3 className="text-[1.0625rem] font-medium leading-[1.2] text-ink-1">{t("criteriaHint")}</h3>
          <p className="font-data tabular text-[2rem] font-medium leading-none tracking-[-0.02em] text-ink-1">
            <span aria-hidden="true">{f.number(check.score.earned)} <span className="text-[1.125rem] tracking-normal text-ink-3">/ {f.number(check.score.total)}</span></span>
            <span className="sr-only">{score}</span>
          </p>
        </div>
        {/* Critères et retour : écrits par la correction dans la langue du cours ; le reste est l'interface. */}
        <ul lang={language}>
          {check.criteria.map((criterion, index) => (
            <li key={`${criterion.label}-${index}`} className="grid grid-cols-[1.375rem_minmax(0,1fr)_auto] items-start gap-x-3 border-t border-line py-[0.7rem] text-[0.9375rem] leading-[1.5]">
              <span
                aria-hidden="true"
                className={cn(
                  "mt-px grid size-5 place-items-center rounded-full",
                  criterion.achieved ? "bg-accent text-white" : "border border-line-strong text-ink-3",
                )}
              >
                {criterion.achieved ? <Check className="size-3" strokeWidth={3} /> : <X className="size-3" strokeWidth={2.5} />}
              </span>
              <div className="min-w-0">
                <strong className="font-medium text-ink-1"><MathText text={criterion.label} /></strong>
                <p className="mt-0.5 text-[0.875rem] text-ink-2"><MathText text={criterion.justification} /></p>
              </div>
              <span className="font-data tabular text-[0.8rem] leading-[1.875] text-ink-2">{criterion.achieved ? f.number(criterion.points) : 0} / {f.number(criterion.points)}</span>
            </li>
          ))}
        </ul>
        <p className="border-t border-line pt-4 text-[0.9375rem] leading-[1.6] text-ink-2" lang={language}><MathText text={check.feedback} /></p>
      </section>
    );
  }
  return (
    <section className="rise-in mt-4 rounded-sm border border-line bg-wash p-4" aria-label={t("rubricLabel")}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <strong className="text-[0.9375rem] font-semibold text-ink-1">{t("rubric")}</strong>
        <span className="font-data text-[0.875rem] font-medium text-accent-hi">{score}</span>
      </div>
      {/* Critères et retour : écrits par la correction dans la langue du cours ; le reste est l'interface. */}
      <ul className="mt-3 grid gap-3" lang={language}>
        {check.criteria.map((criterion, index) => (
          <li key={`${criterion.label}-${index}`} className="flex items-start gap-2.5 text-[0.875rem] leading-[1.5]">
            <span
              aria-hidden="true"
              className={cn(
                "mt-0.5 grid size-[1.125rem] shrink-0 place-items-center rounded-full",
                criterion.achieved ? "bg-accent/15 text-accent-hi" : "bg-danger/12 text-danger-hi",
              )}
            >
              {criterion.achieved ? <Check className="size-3" strokeWidth={3} /> : <X className="size-3" strokeWidth={3} />}
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap justify-between gap-x-3">
                <strong className="font-medium text-ink-1"><MathText text={criterion.label} /></strong>
                <span className="shrink-0 font-data text-[0.8125rem] text-ink-2">{criterion.achieved ? criterion.points : 0} / {criterion.points}</span>
              </div>
              <p className="mt-0.5 text-ink-2"><MathText text={criterion.justification} /></p>
            </div>
          </li>
        ))}
      </ul>
      <p className="mt-3 border-t border-line-soft pt-3 text-[0.875rem] leading-[1.55] text-ink-2" lang={language}><MathText text={check.feedback} /></p>
    </section>
  );
}

/** La réponse envoyée à la correction, relue dans la cible du job. */
function sentAnswer(target: string | null | undefined): string {
  try {
    return String((JSON.parse(target ?? "{}") as { answer?: unknown }).answer ?? "");
  } catch {
    return "";
  }
}
