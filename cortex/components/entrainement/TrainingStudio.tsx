"use client";

/* eslint-disable react-hooks/set-state-in-effect -- les effets réinitialisent le studio au changement de cours et lisent le lien profond */

import { useEffect, useRef, useState } from "react";
import { AlertTriangle, Check, ChevronRight, Eye, FileText, Gauge, Lightbulb, PencilLine, Sparkles, Target, X } from "lucide-react";
import { EmptyState, Panel, Row, Skeleton } from "@/components/ui/primitives";
import { Button, IconButton } from "@/components/ui/Button";
import { Alert, StatusLine } from "@/components/ui/Notice";
import { TwoPane } from "@/components/ui/TwoPane";
import { ImageTextArea } from "@/components/ui/ImageTextArea";
import { SafeHtml } from "@/components/ui/SafeHtml";
import { MathText } from "@/components/ui/MathText";
import { OpenResponse } from "@/components/exam/OpenResponse";
import { DOC_LINK, DOC_LINK_LEAD, DOC_LINK_PLAIN } from "@/components/exam/doc-link";
import { GenerationProgress } from "@/components/generation/GenerationProgress";
import { useJobError } from "@/components/generation/useJobError";
import { notifyJobStarted } from "@/lib/ux/generation-tracker";
import { apiPost, useApi, useCourse, useJob, findActiveJob, JOB_ACTIVE, jobEnd, jobInUrl, rememberJobInUrl, webAssistJobs, apiErrorFromBody, type ApiError, engineDown } from "@/lib/ux/api";
import type { Shortfall } from "@/lib/billing/shortfall";
import { PaywallNotice } from "@/components/billing/PaywallNotice";
import {
  FEEDBACK_OPTIONS,
  drillStatementText,
  examLinkFromResultPath,
  statementSize,
  type Drill,
  type DrillListResp,
  type StatementSize,
} from "@/lib/ux/training";
import { cn } from "@/lib/ux/cn";
import { UsageLine, useLaunchUsage } from "@/components/billing/UsageIndicator";
import { useTranslations } from "use-intl/react";

/**
 * Entraînement, en deux panneaux (maquette M4 dans la coquille) : à gauche le studio de génération,
 * à droite l'exercice actif. Au téléphone : le studio seul, puis l'exercice seul et son retour.
 *
 * Tu donnes un concept, une consigne, une image, ou tu piques une puce (dus / faiblesses) →
 * Cortex produit un exo AU FORMAT DU FINAL, avec les indices progressifs en OPTION sur le résultat.
 *  - texte seul  → POST /api/drill (JOB) : énoncé + indices progressifs + solution, lus sur le job ;
 *    la réponse rédigée se vérifie par critères (POST /api/check-solution, components/exam/OpenResponse) ;
 *  - avec image  → POST /api/exercises/generate (JOB) : énoncé/corrigé PDF (pipeline architecte).
 * Les deux sont des jobs : quitter la page ou recharger ne perd rien (reprise du suivi, `?job=`
 * pour relire un exercice prêt, notification de fin ailleurs dans l'app).
 * Retour difficulté → POST /api/feedback (recalibre la difficulté).
 */

// Le dernier exercice ciblé affiché, par cours : un exercice fini pendant l'absence revient une fois.
const seenKey = (course: string) => `cortex:drill-seen:${course}`;
function drillSeen(course: string): number {
  try { return Number(window.localStorage.getItem(seenKey(course))) || 0; } catch { return 0; }
}
function markDrillSeen(course: string, id: number): void {
  try { if (id > drillSeen(course)) window.localStorage.setItem(seenKey(course), String(id)); } catch { /* stockage indisponible */ }
}

