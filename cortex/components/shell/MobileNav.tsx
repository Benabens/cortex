"use client";

import { X } from "lucide-react";
import { Wordmark } from "./Logo";
import Link from "next/link";
import { NavList } from "./NavList";
import { useModalDialog } from "@/lib/ux/use-modal-dialog";
import { useTranslations } from "use-intl/react";

/** Menu des pages. Le cours, lui, se change en haut de la page (CourseSheet), sans passer par ici. */
export function MobileNav({ open, onClose }: { open: boolean; onClose: () => void }) {
  const t = useTranslations("shell");
  const { ref, onCancel, onKeyDown } = useModalDialog(open, onClose);

  return (
    <dialog
      ref={ref}
      aria-label={t("navigation")}
      onCancel={onCancel}
      onKeyDown={onKeyDown}
      className="drawer-dialog fixed inset-0 m-0 h-dvh max-h-none w-screen max-w-none border-0 bg-transparent p-0 text-ink-1 backdrop:bg-scrim backdrop:backdrop-blur-sm"
    >
      <button type="button" onClick={onClose} aria-label={t("closeNavigation")}
        tabIndex={-1} className="absolute inset-0 cursor-default" />
      {/* Glissement d'entrée et de sortie en CSS (globals.css, .drawer-dialog) : le dialogue
          natif s'ouvre et se ferme d'un coup, @starting-style anime le tiroir à partir de là. */}
      <div className="drawer-panel absolute inset-y-0 left-0 flex w-[min(84vw,320px)] flex-col border-r border-line bg-[var(--drawer-bg)] shadow-[var(--shadow-hero)]">
        <div className="flex h-16 items-center justify-between px-5">
          <Wordmark markSize={28} />
          <button
            type="button"
            onClick={onClose}
            aria-label={t("closeMenu")}
            autoFocus
            className="grid size-11 place-items-center rounded-md text-ink-3 transition-colors hover:bg-surface-2 hover:text-ink-1"
          >
            <X className="size-5" />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto overscroll-contain px-3">
          <NavList onNavigate={onClose} />
          <div className="my-3 border-t border-line" />
          <Link href="/cours" onClick={onClose} className="flex min-h-11 items-center px-3 text-sm text-ink-2">{t("manageCourses")}</Link>
        </div>
      </div>
    </dialog>
  );
}
