// i18n-allow-file: console interne du seul propriétaire (404 pour tout autre compte), en français
"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { ArrowLeft, Banknote, ExternalLink, Gauge, Repeat, Shapes, Users } from "lucide-react";
import type { AdminLink } from "@/lib/admin/links";
import { cn } from "@/lib/ux/cn";

export const ADMIN_NAV = [
  { href: "/admin", label: "Cockpit", icon: Gauge },
  { href: "/admin/revenus", label: "Revenus et coûts", icon: Banknote },
  { href: "/admin/retention", label: "Croissance et rétention", icon: Repeat },
  { href: "/admin/produit", label: "Produit", icon: Shapes },
  { href: "/admin/comptes", label: "Comptes", icon: Users },
] as const;

/** Garde la période et la comparaison d'une page à l'autre (la métrique choisie reste propre au cockpit). */
function useKeep(): string {
  const params = useSearchParams();
  const q = new URLSearchParams();
  for (const k of ["p", "cmp"]) {
    const v = params.get(k);
    if (v) q.set(k, v);
  }
  const s = q.toString();
  return s ? `?${s}` : "";
}

function isActive(pathname: string, href: string) {
  return href === "/admin" ? pathname === "/admin" : pathname === href || pathname.startsWith(`${href}/`);
}

export function AdminSidebar({ tools }: { tools: AdminLink[] }) {
  const pathname = usePathname() ?? "/admin";
  const keep = useKeep();
  return (
    <aside className="sticky top-0 hidden h-dvh w-56 shrink-0 flex-col border-r border-line px-3 py-5 lg:flex">
      <Link href={`/admin${keep}`} className="mx-2 flex items-baseline gap-2 rounded-sm">
        <span className="font-brand text-lg leading-none text-ink-1">cortex.</span>
        <span className="text-[0.8rem] text-ink-3">console</span>
      </Link>
      <nav aria-label="Console" className="mt-7 flex flex-col gap-0.5">
        {ADMIN_NAV.map(({ href, label, icon: Icon }) => {
          const active = isActive(pathname, href);
          return (
            <Link
              key={href}
              href={`${href}${keep}`}
              aria-current={active ? "page" : undefined}
              className={cn(
                "flex items-center gap-2.5 rounded-sm px-2.5 py-1.5 text-[0.85rem] transition-colors duration-150",
                active ? "bg-wash-hi text-ink-1" : "text-ink-2 hover:bg-wash hover:text-ink-1",
              )}
            >
              <Icon className={cn("size-4 shrink-0", active ? "text-accent-hi" : "text-ink-3")} strokeWidth={2} aria-hidden="true" />
              {label}
            </Link>
          );
        })}
      </nav>
      <div className="mt-auto flex flex-col gap-0.5">
        <p className="px-2.5 pb-1 text-[0.75rem] text-ink-4">Outils externes</p>
        {tools.map((l) => (
          <a key={l.key} href={l.href} target="_blank" rel="noopener noreferrer"
            className="flex items-center justify-between rounded-sm px-2.5 py-1.5 text-[0.8rem] text-ink-2 transition-colors duration-150 hover:bg-wash hover:text-ink-1">
            {l.label}
            <ExternalLink className="size-3.5 text-ink-4" strokeWidth={2} aria-hidden="true" />
          </a>
        ))}
        <Link href="/" className="mt-3 flex items-center gap-2 rounded-sm px-2.5 py-1.5 text-[0.8rem] text-ink-3 transition-colors duration-150 hover:bg-wash hover:text-ink-1">
          <ArrowLeft className="size-3.5" strokeWidth={2} aria-hidden="true" />
          Retour à l’app
        </Link>
      </div>
    </aside>
  );
}

/** Mobile : barre du haut, navigation qui défile de côté sans faire défiler la page. */
export function AdminTopbar() {
  const pathname = usePathname() ?? "/admin";
  const keep = useKeep();
  return (
    <header className="sticky top-0 z-10 border-b border-line bg-bg/95 backdrop-blur lg:hidden">
      <div className="flex items-baseline gap-2 px-4 pt-3">
        <span className="font-brand text-base leading-none text-ink-1">cortex.</span>
        <span className="text-[0.75rem] text-ink-3">console</span>
      </div>
      <nav aria-label="Console" className="flex gap-1 overflow-x-auto px-3 py-2 [scrollbar-width:none]">
        {ADMIN_NAV.map(({ href, label }) => {
          const active = isActive(pathname, href);
          return (
            <Link key={href} href={`${href}${keep}`} aria-current={active ? "page" : undefined}
              className={cn("shrink-0 rounded-sm px-2.5 py-1 text-[0.8rem] whitespace-nowrap", active ? "bg-wash-hi text-ink-1" : "text-ink-3")}>
              {label}
            </Link>
          );
        })}
      </nav>
    </header>
  );
}
