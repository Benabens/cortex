"use client";

import { useEffect, useRef } from "react";
import { AlertTriangle, Archive, ArchiveRestore, X } from "lucide-react";
import { useTranslations } from "use-intl/react";
import { useCourse } from "@/lib/ux/api";
import { cn } from "@/lib/ux/cn";

/** Le temps de lire et d'annuler ; ensuite, Réactiver reste possible depuis Archivés. */
const SHOWN_MS = 10_000;

/**
 * « Cours archivé · Annuler » — remplace une confirmation : le geste est immédiat et réversible. S'efface seul,
 * sauf survolé ou focalisé ; un échec reste jusqu'à ce qu'on le ferme. La zone annoncée est toujours montée :
 * une zone `aria-live` créée avec son texte n'est pas lue.
 */
export function CourseNotice({ className }: { className?: string }) {
  const t = useTranslations("coursePicker");
  const { notice, dismissNotice, setArchived } = useCourse();
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!notice || notice.kind === "error") return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const start = () => { timer ??= setTimeout(dismissNotice, SHOWN_MS); };
    const hold = () => { if (timer) clearTimeout(timer); timer = null; };
    const el = box.current;
    start();
    el?.addEventListener("pointerenter", hold);
    el?.addEventListener("focusin", hold);
    el?.addEventListener("pointerleave", start);
    el?.addEventListener("focusout", start);
    return () => {
      hold();
      el?.removeEventListener("pointerenter", hold);
      el?.removeEventListener("focusin", hold);
      el?.removeEventListener("pointerleave", start);
      el?.removeEventListener("focusout", start);
    };
  }, [notice, dismissNotice]);

  const Icon = notice?.kind === "error" ? AlertTriangle : notice?.kind === "restored" ? ArchiveRestore : Archive;
  return (
    // `data-course-notice` : cliquer « Annuler » ne compte pas comme un clic hors du panneau des cours.
    <div role="status" aria-live="polite" data-course-notice>
      {notice && (
        <div ref={box} className={cn("gen-toast pointer-events-auto flex items-center gap-3 rounded-md border border-line-strong bg-surface-2 py-1.5 pl-4 pr-1.5 shadow-[var(--shadow-pop)]", className)}>
          <Icon className={cn("size-4 shrink-0", notice.kind === "error" ? "text-danger-hi" : "text-ink-3")} strokeWidth={2} aria-hidden="true" />
          <div className="min-w-0 flex-1 py-1">
            <p className="text-[0.875rem] font-medium text-ink-1">{t(`notice.${notice.kind}`)}</p>
            <p className={cn("text-[0.8125rem] text-ink-3", notice.kind !== "error" && "truncate")}>
              {notice.kind === "error" ? notice.message : notice.course.name}
            </p>
          </div>
          {notice.kind === "archived" && (
            <button
              type="button"
              onClick={() => { dismissNotice(); void setArchived(notice.course.id, false, notice.wasOpen); }}
              className="min-h-11 shrink-0 rounded-xs px-3 text-[0.875rem] font-medium text-accent-hi transition-colors duration-quick hover:bg-card-active"
            >
              {t("undo")}
            </button>
          )}
          <button type="button" onClick={dismissNotice} aria-label={t("dismiss")} className="grid size-11 shrink-0 place-items-center rounded-xs text-ink-3 transition-colors duration-quick hover:bg-card-active hover:text-ink-1">
            <X className="size-4" strokeWidth={1.75} aria-hidden="true" />
          </button>
        </div>
      )}
    </div>
  );
}