export function TrainingStudio({ header, children }: {
  /** Titre de la page, en tête de la colonne du studio. */
  header: React.ReactNode;
  /** Sous le studio, dans sa colonne : la série propre à un cours (Labs de cs-202). */
  children?: React.ReactNode;
}) {
  const t = useTranslations("trainingStudio");
  const pageT = useTranslations("trainingPage");
  const apiT = useTranslations("api");
  const { courseId, course } = useCourse();
  const language = course?.language || undefined; // "" = langue pas encore détectée : pas de lang vide
  const list = useApi<DrillListResp>("/api/drill");

  const [input, setInput] = useState("");
  const [image, setImage] = useState<File | null>(null);
  const [prefillNote, setPrefillNote] = useState<string | null>(null); // concept pré-rempli depuis Faiblesses

  const [shownHints, setShownHints] = useState(0);
  const [showSolution, setShowSolution] = useState(false);

  const [jobId, setJobId] = useState<number | null>(null);
  const [launching, setLaunching] = useState(false);
  const job = useJob(jobId);
  const jobError = useJobError();
  const jobRunning = launching || (job != null && JOB_ACTIVE.includes(job.status));
  // Un exercice annulé n'est ni prêt ni en échec : le panneau revient à son état d'avant.
  const end = job ? jobEnd(job.status) : null;
  // Exercice ciblé (job drill) prêt : son énoncé, ses indices et son corrigé viennent du job.
  const drill = end === "done" && job?.type === "drill" ? job.drill ?? null : null;
  const jobDone = end === "done" && job?.type === "exercise";
  const jobFailed = end === "failed" || (end === "done" && job?.type === "drill" && !drill);

  const [error, setError] = useState<StudioError | null>(null);
  const [fbSent, setFbSent] = useState<string | null>(null);
  const [fbBusy, setFbBusy] = useState(false);
  const [fbError, setFbError] = useState<string | null>(null);

  const busy = jobRunning;
  // Avec image : exercice (job) ; sinon : question d'entraînement (aide). Même verdict que la route visée.
  const launch = useLaunchUsage(image ? "exercise" : "drill");
  const { refresh: refreshUsage } = launch;
  useEffect(() => { if (!busy) refreshUsage(); }, [busy, refreshUsage]);

  // Affichage seulement. Le job lancé d'ici dont le premier état n'est pas encore lu : le suivi ne
  // disparaît pas entre la réponse du lancement et le premier tour du sondeur.
  const [launchedId, setLaunchedId] = useState<number | null>(null);
  const starting = launching || (launchedId != null && launchedId === jobId && job == null);
  // Au téléphone, l'exercice se referme pour revenir au studio sans être perdu (il se rouvre d'une ligne).
  const [dismissed, setDismissed] = useState(false);

  // Réinitialise l'ÉTAT RÉSULTAT au changement de cours. On ne touche PAS à input/image/prefillNote :
  // le cours initial se résout de cs-202 → ml via un effet (courseId change au montage) ; effacer
  // l'input ici écraserait le pré-remplissage ?prefill= (déposé au montage). Le × / l'édition suffisent.
  useEffect(() => {
    setJobId(null); setError(null); setFbSent(null); setFbError(null); setShownHints(0); setShowSolution(false);
    setLaunchedId(null); setDismissed(false);
    let alive = true;
    if (courseId) {
      // Retour sur la page : l'exercice en cours d'abord (lancé ici avant de partir, ou dans un autre
      // onglet), puis celui de l'adresse (rechargement, notification de fin), puis un exercice ciblé
      // fini pendant l'absence et pas encore affiché. Ceux d'un assistant (MCP) restent à l'assistant.
      void Promise.all([findActiveJob(courseId, ["exercise"]), webAssistJobs(courseId, "drill")]).then(([exercise, drills]) => {
        const running = [exercise, drills.find((j) => JOB_ACTIVE.includes(j.status))].filter((j) => j != null).sort((a, b) => b.id - a.id)[0];
        const unseen = drills.find((j) => j.status === "done" && j.id > drillSeen(courseId));
        const id = running?.id ?? jobInUrl(courseId) ?? unseen?.id ?? null;
        if (alive && id) setJobId(id);
      });
    }
    return () => { alive = false; };
  }, [courseId]);

  // Exercice ciblé affiché : il ne revient plus de lui-même au retour sur la page.
  useEffect(() => {
    if (drill && job && courseId) markDrillSeen(courseId, job.id);
  }, [drill, job, courseId]);

  // Exercice repris (retour, rechargement) : sa notion revient dans la zone, pour le relancer tel quel.
  const resumed = useRef<number | null>(null);
  useEffect(() => {
    if (!job || resumed.current === job.id) return;
    resumed.current = job.id;
    // `?job=` d'un autre type (lien bricolé) : ce n'est pas un exercice, on l'ignore.
    if (job.type !== "drill" && job.type !== "exercise") { setJobId(null); return; }
    if (job.type !== "drill") return;
    try {
      const concept = String((JSON.parse(job.target ?? "{}") as { concept?: unknown }).concept ?? "").trim();
      if (concept) setInput((cur) => cur.trim() ? cur : concept);
    } catch { /* cible illisible */ }
  }, [job]);

  // Deep-link ?prefill=<concept> (bouton « S'entraîner » des Faiblesses ; legacy ?drill= toléré).
  // On PRÉ-REMPLIT la box (éditable, × pour vider) — SANS lancer : l'étudiant garde la main.
  const prefilled = useRef(false);
  useEffect(() => {
    if (prefilled.current) return;
    const params = new URLSearchParams(window.location.search);
    const c = (params.get("prefill") ?? params.get("drill") ?? "").trim();
    if (c) {
      prefilled.current = true;
      setInput(c);
      setPrefillNote(c);
    }
  }, []);

  async function launchDrill(c?: string) {
    const chosen = (c ?? input).trim();
    if (!chosen || busy) return;
    setError(null); setJobId(null); setFbSent(null); setFbError(null);
    setShownHints(0); setShowSolution(false);
    setDismissed(false);
    setLaunching(true);
    try {
      const d = await apiPost<{ ok: boolean; jobId: number }>("/api/drill", courseId, { concept: chosen }, (status) => apiT("httpError", { status }));
      setJobId(d.jobId);
      setLaunchedId(d.jobId);
      rememberJobInUrl(d.jobId, courseId);
      notifyJobStarted();
    } catch (e) {
      const err = e as ApiError;
      setError({
        offline: engineDown(err),
        message: engineDown(err)
          ? t("llmUnavailable")
          : err.message || t("generationFailed"),
        shortfall: err.shortfall ?? null,
      });
      if (err.shortfall) launch.refresh();
    } finally {
      setLaunching(false);
    }
  }

  async function launchArchitect() {
    if (busy) return;
    setError(null); setFbSent(null); setFbError(null); setJobId(null);
    setDismissed(false);
    setLaunching(true);
    try {
      const fd = new FormData();
      if (input.trim()) fd.append("target", input.trim());
      if (image) fd.append("image", image);
      const res = await fetch(`/api/exercises/generate?course=${encodeURIComponent(courseId)}`, { method: "POST", body: fd });
      const d = await res.json().catch(() => null);
      if (!res.ok) throw apiErrorFromBody(res.status, apiT("httpError", { status: res.status }), d);
      setJobId(d.jobId);
      setLaunchedId(d.jobId);
      rememberJobInUrl(d.jobId, courseId);
      notifyJobStarted();
    } catch (e) {
      const err = e as ApiError;
      setError({
        offline: engineDown(err),
        message: engineDown(err)
          ? t("llmGenerationUnavailable")
          : err.message || t("startFailed"),
        shortfall: err.shortfall ?? null,
      });
      if (err.shortfall) launch.refresh();
    } finally {
      setLaunching(false);
    }
  }

  const submit = () => {
    if (busy) return;
    if (!input.trim() && !image) {
      setError({ offline: false, message: t("inputRequired") });
      return;
    }
    // avec image → pipeline architecte (PDF) ; sinon → drill (énoncé + indices progressifs).
    if (image) launchArchitect();
    else launchDrill();
  };

  async function sendFeedback(verdict: string) {
    if (fbBusy || fbSent) return;
    setFbBusy(true);
    setFbError(null);
    try {
      await apiPost("/api/feedback", courseId, {
        examId: jobDone ? (job as { resultId?: number }).resultId : undefined,
        topic: drill?.concept ?? (input.trim() || undefined),
        verdict,
      }, (status) => apiT("httpError", { status }));
      setFbSent(verdict);
    } catch (error) {
      setFbError((error as ApiError).message || t("feedbackFailed"));
    } finally {
      setFbBusy(false);
    }
  }

  const resultLink = jobDone ? examLinkFromResultPath(job?.resultPath ?? null, courseId) : null;
  const tracking = busy || starting;
  // Le panneau de droite a quelque chose à montrer : un suivi, un exercice, un échec.
  const hasResult = !!drill || tracking || jobDone || jobFailed;
  const customTitle = input.trim();
  const feedback = <FeedbackBar onSend={sendFeedback} sent={fbSent} busy={fbBusy} error={fbError} />;

  // Ce que le panneau montre, dit en une ligne : son nom pour les lecteurs d'écran, et la ligne qui
  // le rouvre au téléphone.
  const shown = drill ? { label: drill.concept, lang: language, state: t("readyShort") }
    : tracking ? { label: t("generatingExercise"), lang: undefined, state: t("generatingExercise") }
    : jobDone ? { label: customTitle || t("customExercise"), lang: customTitle ? language : undefined, state: t("ready") }
    : jobFailed ? { label: t("failedTitle"), lang: undefined, state: t("failedTitle") }
    : null;

  return (
    <TwoPane
      title={pageT("title")}
      listLabel={t("title")}
      detailLabel={shown?.label ?? t("emptyTitle")}
      detailLang={shown?.lang}
      open={hasResult && !dismissed}
      onClose={() => setDismissed(true)}
      backLabel={t("backToStudio")}
      header={header}
      list={
        <div className="grid gap-6">
          {/* Téléphone, exercice refermé : il n'est pas perdu, cette ligne y ramène. */}
          {shown && dismissed && (
            <Row as="button" variant="item" selected onClick={() => setDismissed(false)} className="lg:hidden">
              <span className="min-w-0 flex-1">
                <span className="block text-[0.8125rem] text-ink-2">{shown.state}</span>
                {shown.label !== shown.state && <span className="block truncate font-medium text-ink-1" lang={shown.lang}>{shown.label}</span>}
              </span>
              <span className="sr-only">{t("openExercise")}</span>
              <ChevronRight className="size-4 shrink-0 text-ink-3" strokeWidth={2} aria-hidden="true" />
            </Row>
          )}
          <StudioForm
            input={input}
            onInput={setInput}
            image={image}
            onImage={setImage}
            prefilled={!!prefillNote && input === prefillNote}
            onClearPrefill={() => { setInput(""); setPrefillNote(null); }}
            suggestions={{ loading: list.loading, failed: !!list.error, due: list.data?.due ?? [], weaknesses: list.data?.weaknesses ?? [], onReload: list.refetch }}
            onSubmit={submit}
            busy={tracking}
            allowed={launch.allowed}
            usage={!busy && <UsageLine usage={launch.usage} now={launch.now} />}
            error={error}
            exerciseOnScreen={!!drill}
            language={language}
          />
          {children}
        </div>
      }
      detail={
        drill && job ? (
          <DrillExercise
            key={job.id}
            drill={drill}
            jobId={job.id}
            courseId={courseId}
            language={language}
            shownHints={shownHints}
            onNextHint={() => setShownHints((n) => n + 1)}
            showSolution={showSolution}
            onShowSolution={() => setShowSolution(true)}
            feedback={feedback}
          />
        ) : tracking ? (
          // Exercice ciblé : une aide, qui ne s'annule pas (son prix est réglé au lancement).
          <GenerationProgress job={job} variant="display" meanwhile={false} cancelable={job?.type !== "drill"} className="rise-in" />
        ) : jobDone ? (
          <article className="rise-in grid content-start gap-6">
            <header className="grid gap-3">
              <ReadyLine label={t("ready")} />
              <h2 className="font-display text-[clamp(1.5rem,2.6vw,2rem)] font-[460] leading-[1.1] tracking-[-0.02em] text-ink-1 [overflow-wrap:anywhere]" lang={customTitle ? language : undefined}>
                {customTitle || t("customExercise")}
              </h2>
            </header>
            <div className="flex flex-wrap gap-2">
              <a href={resultLink ?? "/examens"} target={resultLink ? "_blank" : undefined} rel="noopener noreferrer" className={cn(DOC_LINK, DOC_LINK_LEAD)}>
                <FileText className="size-3.5" strokeWidth={2} aria-hidden="true" />
                {resultLink ? t("questionPdf") : t("viewInExams")}
              </a>
              <a href="/examens" className={cn(DOC_LINK, DOC_LINK_PLAIN)}>{t("solution")}</a>
            </div>
            {feedback}
          </article>
        ) : jobFailed ? (
          <div className="rise-in grid content-start justify-items-start gap-3">
            <h2 className="flex items-center gap-2 text-[1.0625rem] font-medium leading-[1.2] text-ink-1">
              <AlertTriangle className="size-4 shrink-0 text-danger-hi" strokeWidth={2} aria-hidden="true" />
              {t("failedTitle")}
            </h2>
            <p role="alert" className="max-w-[34rem] text-[0.9375rem] leading-[1.55] text-ink-2">{jobError(job?.error) ?? t("failedHint")}</p>
            <Button variant="secondary" onClick={submit}>{t("retryGeneration")}</Button>
          </div>
        ) : (
          <EmptyState Icon={PencilLine} title={t("emptyTitle")} hint={t("emptyHint")} />
        )
      }
    />
  );
}

