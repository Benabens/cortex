"use client";

import Link from "next/link";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { useTranslations } from "use-intl/react";
import { Check, AlertTriangle, X } from "lucide-react";
import { IconButton } from "@/components/ui/Button";
import { useEtaText } from "./eta";
import { dismissToast, jobKey, subscribeTracker, trackerState, type GenerationToast } from "@/lib/ux/generation-tracker";
import { finishedHref, measuredProgress, pageOfJob } from "@/lib/ux/generation";
import { useCourse } from "@/lib/ux/api";
import { cn } from "@/lib/ux/cn";
import { useFmt } from "@/lib/i18n/use-fmt";

const SERVER_STATE = { jobs: [], toasts: [], shown: new Set<string>() };
const useTracker = () => useSyncExternalStore(subscribeTracker, trackerState, () => SERVER_STATE);

/** Trois points bleus qui clignotent en cascade : « ça tourne », à la taille d'une ligne de texte. */
function Dots() {
  return (
    <span className="gen-dots" aria-hidden="true">
      <span /><span /><span />
    </span>
  );
}

type PillPlacement = "sidebar" | "topbar";

/**
 * PASTILLE — une génération tourne ailleurs que sur la page affichée (autre page, autre cours) :
 * son étape et son avancement, un clic pour revenir à son suivi. Masquée quand la page montre
 * déjà ce job. `sidebar` : le bloc de la barre latérale et du tiroir (étape, pourcentage, barre,
 * temps restant). `topbar` : la version compacte de l'en-tête du téléphone (points et pourcentage ;
 * l'étape s'ajoute dès 768 px, ou quand rien d'autre ne dirait ce qui tourne). Job d'un autre cours
 * que celui affiché : son code d'abord, aux deux endroits, sinon on croit suivre le cours ouvert.
 */
export function GenerationPill({ placement, onNavigate }: { placement: PillPlacement; onNavigate?: () => void }) {
  const t = useTranslations("generation");
  const { jobs, shown } = useTracker();
  const { courseId, courses, archived } = useCourse();
  const visible = jobs.filter((j) => !shown.has(jobKey(j.course, j.id)));
  const job = visible[0] ?? null;
  const eta = useEtaText(job);
  if (!job) return null;
  // Un seul appel au modèle (exercice ciblé, correction) : pas de pourcentage, il ne mesurerait rien.
  const measured = job.status !== "queued" && measuredProgress(job.type);
  // Un job peut tourner sur un cours archivé depuis : il garde son étiquette (cherché aussi parmi les archivés).
  const other = job.course !== courseId ? [...courses, ...archived].find((c) => c.id === job.course) : undefined;
  return (
    <PillLink
      placement={placement}
      onNavigate={onNavigate}
      href={pageOfJob(job.type, job.course, job.question) ?? "/"}
      course={job.courseLabel}
      tag={other ? other.code || other.short : null}
      step={job.currentStep ?? t(job.status === "queued" ? "queued" : "running")}
      progress={measured ? job.progress : null}
      more={visible.length > 1 ? t("pill.more", { count: visible.length - 1 }) : null}
      eta={eta}
    />
  );
}

/**
 * Le lien de la pastille, sans le suivi des jobs. Son nom accessible est son contenu : la phrase
 * masquée (étape, cours, action), puis ce qui s'affiche, sans répéter l'étape.
 */
export function PillLink({
  placement, href, course, tag, step, progress, more, eta, onNavigate,
}: {
  placement: PillPlacement;
  href: string;
  course: string;
  /** Code du cours du job, quand ce n'est pas le cours affiché. */
  tag: string | null;
  step: string;
  /** 0 à 100, ou rien quand l'avancement ne se mesure pas : ni pourcentage, ni barre. */
  progress: number | null;
  /** « +1 » : d'autres générations tournent. */
  more: string | null;
  eta: string | null;
  onNavigate?: () => void;
}) {
  const t = useTranslations("generation");
  const f = useFmt();
  const percent = progress == null ? null
    : new Intl.NumberFormat(f.tag, { style: "percent", maximumFractionDigits: 0 }).format(progress / 100);
  const sentence = <span className="sr-only">{t("pill.open", { step, course })}</span>;
  if (placement === "topbar") {
    return (
      <Link
        href={href}
        onClick={onNavigate}
        className="gen-pill relative inline-flex h-11 min-w-11 max-w-[16rem] shrink items-center justify-center rounded-shell"
      >
        {sentence}
        {/* Le lien fait 44 px de haut (zone tactile) ; le cartouche visible garde les 28 px de la maquette. */}
        <span className="inline-flex h-7 min-w-0 items-center gap-2 rounded-shell px-2 text-[0.8125rem] shadow-[inset_0_0_0_1px_var(--color-line-strong)]">
          <Dots />
          {tag && <span className="max-w-[4.5rem] shrink-0 truncate font-data text-ink-3 sm:max-w-[6rem]">{tag}</span>}
          {/* Sans code ni pourcentage (en file, exercice ciblé), trois points seuls ne diraient rien : l'étape, abrégée. */}
          <span className={cn("min-w-0 truncate text-ink-2 md:inline", tag || percent ? "hidden" : "max-w-[6rem] md:max-w-none")} aria-hidden="true">{step}</span>
          {/* Téléphone étroit : le code du cours passe avant le nombre d'autres générations, et à 320 px avant
              le pourcentage, pour que le cours ouvert reste lisible à côté. Le tiroir dit tout. */}
          {percent && <span className={cn("whitespace-nowrap font-data text-ink-1", tag && "max-[21rem]:hidden")}>{percent}</span>}
          {more && <span className={cn("font-data text-ink-3", tag && "max-sm:hidden")}>{more}</span>}
        </span>
      </Link>
    );
  }
  return (
    <Link
      href={href}
      onClick={onNavigate}
      className="gen-pill relative flex flex-col gap-2 rounded-sm p-2.5 text-[0.8125rem] shadow-[inset_0_0_0_1px_var(--color-line-strong)] hover:bg-card"
    >
      {sentence}
      <span className="flex min-w-0 items-center gap-2">
        <Dots />
        {tag && <span className="max-w-[6rem] shrink-0 truncate font-data text-ink-3">{tag}</span>}
        <span className="min-w-0 flex-1 truncate text-ink-1" aria-hidden="true">{step}</span>
        {percent && <span className="whitespace-nowrap font-data text-ink-1">{percent}</span>}
        {more && <span className="font-data text-ink-3">{more}</span>}
      </span>
      {progress != null && (
        <span className="gen-track gen-track-thin" aria-hidden="true">
          <span className="gen-fill" style={{ transform: `scaleX(${Math.min(100, Math.max(0, progress)) / 100})` }} />
        </span>
      )}
      {eta && <span className="text-[0.8125rem] leading-[1.4] tabular text-ink-3 [text-wrap:pretty]">{eta}</span>}
    </Link>
  );
}

