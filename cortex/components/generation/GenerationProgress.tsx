"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useTranslations } from "use-intl/react";
import { useFmt } from "@/lib/i18n/use-fmt";
import { Orb } from "./Orb";
import { useCourse, withCourse, JOB_ACTIVE, type Job } from "@/lib/ux/api";
import { useShowJob } from "./useShowJob";
import { jobEnded } from "@/lib/ux/generation-tracker";
import { barValue, cancelOutcome, elapsedMinutes, measuredProgress, orbStateFor, stageOf } from "@/lib/ux/generation";
import { useEtaText } from "./eta";
import { cn } from "@/lib/ux/cn";
import { Button } from "@/components/ui/Button";

/**
 * Ce que l'étudiant peut faire en attendant un examen (3 à 7 min) : le compositeur seul les
 * propose. Ailleurs l'attente est courte, ou la page est déjà le point de départ (Accueil).
 */
const MEANWHILE: Record<string, { key: "weak" | "train"; href: string }[]> = {
  exam: [{ key: "weak", href: "/faiblesses" }, { key: "train", href: "/entrainement" }],
  qcm: [{ key: "weak", href: "/faiblesses" }, { key: "train", href: "/entrainement" }],
};

/**
 * LE SUIVI D'UNE GÉNÉRATION, UN SEUL COMPOSANT PARTOUT (examens, préparation, exercices,
 * Accueil) — audit generation-ux du 24/11/2026. À tout instant l'étudiant sait :
 *  - que ça avance : l'orbe, qui dit ce que fait le moteur ;
 *  - où on en est : l'étape lisible (lib/job-stage) et la barre, branchée sur l'avancement réel
 *    du worker, qui ne recule jamais ;
 *  - combien il reste : une fourchette lue sur les durées mesurées (lib/eta), « plus long que
 *    d'habitude » sinon, jamais un compte à rebours inventé ;
 *  - quoi faire : changer de page (la génération continue, la pastille le ramène), ou une
 *    suggestion ; annuler, en sachant ce qui est gardé.
 * `job` null : la génération est en train d'être lancée.
 *
 * Deux présentations des mêmes repères : `compact` (défaut, encadrée, partout) et `display`
 * (page Examens, maquette M1) : sans cadre, c'est la carte de la page qui la porte ; titre en
 * Funnel Display, pourcentage en grand, barre sur toute la largeur.
 */