const CHIP =
  "inline-flex h-10 max-w-full items-center rounded-xs border px-2.5 text-left text-[0.8125rem] font-medium " +
  "transition-[scale,background-color,border-color,color] duration-quick ease-out sm:h-[1.875rem] pointer-coarse:h-10 " +
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-hi " +
  "active:scale-[0.97] motion-reduce:active:scale-100 disabled:pointer-events-none disabled:opacity-60";
// La puce choisie : un des emplois du bleu (trait clair, voile de l'aplat), comme les filtres du kit.
const CHIP_ON = "border-[color-mix(in_oklch,var(--color-accent-hi)_55%,transparent)] bg-[color-mix(in_oklch,var(--color-accent)_14%,transparent)] text-ink-1";
const CHIP_OFF = "border-line-strong text-ink-2 hover:bg-card hover:text-ink-1";

/**
 * Le studio de génération : la consigne (texte, image collée ou glissée), les notions à piquer
 * (dues, faiblesses), le bouton et son coût. « Générer l'exercice » est le bouton plein de l'écran
 * tant qu'aucun exercice n'y est ; ensuite c'est « Vérifier ma réponse », et lui devient secondaire.
 */
/** Échec du lancement ; `shortfall` : refus pour solde, montré en encart d'achat. */
type StudioError = { offline: boolean; message: string; shortfall?: Shortfall | null };