/**
 * NOTIFICATIONS DE FIN — une génération suivie ailleurs se termine : prête (lien direct) ou en
 * échec (sa cause, et la page d'où la relancer). Une réussite s'efface seule après 15 s, sauf
 * survolée ou focalisée ; un échec reste jusqu'à ce qu'on le ferme. `children` : les autres messages
 * de la coquille (cours archivé), dans la même pile pour ne jamais se recouvrir.
 */
export function GenerationToasts({ children }: { children?: React.ReactNode }) {
  const t = useTranslations("generation");
  const { toasts } = useTracker();
  // Fin arrivée onglet caché : le titre de l'onglet le dit, jusqu'au retour sur l'onglet.
  const count = toasts.length;
  useEffect(() => {
    if (!count || document.visibilityState !== "hidden") return;
    const base = document.title;
    document.title = `${t("toast.tabTitle", { count })} · ${base}`;
    const restore = () => { if (document.visibilityState === "visible") document.title = base; };
    document.addEventListener("visibilitychange", restore);
    return () => {
      document.removeEventListener("visibilitychange", restore);
      document.title = base;
    };
  }, [count, t]);
  return (
    <div
      role="region"
      aria-label={t("toast.region")}
      className="pointer-events-none fixed inset-x-4 bottom-[calc(var(--shell-tabs)+env(safe-area-inset-bottom)+0.75rem)] z-40 flex flex-col items-stretch gap-2 sm:inset-x-auto sm:right-6 sm:w-[22rem] lg:bottom-6"
    >
      {/* Sous 1024 px la barre d'onglets occupe le bas de l'écran : les notifications se posent juste au-dessus. */}
      <div aria-live="polite" className="flex flex-col gap-2">
        {toasts.map((toast) => <Toast key={toast.key} toast={toast} />)}
      </div>
      {children}
    </div>
  );
}

function Toast({ toast }: { toast: GenerationToast }) {
  const t = useTranslations("generation");
  const ref = useRef<HTMLDivElement>(null);
  // Le résultat lui-même : examen en ligne (avec son cours), PDF, exercice ou correction relus par leur job.
  const href = finishedHref(toast);
  useEffect(() => {
    if (toast.status !== "done") return;
    let timer: ReturnType<typeof setTimeout> | null = setTimeout(() => dismissToast(toast.key), 15_000);
    const el = ref.current;
    const hold = () => { if (timer) clearTimeout(timer); timer = null; };
    el?.addEventListener("pointerenter", hold);
    el?.addEventListener("focusin", hold);
    return () => {
      if (timer) clearTimeout(timer);
      el?.removeEventListener("pointerenter", hold);
      el?.removeEventListener("focusin", hold);
    };
  }, [toast.key, toast.status]);
  const done = toast.status === "done";
  return (
    <div ref={ref} className="gen-toast pointer-events-auto flex items-start gap-3 rounded-md border border-line-strong bg-surface-2 px-4 py-3 shadow-[var(--shadow-pop)]">
      {done
        ? <Check className="mt-0.5 size-4 shrink-0 text-accent-hi" strokeWidth={2.5} aria-hidden="true" />
        : <AlertTriangle className="mt-0.5 size-4 shrink-0 text-danger-hi" strokeWidth={2} aria-hidden="true" />}
      <div className="min-w-0 flex-1">
        <p className="text-[0.86rem] font-medium text-ink-1">{t(done ? "toast.done" : "toast.failed", { type: toast.type })}</p>
        <p className="truncate text-[0.76rem] text-ink-3">{toast.courseLabel}</p>
        {!done && toast.error && <p className="mt-1 line-clamp-3 text-[0.78rem] leading-snug text-ink-2">{toast.error}</p>}
        {href && (
          <Link href={href} onClick={() => dismissToast(toast.key)} className="lnk mt-1.5 inline-block text-[0.8125rem] font-medium">
            {done ? t("toast.open") : t("toast.see")}
          </Link>
        )}
      </div>
      <IconButton onClick={() => dismissToast(toast.key)} aria-label={t("toast.close")} className="-mr-1.5 -mt-1.5">
        <X className="size-4" strokeWidth={2} aria-hidden="true" />
      </IconButton>
    </div>
  );
}
