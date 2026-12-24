"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { UserRound, LogOut, Sparkles } from "lucide-react";
import { signOut } from "next-auth/react";
import { useTranslations } from "use-intl/react";
import { cn } from "@/lib/ux/cn";

/**
 * Icône compte de la coquille (pied de la barre latérale) : un simple lien vers /compte ne
 * laissait nulle part de sortie rapide, se déconnecter exigeait d'ouvrir /compte. Disclosure
 * non modale (pas de rôle menu : des liens et boutons ordinaires, pas de navigation aux flèches
 * à coder). `placement="above"` ouvre le panneau vers le haut, pour un bouton posé en bas d'écran.
 */
export function AccountMenu({ placement = "below" }: { placement?: "below" | "above" }) {
  const t = useTranslations("shell");
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointer = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div ref={wrapRef} className="relative">
      <button
        ref={triggerRef}
        type="button"
        aria-label={t("account")}
        aria-haspopup="true"
        aria-expanded={open}
        aria-controls="account-menu-panel"
        onClick={() => setOpen((v) => !v)}
        className={cn(
          "grid size-7 place-items-center rounded-shell transition-colors duration-quick hover:bg-card hover:text-ink-1 pointer-coarse:size-11",
          open ? "bg-card-active text-ink-1" : "text-ink-3"
        )}
      >
        <UserRound className="size-4" strokeWidth={1.75} aria-hidden="true" />
      </button>

      {open && (
        <div
          id="account-menu-panel"
          className={cn(
            "account-pop absolute right-0 z-30 min-w-[11rem] overflow-hidden rounded-sm border border-line-strong bg-surface-2 py-1 shadow-[var(--shadow-pop)]",
            placement === "above" ? "bottom-[calc(100%+0.5rem)] origin-bottom-right" : "top-[calc(100%+0.5rem)] origin-top-right"
          )}
        >
          <Link
            href="/compte"
            onClick={() => setOpen(false)}
            className="flex min-h-9 items-center gap-2.5 px-3 text-[0.8125rem] text-ink-1 transition-colors duration-quick hover:bg-card pointer-coarse:min-h-11"
          >
            <UserRound className="size-4 shrink-0 text-ink-3" strokeWidth={1.75} aria-hidden="true" />
            {t("account")}
          </Link>
          <Link
            href="/bienvenue"
            onClick={() => setOpen(false)}
            className="flex min-h-9 items-center gap-2.5 px-3 text-[0.8125rem] text-ink-1 transition-colors duration-quick hover:bg-card pointer-coarse:min-h-11"
          >
            <Sparkles className="size-4 shrink-0 text-ink-3" strokeWidth={1.75} aria-hidden="true" />
            {t("replayIntro")}
          </Link>
          <button
            type="button"
            onClick={() => signOut({ callbackUrl: "/login" })}
            className="flex min-h-9 w-full items-center gap-2.5 px-3 text-left text-[0.8125rem] text-ink-1 transition-colors duration-quick hover:bg-card pointer-coarse:min-h-11"
          >
            <LogOut className="size-4 shrink-0 text-ink-3" strokeWidth={1.75} aria-hidden="true" />
            {t("signOut")}
          </button>
        </div>
      )}
    </div>
  );
}
