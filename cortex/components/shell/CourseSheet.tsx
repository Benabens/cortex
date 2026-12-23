"use client";

import { useEffect, useId } from "react";
import { ChevronDown, X } from "lucide-react";
import { useTranslations } from "use-intl/react";
import { useCourse } from "@/lib/ux/api";
import { useModalDialog } from "@/lib/ux/use-modal-dialog";
import { CourseNotice } from "./CourseNotice";
import { CoursePicker } from "./CoursePicker";

/**
 * iPhone et petits écrans : le nom du cours en haut de chaque page ouvre la feuille. Avec un seul cours, juste
 * son nom (rien à choisir) ; sans cours, rien : la page invite déjà à en créer un.
 */
export function CourseHeading({ open, onOpen }: { open: boolean; onOpen: () => void }) {
  const t = useTranslations("coursePicker");
  const { course, courses, ready } = useCourse();
  if (!ready) return <div className="skeleton mb-3 h-11 w-52 rounded-lg lg:hidden" aria-hidden="true" />;
  if (!course) return null;
  const name = "truncate text-[1.05rem] font-semibold text-ink-1";
  if (courses.length === 1) return <p className={`mb-3 leading-[2.75rem] lg:hidden ${name}`} lang={course.language || undefined}>{course.name}</p>;
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-haspopup="dialog"
      aria-expanded={open}
      aria-label={t("change", { name: course.name })}
      className="-ml-2 mb-3 flex min-h-11 max-w-full items-center gap-1.5 rounded-lg px-2 transition-colors active:bg-surface-2 lg:hidden"
    >
      <span className={name} lang={course.language || undefined}>{course.name}</span>
      <ChevronDown className="size-5 shrink-0 text-ink-3" strokeWidth={2} aria-hidden="true" />
    </button>
  );
}

/** La même liste que la barre latérale, en feuille du bas. Choisir un cours la ferme. */
export function CourseSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const t = useTranslations("coursePicker");
  const { ref, onCancel, onKeyDown } = useModalDialog(open, onClose);
  const title = useId();
  // Le focus va au cours ouvert, pas au champ de filtre : le clavier de l'iPhone cacherait la liste.
  useEffect(() => {
    if (open) ref.current?.querySelector<HTMLElement>('[role="option"][tabindex="0"]')?.focus();
  }, [open, ref]);
  return (
    <dialog
      ref={ref}
      aria-labelledby={title}
      onCancel={onCancel}
      onKeyDown={onKeyDown}
      className="drawer-dialog sheet-dialog fixed inset-0 m-0 h-dvh max-h-none w-screen max-w-none border-0 bg-transparent p-0 text-ink-1 backdrop:bg-scrim"
    >
      <button type="button" onClick={onClose} aria-label={t("closeBackdrop")} tabIndex={-1} className="absolute inset-0 cursor-default" />
      <div
        className="drawer-panel absolute inset-x-0 bottom-0 mx-auto flex max-h-[85dvh] max-w-xl flex-col rounded-t-xl border-t border-line-strong bg-[var(--picker-bg)] px-4 pb-[max(0.75rem,env(safe-area-inset-bottom))] [--picker-bg:var(--color-surface-1)]"
      >
        <div className="flex h-14 shrink-0 items-center justify-between">
          <h2 id={title} className="text-[1.05rem] font-semibold">{t("title")}</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label={t("close")}
            className="-mr-2 grid size-11 place-items-center rounded-lg text-ink-3 transition-colors hover:bg-surface-2 hover:text-ink-1"
          >
            <X className="size-5" strokeWidth={2} aria-hidden="true" />
          </button>
        </div>
        <CoursePicker open={open} onDone={onClose} />
        {open && <CourseNotice className="mt-2" />}
      </div>
    </dialog>
  );
}