export function GenerationProgress({ job, cancelable = true, meanwhile = true, announceDone = false, onCanceled, className, variant = "compact" }: {
  job: Job | null;
  variant?: "compact" | "display";
  cancelable?: boolean;
  meanwhile?: boolean;
  /** La page s'efface au succès sans rien dire : la notification de fin l'annonce (useShowJob). */
  announceDone?: boolean;
  onCanceled?: () => void;
  className?: string;
}) {
  const t = useTranslations("generation");
  const f = useFmt();
  const { courseId } = useCourse();
  // La barre ne recule jamais (le worker peut republier un avancement plus bas en reprenant une étape).
  const [bar, setBar] = useState<{ id: number; value: number } | null>(null);
  const value = job ? barValue(bar, job) : 0;
  if (job && (bar?.id !== job.id || bar.value !== value)) setBar({ id: job.id, value });
  // Cette page montre le suivi : la pastille ne le répète pas, la fin n'est pas notifiée en double.
  useShowJob(job?.id, !!job && JOB_ACTIVE.includes(job.status), announceDone);

  // Le temps écoulé se met à jour seul (la page peut rester ouverte sans nouvel état du job).
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);

  const queued = job?.status === "queued";
  const stage = stageOf(job);
  const step = !job ? t("launching") : job.currentStep || (queued ? t("queued") : t("running"));
  const eta = useEtaText(job);
  const elapsed = elapsedMinutes(job?.createdAt, now);

  // Annonce aux lecteurs d'écran : au changement d'étape seulement, pas à chaque point de la barre.
  const announce = !job ? t("launching") : queued ? t("queued") : stage ? t(`phase.${stage.stage}`) : t("running");

  const links = meanwhile && job ? MEANWHILE[job.type] ?? [] : [];
  const measured = !job || measuredProgress(job.type);
  const progressbar = (trackClass: string) => (
    <div
      role="progressbar"
      aria-label={t("progress")}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={job ? value : undefined}
      aria-valuetext={job ? t("progressText", { value, step: announce }) : t("launching")}
      className={cn("gen-track", trackClass)}
    >
      <div className="gen-fill" data-indeterminate={!job || undefined} style={{ transform: `scaleX(${value / 100})` }} />
    </div>
  );
  const footer = (footerClass: string, labelClass: string) =>
    (links.length > 0 || (cancelable && job)) && (
      <div className={cn("flex flex-wrap items-center gap-x-2.5 gap-y-2 border-t border-line", footerClass)}>
        {links.length > 0 && <span className={labelClass}>{t("meanwhile")}</span>}
        {links.map((l) => (
          <Button key={l.key} href={withCourse(l.href, courseId)} size="sm">
            {t(`meanwhileLink.${l.key}`)}
          </Button>
        ))}
        {cancelable && job && <CancelButton job={job} courseId={courseId} onCanceled={onCanceled} />}
      </div>
    );

  if (variant === "display") {
    // Le titre dit l'état, la ligne dessous l'étape du moteur ; sans étape écrite, le titre suffit.
    const title = !job ? t("launching") : queued ? t("queued") : t("running");
    // Le chiffre en grand, le signe en petit à sa droite : l'écart est une marge, pas l'espace fine de la langue
    // (elle se perdrait dans l'interlettrage serré du chiffre).
    const percent = new Intl.NumberFormat(f.tag, { style: "percent", maximumFractionDigits: 0 }).formatToParts(value / 100);
    const figure = percent.filter((p) => p.type === "integer" || p.type === "group").map((p) => p.value).join("");
    const sign = percent.find((p) => p.type === "percentSign")?.value ?? "%";
    return (
      <section aria-label={t("label")} data-stage={stage?.stage} className={cn("grid gap-4", className)}>
        <header className="flex items-center gap-3">
          <span className="gen-dots" aria-hidden="true"><span /><span /><span /></span>
          <h2 className="font-display text-[1.375rem] font-medium leading-[1.15] tracking-[-0.015em] text-ink-1">{title}</h2>
        </header>
        {step !== title && <p className="text-[0.9375rem] leading-snug text-ink-2 [overflow-wrap:anywhere]">{step}</p>}
        {(measured || eta) && (
          <div className="grid grid-cols-[auto_minmax(0,1fr)] items-end gap-x-4 gap-y-2">
            {/* Lu par la barre (aria-valuetext) : le grand chiffre n'est pas répété aux lecteurs d'écran. */}
            {job && measured
              ? <span aria-hidden="true" className="font-data text-[3rem] leading-[0.9] tracking-[-0.04em] tabular-nums text-ink-1">{figure}<span className="ml-1.5 font-sans text-[1.25rem] font-medium tracking-normal text-ink-3">{sign}</span></span>
              : <span />}
            {eta ? <span className="justify-self-end pb-1 text-right text-[0.8125rem] tabular text-ink-2">{eta}</span> : <span />}
            {measured && progressbar("col-span-full")}
          </div>
        )}
        <p className="text-[0.8125rem] leading-relaxed text-ink-3">
          {elapsed !== null && <span className="tabular">{t("elapsed", { minutes: elapsed })}</span>}
          {elapsed !== null && " · "}
          {t("leaveHint")}
        </p>
        {footer("pt-4", "w-full text-[0.8125rem] text-ink-3")}
        <p className="sr-only" aria-live="polite">{announce}</p>
      </section>
    );
  }

  return (
    <section
      aria-label={t("label")}
      data-stage={stage?.stage}
      className={cn("rounded-md border border-line bg-surface-1 px-4 py-4 sm:px-5", className)}
    >
      <div className="flex items-start gap-3.5">
        <Orb state={orbStateFor(job)} size={32} className="mt-0.5" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
            <p className="min-w-0 text-[0.92rem] font-medium text-ink-1 [overflow-wrap:anywhere]">{step}</p>
            {eta && <p className="text-[0.8125rem] tabular text-ink-2">{eta}</p>}
          </div>
          {/* Un seul appel au modèle (exercice ciblé, correction) : rien à mesurer, pas de barre ; l'orbe et la durée suffisent. */}
          {measured && progressbar("mt-2.5")}
          <p className="mt-2 text-[0.78rem] leading-relaxed text-ink-3">
            {elapsed !== null && <span className="tabular">{t("elapsed", { minutes: elapsed })}</span>}
            {elapsed !== null && " · "}
            {t("leaveHint")}
          </p>
        </div>
      </div>
      {footer("mt-3.5 pt-3", "text-[0.78rem] text-ink-3")}
      <p className="sr-only" aria-live="polite">{announce}</p>
    </section>
  );
}

/** Annuler en deux temps : la seconde étape dit ce que l'annulation garde ou rend (lib/jobs cancelJob). */
function CancelButton({ job, courseId, onCanceled }: { job: Job; courseId: string; onCanceled?: () => void }) {
  const t = useTranslations("generation");
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const outcomeId = useId();
  // Le focus suit le bouton affiché : vers « Arrêter » à l'ouverture, retour sur « Annuler » si on garde.
  const opened = useRef(false);
  useEffect(() => {
    if (confirming) confirmRef.current?.focus();
    else if (opened.current) cancelRef.current?.focus();
    opened.current = confirming;
  }, [confirming]);

  const cancel = async () => {
    setBusy(true);
    setFailed(false);
    try {
      const res = await fetch(withCourse(`/api/jobs/${job.id}/cancel`, courseId), { method: "POST" });
      if (!res.ok) throw new Error(String(res.status));
      jobEnded(courseId, job.id);
      setConfirming(false);
      onCanceled?.();
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  if (!confirming) {
    return (
      <Button ref={cancelRef} type="button" variant="ghost" size="sm" className="ml-auto" onClick={() => setConfirming(true)}>
        {t("cancel")}
      </Button>
    );
  }
  return (
    <div
      role="group"
      aria-label={t("cancel")}
      className="flex w-full flex-wrap items-center gap-x-3 gap-y-2 sm:ml-auto sm:w-auto"
      onKeyDown={(e) => { if (e.key === "Escape" && !busy) setConfirming(false); }}
    >
      <p id={outcomeId} className="text-[0.78rem] text-ink-2" aria-live="polite">{failed ? t("cancelFailed") : t(`cancelOutcome.${cancelOutcome(job)}`)}</p>
      <div className="flex items-center gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={() => setConfirming(false)} disabled={busy}>{t("cancelKeep")}</Button>
        <Button ref={confirmRef} type="button" variant="danger" size="sm" onClick={cancel} disabled={busy} aria-describedby={outcomeId}>
          {busy ? t("canceling") : t("cancelConfirm")}
        </Button>
      </div>
    </div>
  );
}