export function StudioForm({ input, onInput, image, onImage, prefilled, onClearPrefill, suggestions, onSubmit, busy, allowed, usage, error, exerciseOnScreen, language }: {
  input: string;
  onInput: (value: string) => void;
  image: File | null;
  onImage: (file: File | null) => void;
  /** La consigne vient d'un lien (Faiblesses) et n'a pas été modifiée. */
  prefilled: boolean;
  onClearPrefill: () => void;
  suggestions: { loading: boolean; failed: boolean; due: string[]; weaknesses: string[]; onReload: () => void };
  onSubmit: () => void;
  busy: boolean;
  /** Le compte peut lancer (crédits, limites) : sinon le bouton est coupé et `usage` dit pourquoi. */
  allowed: boolean;
  /** Ce qu'il reste ou ce qui bloque (components/billing UsageLine). */
  usage?: React.ReactNode;
  error: StudioError | null;
  exerciseOnScreen: boolean;
  language?: string;
}) {
  const t = useTranslations("trainingStudio");
  const hasChips = suggestions.due.length > 0 || suggestions.weaknesses.length > 0;
  return (
    <Panel className="grid gap-3.5 p-4">
      <h2 className="text-[1rem] font-medium leading-[1.2] text-ink-1">{t("title")}</h2>

      {/* Pré-remplissage depuis Faiblesses : la consigne reste modifiable, × la vide. */}
      {prefilled && (
        <p className="flex min-h-10 items-center justify-between gap-2 rounded-xs border border-[color-mix(in_oklch,var(--color-accent-hi)_40%,transparent)] bg-[color-mix(in_oklch,var(--color-accent)_10%,transparent)] pl-3 text-[0.8125rem] leading-[1.35] text-ink-2">
          <span className="inline-flex min-w-0 items-center gap-2 py-2">
            <Target className="size-3.5 shrink-0 text-accent-hi" strokeWidth={2} aria-hidden="true" />
            {t("prefilled")}
          </span>
          <IconButton onClick={onClearPrefill} aria-label={t("clearPrefill")} className="mr-1 pointer-coarse:mr-0">
            <X className="size-4" strokeWidth={2} aria-hidden="true" />
          </IconButton>
        </p>
      )}

      {/* Une seule zone : le texte et l'image, collée ou glissée dedans. */}
      <ImageTextArea
        value={input}
        onChange={onInput}
        image={image}
        onImageChange={onImage}
        rows={3}
        ariaLabel={t("inputLabel")}
        placeholder={t("inputPlaceholder")}
        onEnter={onSubmit}
        className="[&_textarea]:pointer-coarse:text-[1rem]"
      />

      {suggestions.failed && (
        <div className="grid justify-items-start gap-2 text-[0.8125rem] leading-[1.45] text-ink-3">
          <p>{t("suggestionsUnavailable")}</p>
          <Button size="sm" onClick={suggestions.onReload}>{t("reloadSuggestions")}</Button>
        </div>
      )}
      {suggestions.loading && (
        <div className="flex flex-wrap gap-1.5" aria-hidden="true">
          <Skeleton className="h-[1.875rem] w-28 rounded-xs" />
          <Skeleton className="h-[1.875rem] w-36 rounded-xs" />
          <Skeleton className="h-[1.875rem] w-24 rounded-xs" />
        </div>
      )}
      {/* Puces : notions dues et faiblesses réelles du cours. */}
      {!suggestions.loading && !suggestions.failed && hasChips && (
        <div className="grid gap-3">
          {suggestions.due.length > 0 && <ChipGroup label={t("due")} chips={suggestions.due} onPick={onInput} selected={input} language={language} />}
          {suggestions.weaknesses.length > 0 && <ChipGroup label={t("weaknesses")} chips={suggestions.weaknesses} onPick={onInput} selected={input} language={language} />}
        </div>
      )}

      <Button variant={exerciseOnScreen ? "secondary" : "primary"} onClick={onSubmit} loading={busy} disabled={!busy && !allowed} className="w-full">
        {!busy && <Sparkles className="size-4" strokeWidth={2} aria-hidden="true" />}
        {busy ? t("generating") : t("generate")}
      </Button>
      {usage}

      {/* Refus pour solde au clic : l'encart (un seul, celui de l'indicateur dès qu'il a relu le verdict). */}
      {error?.shortfall && (busy || allowed) && <PaywallNotice shortfall={error.shortfall} />}
      {error && !error.shortfall && <Alert offline={error.offline}>{error.message}</Alert>}
    </Panel>
  );
}

