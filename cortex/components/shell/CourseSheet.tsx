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
  if (!ready) return <div className="skeleton mb-2 h-11 w-52 rounded-sm lg:hidden" aria-hidden="true" />;
  if (!course) return null;
  const name = "truncate text-[0.9375rem] font-medium text-ink-1";
  if (courses.length === 1) return <p className={`mb-2 leading-[2.75rem] lg:hidden ${name}`} lang={course.language || undefined}>{course.name}</p>;
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-haspopup="dialog"
      aria-expanded={open}
      aria-label={t("change", { name: course.name })}
      data-tour="courses"
      className="-ml-2 mb-2 flex min-h-11 max-w-full items-center gap-1.5 rounded-shell px-2 transition-colors duration-quick hover:bg-card active:bg-card lg:hidden"
    >
      <span className={name} lang={course.language || undefined}>{course.name}</span>
      <ChevronDown className="size-4 shrink-0 text-ink-3" strokeWidth={1.75} aria-hidden="true" />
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
        className="drawer-panel absolute inset-x-0 bottom-0 mx-auto flex max-h-[85dvh] max-w-xl flex-col rounded-t-md border-t border-line-strong bg-[var(--picker-bg)] px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] [--picker-bg:var(--drawer-bg)]"
      >
        <div className="flex h-12 shrink-0 items-center justify-between pl-2.5">
          <h2 id={title} className="text-[0.9375rem] font-semibold">{t("title")}</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label={t("close")}
            className="-mr-1.5 grid size-11 place-items-center rounded-shell text-ink-3 transition-colors duration-quick hover:bg-card hover:text-ink-1"
          >
            <X className="size-5" strokeWidth={1.75} aria-hidden="true" />
          </button>
        </div>
        <CoursePicker open={open} onDone={onClose} />
        {open && <CourseNotice className="mt-2" />}
      </div>
    </dialog>
  );
}
