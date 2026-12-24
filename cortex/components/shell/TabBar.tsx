"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTranslations } from "use-intl/react";
import { cn } from "@/lib/ux/cn";
import { MOBILE_TABS, isActive } from "./nav";

/**
 * Barre d'onglets du téléphone : les cinq écrans de révision, au pouce. Les autres pages
 * s'ouvrent par le menu de l'en-tête. La marge du bas suit l'encoche de l'iPhone
 * (safe-area), que `viewport-fit=cover` laisse à la page.
 */
export function TabBar() {
  const t = useTranslations("nav");
  const shellT = useTranslations("shell");
  const pathname = usePathname();
  return (
    <nav
      aria-label={shellT("tabs")}
      className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-5 border-t border-line-strong bg-surface-1 px-[env(safe-area-inset-left)] pb-[calc(0.25rem+env(safe-area-inset-bottom))] pt-1 lg:hidden"
    >
      {MOBILE_TABS.map(({ href, labelKey, Icon }) => {
        const active = isActive(pathname, href);
        return (
          <Link
            key={href}
            href={href}
            aria-current={active ? "page" : undefined}
            data-tour={href === "/" ? "method" : undefined}
            className={cn(
              "flex h-12 min-w-0 flex-col items-center justify-center gap-1 rounded-shell px-0.5 text-[0.6875rem] leading-none transition-colors duration-quick",
              active ? "font-medium text-ink-1" : "text-ink-3"
            )}
          >
            <Icon className={cn("size-5 shrink-0", active && "text-accent-hi")} strokeWidth={1.75} aria-hidden="true" />
            <span className="max-w-full truncate">{t(labelKey)}</span>
          </Link>
        );
      })}
    </nav>
  );
}
