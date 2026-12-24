"use client";

import Link from "next/link";
import { Library, LogOut, Sparkles, X } from "lucide-react";
import { signOut } from "next-auth/react";
import { useTranslations } from "use-intl/react";
import { Wordmark } from "./Logo";
import { NavList } from "./NavList";
import { Countdown } from "./Countdown";
import { SearchLink } from "./Sidebar";
import { GenerationPill } from "@/components/generation/GenerationPill";
import { useModalDialog } from "@/lib/ux/use-modal-dialog";

const ROW = "flex min-h-11 w-full items-center gap-2.5 rounded-shell px-2 text-left text-[0.8125rem] text-ink-2 transition-colors duration-quick hover:bg-card hover:text-ink-1";

/**
 * Menu du téléphone : la barre d'onglets ne porte que les cinq écrans de révision, ce tiroir
 * donne accès à tout le reste (recherche, les onze pages, Mes cours, intro, déconnexion) et dit en
 * entier la génération en cours : l'en-tête n'a pas la place de son étape ni du temps restant.
 * Le cours, lui, se change en haut de la page (CourseSheet), sans passer par ici.
 */
export function MobileNav({ open, onClose }: { open: boolean; onClose: () => void }) {
  const t = useTranslations("shell");
  const { ref, onCancel, onKeyDown } = useModalDialog(open, onClose);

  return (
    <dialog
      ref={ref}
      aria-label={t("navigation")}
      onCancel={onCancel}
      onKeyDown={onKeyDown}
      className="drawer-dialog fixed inset-0 m-0 h-dvh max-h-none w-screen max-w-none border-0 bg-transparent p-0 text-ink-1 backdrop:bg-scrim"
    >
      <button type="button" onClick={onClose} aria-label={t("closeNavigation")}
        tabIndex={-1} className="absolute inset-0 cursor-default" />
      {/* Glissement d'entrée et de sortie en CSS (globals.css, .drawer-dialog) : le dialogue
          natif s'ouvre et se ferme d'un coup, @starting-style anime le tiroir à partir de là. */}
      <div className="drawer-panel absolute inset-y-0 left-0 flex w-[min(86vw,20rem)] flex-col border-r border-line-strong bg-[var(--drawer-bg)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pt-[env(safe-area-inset-top)]">
        <div className="flex h-12 shrink-0 items-center justify-between pl-4 pr-1.5">
          <Wordmark markSize={24} textSize="1.375rem" gap="0.5rem" />
          <button
            type="button"
            onClick={onClose}
            aria-label={t("closeMenu")}
            autoFocus
            className="grid size-11 place-items-center rounded-shell text-ink-3 transition-colors duration-quick hover:bg-card hover:text-ink-1"
          >
            <X className="size-5" strokeWidth={1.75} aria-hidden="true" />
          </button>
        </div>

        <div className="drawer-body flex min-h-0 flex-1 flex-col">
          <div className="flex shrink-0 flex-col gap-1.5 px-2.5 pb-2">
            <SearchLink onNavigate={onClose} />
          </div>

          <div className="drawer-nav px-2.5 pb-3 pt-1">
            <div className="pb-3 empty:hidden">
              <GenerationPill placement="sidebar" onNavigate={onClose} />
            </div>
            <NavList onNavigate={onClose} />
          </div>

          <div className="shrink-0 border-t border-line px-2.5 pb-2 pt-2">
            <div className="px-2 pb-1 empty:hidden"><Countdown /></div>
            <Link href="/cours" onClick={onClose} className={ROW}>
              <Library className="size-4 shrink-0 text-ink-3" strokeWidth={1.75} aria-hidden="true" />
              {t("manageCourses")}
            </Link>
            <Link href="/bienvenue" onClick={onClose} className={ROW}>
              <Sparkles className="size-4 shrink-0 text-ink-3" strokeWidth={1.75} aria-hidden="true" />
              {t("replayIntro")}
            </Link>
            <button type="button" onClick={() => signOut({ callbackUrl: "/login" })} className={ROW}>
              <LogOut className="size-4 shrink-0 text-ink-3" strokeWidth={1.75} aria-hidden="true" />
              {t("signOut")}
            </button>
          </div>
        </div>
      </div>
    </dialog>
  );
}