function ChipGroup({ label, chips, onPick, selected, language }: { label: string; chips: string[]; onPick: (c: string) => void; selected: string; language?: string }) {
  return (
    <div className="flex flex-wrap gap-1.5">
      <p className="w-full text-[0.8125rem] leading-[1.3] text-ink-3">{label}</p>
      {chips.map((c) => (
        <button key={c} type="button" onClick={() => onPick(c)} aria-pressed={selected === c} title={c} className={cn(CHIP, selected === c ? CHIP_ON : CHIP_OFF)}>
          <span className="truncate" lang={language}>{c}</span>
        </button>
      ))}
    </div>
  );
}

/** « Exo prêt » : la coche est un des emplois du bleu (réussite), le mot reste à l'encre. */
function ReadyLine({ label, note }: { label: string; note?: string }) {
  return (
    <p className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[0.8125rem] leading-[1.3]">
      <span className="inline-flex items-center gap-1.5 text-ink-2">
        <Check className="size-3.5 shrink-0 self-center text-accent-hi" strokeWidth={2.5} aria-hidden="true" />
        {label}
      </span>
      {note && <span className="text-ink-3">{note}</span>}
    </p>
  );
}

// Un énoncé court se lit comme un titre (maquette M4) ; plus il est long, plus il redevient un texte.
const STATEMENT: Record<StatementSize, string> = {
  title: "text-[clamp(1.375rem,2.2vw,1.75rem)] leading-[1.22] tracking-[-0.01em]",
  lead: "text-[1.125rem] leading-[1.45]",
  body: "text-[1rem] leading-[1.6]",
};

