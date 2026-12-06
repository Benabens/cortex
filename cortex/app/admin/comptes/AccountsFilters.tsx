// i18n-allow-file: console interne du seul propriétaire (404 pour tout autre compte), en français
"use client";
/**
 * Filtres de la table des comptes : tout passe par l'URL (vue partageable, retour arrière qui
 * marche). Recherche appliquée 250 ms après la dernière frappe ou à Entrée, « / » y amène le
 * focus. Changer un filtre ramène à la première page.
 */
import { Search } from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { cn } from "@/lib/ux/cn";

export type FilterOption = { value: string; label: string; count: number };

export function AccountsFilters({ plans, flags }: { plans: FilterOption[]; flags: FilterOption[] }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [pending, start] = useTransition();
  const [q, setQ] = useState(params.get("q") ?? "");
  const input = useRef<HTMLInputElement>(null);
  const plan = params.get("plan") ?? "";
  const flag = params.get("f") ?? "";

  const go = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams(params.toString());
    for (const [k, v] of Object.entries(patch)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    next.delete("page");
    const s = next.toString();
    start(() => router.replace(s ? `${pathname}?${s}` : pathname, { scroll: false }));
  };

  // Recherche différée : une requête par pause de frappe, pas par touche.
  const current = params.get("q") ?? "";
  useEffect(() => {
    if (q.trim() === current) return;
    const t = setTimeout(() => go({ q: q.trim() || null }), 250);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey) return;
      if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return;
      e.preventDefault();
      input.current?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2" aria-busy={pending}>
      <form
        role="search"
        className="relative w-full sm:w-72"
        onSubmit={(e) => {
          e.preventDefault();
          go({ q: q.trim() || null });
        }}
      >
        <label htmlFor="accounts-q" className="sr-only">Chercher un compte (e-mail, id, pays)</label>
        <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-ink-4" aria-hidden="true" />
        <input
          ref={input}
          id="accounts-q"
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="E-mail, id ou pays"
          autoComplete="off"
          spellCheck={false}
          className="h-8 w-full rounded-md border border-line bg-surface-1 pr-8 pl-8 text-[0.8rem] text-ink-1 placeholder:text-ink-3 focus:border-accent focus:outline-none"
        />
        {!q && <kbd className="pointer-events-none absolute top-1/2 right-2 -translate-y-1/2 rounded border border-line px-1 font-data text-[0.65rem] text-ink-3" aria-hidden="true">/</kbd>}
      </form>

      <label className="flex items-center gap-2 text-[0.78rem] text-ink-3">
        <span>Formule</span>
        <select
          value={plan}
          onChange={(e) => go({ plan: e.target.value || null })}
          className="h-8 max-w-[13rem] rounded-md border border-line bg-surface-1 px-2 text-[0.8rem] text-ink-1 focus:border-accent focus:outline-none"
        >
          <option value="">Toutes</option>
          {plans.map((p) => <option key={p.value} value={p.value}>{p.label} ({p.count})</option>)}
        </select>
      </label>

      <div role="group" aria-label="Filtrer" className="flex flex-wrap gap-1.5">
        {flags.map((o) => {
          const on = flag === o.value;
          return (
            <button
              key={o.value}
              type="button"
              aria-pressed={on}
              onClick={() => go({ f: on ? null : o.value })}
              className={cn(
                "h-8 rounded-full border px-3 text-[0.78rem] transition-colors duration-150 active:scale-[0.97]",
                on ? "border-accent bg-accent/15 text-ink-1" : "border-line text-ink-3 hover:border-line-strong hover:text-ink-2",
                o.value === "losing" && o.count > 0 && !on && "text-danger-hi",
              )}
            >
              {o.label} <span className="font-data text-ink-4">{o.count}</span>
            </button>
          );
        })}
      </div>

    </div>
  );
}
