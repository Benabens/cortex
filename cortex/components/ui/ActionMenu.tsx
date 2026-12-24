"use client";

import { useEffect, useId, useRef, useState } from "react";
import { MoreHorizontal, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/ux/cn";

export type MenuAction = { label: string; Icon: LucideIcon; onSelect: () => void; danger?: boolean; disabled?: boolean };

/**
 * Menu « … » d'une ligne : bouton de menu ARIA (flèches, Origine, Fin, Entrée, Échap ; Tab et un clic dehors
 * ferment). Le focus revient au bouton après Échap ; après une action, l'écran qui la reçoit décide.
 */
export function ActionMenu({ label, actions, className }: { label: string; actions: MenuAction[]; className?: string }) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const id = useId();

  useEffect(() => {
    if (!open) return;
    menu.current?.querySelector<HTMLElement>('[role="menuitem"]:not([disabled])')?.focus();
    const outside = (e: PointerEvent) => { if (!wrap.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    const items = Array.from(menu.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not([disabled])') ?? []);
    const at = items.indexOf(document.activeElement as HTMLElement);
    const to: Record<string, number> = { ArrowDown: (at + 1) % items.length, ArrowUp: (at - 1 + items.length) % items.length, Home: 0, End: items.length - 1 };
    if (e.key in to) {
      e.preventDefault();
      items[to[e.key]]?.focus();
    } else if (e.key === "Escape") {
      e.preventDefault();
      setOpen(false);
      trigger.current?.focus();
    } else if (e.key === "Tab") {
      setOpen(false);
    }
  };

  return (
    <div ref={wrap} className={cn("relative", className)}>
      <button
        ref={trigger}
        type="button"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => setOpen((v) => !v)}
        onKeyDown={(e) => { if (e.key === "ArrowDown") { e.preventDefault(); setOpen(true); } }}
        className="grid size-9 place-items-center rounded-shell text-ink-3 transition-colors duration-quick hover:bg-card hover:text-ink-1 aria-expanded:bg-card-active aria-expanded:text-ink-1 pointer-coarse:size-11"
      >
        <MoreHorizontal className="size-[1.125rem]" strokeWidth={1.75} aria-hidden="true" />
      </button>
      {open && (
        <div
          ref={menu}
          id={id}
          role="menu"
          aria-label={label}
          onKeyDown={onKeyDown}
          className="account-pop absolute right-0 top-[calc(100%+0.25rem)] z-10 min-w-44 origin-top-right overflow-hidden rounded-sm border border-line-strong bg-surface-2 py-1 shadow-[var(--shadow-pop)]"
        >
          {actions.map(({ label: name, Icon, onSelect, danger, disabled }) => (
            <button
              key={name}
              type="button"
              role="menuitem"
              tabIndex={-1}
              disabled={disabled}
              onClick={() => { setOpen(false); trigger.current?.focus(); onSelect(); }}
              className={cn(
                "flex min-h-9 w-full items-center gap-2.5 px-3 text-left text-[0.8125rem] transition-colors duration-quick hover:bg-card focus-visible:bg-card focus-visible:-outline-offset-2 disabled:opacity-50 pointer-coarse:min-h-11",
                danger ? "text-danger-hi" : "text-ink-1",
              )}
            >
              <Icon className={cn("size-4 shrink-0", !danger && "text-ink-3")} strokeWidth={1.75} aria-hidden="true" />
              {name}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