/**
 * L'exercice actif : sa notion, son énoncé, les aides à la demande (indices un par un, solution), la
 * réponse et sa correction par critères, puis le retour sur la difficulté (`feedback`).
 */
export function DrillExercise({ drill, jobId, courseId, language, shownHints, onNextHint, showSolution, onShowSolution, feedback }: {
  drill: Drill;
  /** Le job de l'exercice : il le désigne (réponse, correction). */
  jobId: number;
  courseId: string;
  language?: string;
  shownHints: number;
  onNextHint: () => void;
  showSolution: boolean;
  onShowSolution: () => void;
  feedback: React.ReactNode;
}) {
  const t = useTranslations("trainingStudio");
  const moreHints = shownHints < drill.hints.length;
  return (
    <article className="rise-in grid content-start gap-7">
      <header className="grid gap-3">
        <ReadyLine label={t("readyShort")} note={t("finalFormat")} />
        <h2 className="text-[0.875rem] font-semibold leading-[1.3] text-ink-1" lang={language}>{drill.concept}</h2>
        <div lang={language}>
          <SafeHtml
            className={cn("prose-exam text-pretty text-ink-1 [overflow-wrap:anywhere] [&>:first-child]:mt-0 [&>:last-child]:mb-0", STATEMENT[statementSize(drill.statement_html)])}
            html={drill.statement_html}
            math
          />
        </div>
      </header>

      {(moreHints || !showSolution || shownHints > 0) && (
        <div className="grid gap-3">
          {(moreHints || !showSolution) && (
            <div className="flex flex-wrap gap-2">
              {moreHints && (
                <Button variant="secondary" size="sm" onClick={onNextHint}>
                  <Lightbulb className="size-3.5" strokeWidth={2} aria-hidden="true" />
                  {t("nextHint", { shown: shownHints, total: drill.hints.length })}
                </Button>
              )}
              {!showSolution && (
                <Button variant="secondary" size="sm" onClick={onShowSolution}>
                  <Eye className="size-3.5" strokeWidth={2} aria-hidden="true" />
                  {t("showSolution")}
                </Button>
              )}
            </div>
          )}
          {shownHints > 0 && (
            <ol className="grid gap-2" lang={language}>
              {drill.hints.slice(0, shownHints).map((hint, i) => (
                <li key={i} className="rise-in flex items-baseline gap-3 rounded-sm bg-card px-4 py-3 text-[0.9375rem] leading-[1.55] text-ink-2">
                  <span className="shrink-0 font-data tabular text-[0.8rem] text-ink-3">{i + 1}/{drill.hints.length}</span>
                  <span className="min-w-0"><MathText text={hint} /></span>
                </li>
              ))}
            </ol>
          )}
        </div>
      )}

      <OpenResponse
        variant="focus"
        questionId={jobId}
        statement={drillStatementText(drill.statement_html)}
        courseId={courseId}
        graded={false}
        solution={null}
        language={language}
      />

      {showSolution && (
        <section className="rise-in grid gap-2 border-t border-line pt-6">
          <h3 className="text-[1.0625rem] font-medium leading-[1.2] text-ink-1">{t("solution")}</h3>
          <div lang={language}>
            <SafeHtml className="prose-exam text-[0.9375rem] leading-[1.6] text-ink-2 [overflow-wrap:anywhere]" html={drill.solution_html} math />
          </div>
        </section>
      )}

      {feedback}
    </article>
  );
}

function FeedbackBar({ onSend, sent, busy, error }: { onSend: (verdict: string) => void; sent: string | null; busy: boolean; error: string | null }) {
  const t = useTranslations("trainingStudio");
  return (
    <footer className="grid gap-2.5 border-t border-line pt-5">
      <p className="flex items-center gap-2 text-[0.8125rem] leading-[1.3] text-ink-2">
        <Gauge className="size-4 shrink-0 text-ink-3" strokeWidth={2} aria-hidden="true" />
        {t("feedbackQuestion")}
      </p>
      <div className="flex flex-wrap gap-1.5">
        {FEEDBACK_OPTIONS.map((o) => (
          <button
            key={o.verdict}
            type="button"
            onClick={() => onSend(o.verdict)}
            disabled={busy || !!sent}
            aria-pressed={sent === o.verdict}
            className={cn(CHIP, sent === o.verdict ? CHIP_ON : CHIP_OFF)}
          >
            {t(o.labelKey)}
          </button>
        ))}
      </div>
      {error && <StatusLine tone="error">{error}</StatusLine>}
      {sent && <p className="text-[0.8125rem] leading-[1.45] text-ink-2" aria-live="polite">{t("feedbackThanks")}</p>}
    </footer>
  );
}
