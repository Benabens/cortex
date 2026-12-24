"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { signOut } from "next-auth/react";
import { Button } from "@/components/ui/Button";
import { StatusLine } from "@/components/ui/Notice";
import { Input } from "@/components/ui/primitives";
import { useTranslations } from "use-intl/react";
import { section, sectionHint, sectionTitle } from "./section";

/**
 * Zone de danger : suppression de compte. Confirmation forte (retaper un mot),
 * pas de suppression en un clic. Après succès : déconnexion + retour à l'accueil.
 * Copie sobre (skill ux-copy), sans dramatiser.
 */
const CONFIRM_WORDS = new Set(["SUPPRIMER", "DELETE"]);

export function DeleteAccount() {
  const t = useTranslations("account.delete");
  const confirmWord = t("confirmWord");
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [state, setState] = useState<"idle" | "deleting" | "done">("idle");
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const triggerWrapRef = useRef<HTMLDivElement>(null);

  // Le mot affiché suit la langue ; les deux sont acceptés (comme par la route), quelle qu'elle soit.
  const canDelete = CONFIRM_WORDS.has(typed.trim()) && state === "idle";

  useEffect(() => {
    if (open) {
      setTyped("");
      setError(null);
      setState("idle");
      // focus l'input à l'ouverture
      const t = setTimeout(() => inputRef.current?.focus(), 30);
      return () => clearTimeout(t);
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const dialog = dialogRef.current;
    if (!dialog) return;
    const getFocusables = () => Array.from(dialog.querySelectorAll<HTMLElement>(
      'button:not([disabled]), input:not([disabled]), [href], [tabindex]:not([tabindex="-1"])'
    )).filter((el) => el.tabIndex >= 0 && el.getClientRects().length > 0);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        if (state === "idle") setOpen(false);
        return;
      }
      if (e.key !== "Tab") return;
      const focusables = getFocusables();
      const active = document.activeElement;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      // Un contrôle désactivé, ou le dialogue lui-même, n'est pas une étape
      // du cycle Tab. Aucun contrôle actif pendant la suppression : repli.
      if (!first || !focusables.includes(active as HTMLElement) || active === (e.shiftKey ? first : last)) {
        e.preventDefault();
        (e.shiftKey ? last ?? dialog : first ?? dialog).focus();
      }
    };
    const onFocusIn = (e: FocusEvent) => {
      if (e.target instanceof Node && !dialog.contains(e.target)) (getFocusables()[0] ?? dialog).focus();
    };
    window.addEventListener("keydown", onKey);
    document.addEventListener("focusin", onFocusIn);
    return () => {
      window.removeEventListener("keydown", onKey);
      document.removeEventListener("focusin", onFocusIn);
    };
  }, [open, state]);

  useEffect(() => {
    if (!open || state === "idle") return;
    dialogRef.current?.focus();
  }, [open, state]);

  useEffect(() => {
    if (!open) return;
    const trigger = triggerWrapRef.current?.querySelector("button");
    // Ne restituer qu'à la fermeture, jamais lors d'un changement d'état.
    return () => { if (trigger?.isConnected) trigger.focus(); };
  }, [open]);

  async function confirmDelete() {
    if (!canDelete) return;
    setState("deleting");
    setError(null);
    try {
      const res = await fetch("/api/account/delete", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ confirm: typed.trim() }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        setError(data.error ?? t("failed"));
        setState("idle");
        return;
      }
      setState("done");
      // Déconnexion puis retour à l'accueil (le compte n'existe plus).
      await signOut({ callbackUrl: "/" });
    } catch {
      setError(t("connectionFailed"));
      setState("idle");
    }
  }

  return (
    <section className={section}>
      <div className="grid gap-1">
        <h2 className={sectionTitle}>{t("title")}</h2>
        <p className={sectionHint}>
          {t("description")}
        </p>
      </div>
      {/* Un seul bouton dans ce conteneur : c'est lui qui reprend le focus à la fermeture. */}
      <div ref={triggerWrapRef}>
        <Button variant="danger" size="sm" onClick={() => setOpen(true)}>
          {t("title")}
        </Button>
      </div>

      {/* Rendu dans <body> : sous la page, l'enveloppe de transition (.page-enter) garde une
          transformation, et un ancêtre transformé devient le repère des éléments `fixed` —
          le dialogue se centrait sur la page entière et son titre sortait de l'écran. */}
      {open && createPortal(
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-4"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget && state === "idle") setOpen(false);
          }}
        >
          <div
            ref={dialogRef}
            role="dialog"
            tabIndex={-1}
            aria-modal="true"
            aria-labelledby="del-title"
            className="max-h-[calc(100dvh-2rem)] w-full max-w-md overflow-y-auto rounded-md border border-line-strong bg-surface-1 p-5 shadow-[var(--shadow-pop)]"
          >
            <h3 id="del-title" className="text-[0.9375rem] font-semibold leading-[1.3] text-ink-1">
              {t("dialogTitle")}
            </h3>
            <div className="mt-3 grid gap-2 text-[0.8125rem] leading-[1.5] text-ink-2">
              <p>{t("definitive")}</p>
              <ul className="grid list-disc gap-1 pl-5">
                <li>{t("itemAccount")}</li>
                <li>{t("itemCourses")}</li>
                <li>{t("itemFiles")}</li>
              </ul>
              <p className="text-ink-3">
                {t("anonymized")}
              </p>
            </div>

            <label htmlFor="del-confirm" className="mt-4 block text-[0.8125rem] leading-[1.5] text-ink-2">
              {t.rich("confirm", { word: () => <span className="font-semibold text-ink-1">{confirmWord}</span> })}
            </label>
            <Input
              id="del-confirm"
              ref={inputRef}
              type="text"
              autoComplete="off"
              value={typed}
              disabled={state === "deleting" || state === "done"}
              onChange={(e) => setTyped(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter" && canDelete) confirmDelete(); }}
              className="mt-1.5"
              placeholder={confirmWord}
            />

            {error && <StatusLine tone="error" className="mt-3">{error}</StatusLine>}
            {state === "done" && (
              <p className="mt-3 text-[0.8125rem] leading-[1.5] text-ink-2">{t("done")}</p>
            )}

            <div className="mt-5 flex flex-wrap justify-end gap-2.5">
              <Button variant="ghost" onClick={() => setOpen(false)} disabled={state === "deleting" || state === "done"}>
                {t("cancel")}
              </Button>
              {/* Contour rouge, jamais un aplat (design system) : le mot à retaper porte déjà la gravité. */}
              <Button type="button" variant="danger" onClick={confirmDelete} disabled={!canDelete}>
                {state === "deleting" ? t("deleting") : t("deleteForever")}
              </Button>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </section>
  );
}
