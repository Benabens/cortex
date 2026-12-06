// i18n-allow-file: console interne du seul propriétaire (404 pour tout autre compte), en français
"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { CornerDownLeft, Search } from "lucide-react";
import { buildCommands, filterCommands, goTarget, pageHref, type Command } from "@/lib/admin/commands";
import type { AdminLink } from "@/lib/admin/links";
import { ADMIN_NAV } from "@/lib/admin/nav";
import { cn } from "@/lib/ux/cn";

/** Les boutons « Rechercher » de la barre latérale et du haut ouvrent la palette par cet événement. */
export const OPEN_PALETTE = "admin:palette";

const isTyping = (el: EventTarget | null) =>
  el instanceof HTMLElement && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));

const SHORTCUTS: Array<[string, string]> = [
  ["⌘ K", "Ouvrir ou fermer la palette"],
  ...ADMIN_NAV.map((n): [string, string] => [`G puis ${n.key.toUpperCase()}`, n.label]),
  ["/", "Chercher un compte (page Comptes)"],
  ["⌘ ↵", "Exécuter la requête (page Données)"],
  ["?", "Cette aide"],
  ["Échap", "Fermer"],
];

/**
 * Palette ⌘K et raccourcis clavier de la console. Sans animation : on l'ouvre cent fois par jour.
 * `<dialog>` natif : focus piégé, Échap et retour du focus fournis par le navigateur.
 */
export function CommandPalette({ tools, presets }: { tools: AdminLink[]; presets: Array<{ id: string; title: string }> }) {
  const router = useRouter();
  const pathname = usePathname() ?? "/admin";
  const params = useSearchParams();
  const search = params.toString();
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const last = useRef<{ key: string; at: number } | null>(null);
  const [mode, setMode] = useState<"commands" | "help">("commands");
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [note, setNote] = useState<string | null>(null);
  const listId = useId();

  const commands = useMemo(
    () => buildCommands({ pathname, search, tools: tools.map((t) => ({ label: t.label, href: t.href })), presets }),
    [pathname, search, tools, presets],
  );
  const results = useMemo(() => {
    const found = filterCommands(commands, query);
    const q = query.trim();
    // Toujours possible : chercher ce qu'on a tapé parmi les comptes (e-mail, id, pays).
    if (q) found.push({ id: "account", group: "Actions", label: `Chercher un compte : « ${q} »`, run: { kind: "href", href: `/admin/comptes?q=${encodeURIComponent(q)}` } });
    return found;
  }, [commands, query]);

  const open = useCallback((next: "commands" | "help") => {
    const d = dialog.current;
    if (!d) return;
    setMode(next);
    setQuery("");
    setActive(0);
    setNote(null);
    if (!d.open) d.showModal();
    input.current?.focus();
  }, []);
  const close = () => dialog.current?.close();

  const execute = async (c: Command) => {
    const run = c.run;
    if (run.kind === "help") return open("help");
    if (run.kind === "external") {
      window.open(run.href, "_blank", "noopener,noreferrer");
      return close();
    }
    if (run.kind === "refresh") {
      setNote("Calcul…");
      const res = await fetch("/api/admin/refresh", { method: "POST" }).catch(() => null);
      if (!res?.ok) return setNote("Échec de l'actualisation, réessaie.");
      router.refresh();
      return close();
    }
    close();
    router.push(run.href);
  };

  useEffect(() => {
    const onOpen = () => open("commands");
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        if (dialog.current?.open) dialog.current.close();
        else open("commands");
        return;
      }
      if (dialog.current?.open || e.metaKey || e.ctrlKey || e.altKey || isTyping(e.target)) return;
      if (e.key === "?") {
        e.preventDefault();
        open("help");
        return;
      }
      const key = e.key.toLowerCase();
      const now = Date.now();
      const target = goTarget(last.current, key, now);
      last.current = target ? null : { key, at: now };
      if (target) {
        e.preventDefault();
        router.push(pageHref(target, window.location.search));
      }
    };
    window.addEventListener(OPEN_PALETTE, onOpen);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener(OPEN_PALETTE, onOpen);
      window.removeEventListener("keydown", onKey);
    };
  }, [open, router]);

  const current = Math.min(active, Math.max(0, results.length - 1));
  const optionId = (i: number) => `${listId}-o${i}`;
  useEffect(() => {
    if (mode === "commands") document.getElementById(`${listId}-o${current}`)?.scrollIntoView({ block: "nearest" });
  }, [current, listId, mode]);

  const onInputKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const n = results.length;
      if (n) setActive((current + (e.key === "ArrowDown" ? 1 : n - 1)) % n);
    } else if (e.key === "Enter") {
      e.preventDefault();
      const c = results[current];
      if (c) void execute(c);
    }
  };

  // Groupes dans l'ordre du résultat, l'index global gardé pour le clavier.
  const groups: Array<{ name: string; items: Array<{ c: Command; i: number }> }> = [];
  results.forEach((c, i) => {
    const g = groups.find((x) => x.name === c.group);
    if (g) g.items.push({ c, i });
    else groups.push({ name: c.group, items: [{ c, i }] });
  });

  return (
    <dialog
      ref={dialog}
      aria-label={mode === "help" ? "Raccourcis clavier" : "Palette de commandes"}
      onClick={(e) => {
        // Clic sur le fond (hors de la boîte) : ferme.
        if (e.target === e.currentTarget) close();
      }}
      className="mx-auto mt-[12vh] mb-auto w-[min(36rem,calc(100vw-2rem))] overflow-hidden rounded-md border border-line-strong bg-surface-2 p-0 text-ink-1 shadow-[0_8px_24px_rgba(0,0,0,0.4)] backdrop:bg-black/55"
    >
      {mode === "help" ? (
        <div className="px-5 py-4">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-[0.95rem] font-semibold">Raccourcis clavier</h2>
            <button type="button" onClick={() => open("commands")} className="text-[0.8rem] text-ink-3 hover:text-ink-1">Commandes</button>
          </div>
          <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5 text-[0.82rem]">
            {SHORTCUTS.map(([k, v]) => (
              <div key={k} className="contents">
                <dt><kbd className="rounded border border-line px-1.5 py-0.5 font-data text-[0.72rem] whitespace-nowrap text-ink-2">{k}</kbd></dt>
                <dd className="text-ink-2">{v}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-4 text-[0.75rem] text-ink-3">Les raccourcis à une touche ne jouent pas pendant la saisie dans un champ.</p>
        </div>
      ) : (
        <>
          <div className="flex items-center gap-2.5 border-b border-line px-4">
            <Search className="size-4 shrink-0 text-ink-3" strokeWidth={2} aria-hidden="true" />
            <input
              ref={input}
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setActive(0);
              }}
              onKeyDown={onInputKey}
              role="combobox"
              aria-expanded="true"
              aria-controls={listId}
              aria-activedescendant={results.length ? optionId(current) : undefined}
              aria-autocomplete="list"
              aria-label="Commande, page ou compte"
              placeholder="Page, période, requête ou compte…"
              spellCheck={false}
              className="h-12 min-w-0 flex-1 bg-transparent text-[0.9rem] text-ink-1 placeholder:text-ink-3 focus:outline-none"
            />
            <kbd className="rounded border border-line px-1.5 py-0.5 font-data text-[0.7rem] text-ink-3">Échap</kbd>
          </div>
          <div id={listId} role="listbox" aria-label="Commandes" className="max-h-[min(26rem,55vh)] overflow-y-auto p-1.5">
            {groups.map((g) => (
              <div key={g.name} role="group" aria-label={g.name} className="pb-1">
                <p aria-hidden="true" className="px-2.5 pt-2 pb-1 text-[0.72rem] text-ink-3">{g.name}</p>
                {g.items.map(({ c, i }) => (
                  <div
                    key={c.id}
                    id={optionId(i)}
                    role="option"
                    aria-selected={i === current}
                    onMouseMove={() => i !== current && setActive(i)}
                    onClick={() => void execute(c)}
                    className={cn(
                      "flex cursor-pointer items-center justify-between gap-3 rounded-sm px-2.5 py-2 text-[0.85rem]",
                      i === current ? "bg-wash-hi text-ink-1" : "text-ink-2",
                    )}
                  >
                    <span className="min-w-0 truncate">{c.label}</span>
                    {c.hint ? (
                      <kbd className="shrink-0 font-data text-[0.7rem] text-ink-3">{c.hint}</kbd>
                    ) : i === current ? (
                      <CornerDownLeft className="size-3.5 shrink-0 text-ink-3" strokeWidth={2} aria-hidden="true" />
                    ) : null}
                  </div>
                ))}
              </div>
            ))}
          </div>
          <p aria-live="polite" className="border-t border-line px-4 py-2 text-[0.75rem] text-ink-3">
            {note ?? "↑ ↓ pour choisir, ↵ pour lancer, ? pour l'aide"}
          </p>
        </>
      )}
    </dialog>
  );
}

/** Ouvre la palette (boutons visibles : la souris et le téléphone n'ont pas de ⌘K). */
export function PaletteButton({ className, compact = false }: { className?: string; compact?: boolean }) {
  return (
    <button
      type="button"
      onClick={() => window.dispatchEvent(new Event(OPEN_PALETTE))}
      aria-label="Rechercher une page, une période ou un compte"
      aria-keyshortcuts="Meta+K Control+K"
      className={cn(
        "flex items-center gap-2 rounded-sm text-[0.8rem] text-ink-3 transition-colors duration-150 hover:text-ink-1",
        compact ? "size-9 justify-center" : "w-full justify-between border border-line px-2.5 py-1.5 hover:bg-wash",
        className,
      )}
    >
      <span className="flex items-center gap-2">
        <Search className="size-3.5" strokeWidth={2} aria-hidden="true" />
        {!compact && "Rechercher"}
      </span>
      {!compact && <kbd className="font-data text-[0.7rem]">⌘K</kbd>}
    </button>
  );
}
