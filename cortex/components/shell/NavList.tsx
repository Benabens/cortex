"use client";

import { useId } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/ux/cn";
import { NAV_GROUPS, isActive } from "./nav";
import { useTranslations } from "use-intl/react";

/**
 * Navigation en trois groupes titrés (barre latérale et tiroir du téléphone). La page active se lit
 * à son fond (plus clair en sombre, voile bleu en clair) et à son icône bleue, sans barre latérale
 * colorée. Lignes de 30 px à la souris, 44 px au doigt.
 */
export function NavList({ onNavigate }: { onNavigate?: () => void }) {
  const t = useTranslations("nav");
  const shellT = useTranslations("shell");
  const pathname = usePathname();
  // Deux listes vivent dans la page (barre latérale, tiroir) : chaque titre de groupe a son id.
  const uid = useId();
  return (
    <nav aria-label={shellT("mainNavigation")} className="flex flex-col gap-4 [@media(max-height:50rem)]:gap-2.5">
      {NAV_GROUPS.map((group) => {
        const titleId = `${uid}-${group.key}`;
        return (
          <div key={group.key}>
            <p id={titleId} className="px-2.5 pb-1.5 text-[0.8125rem] leading-4 text-ink-3">
              {t(group.labelKey)}
            </p>
            <ul aria-labelledby={titleId} className="flex flex-col gap-px">
              {group.items.map(({ href, labelKey, Icon }) => {
                const active = isActive(pathname, href);
                return (
                  <li key={href}>
                    <Link
                      href={href}
                      aria-current={active ? "page" : undefined}
                      onClick={onNavigate}
                      data-tour={href === "/" ? "method" : undefined}
                      className={cn(
                        "group flex h-9 items-center gap-3 rounded-shell px-2.5 text-[0.9375rem] transition-colors duration-quick [@media(max-height:50rem)]:h-8 pointer-coarse:h-11",
                        active
                          ? "bg-(--nav-active-bg) font-medium text-ink-1"
                          : "text-ink-2 hover:bg-card hover:text-ink-1"
                      )}
                    >
                      <Icon
                        className={cn("size-[1.125rem] shrink-0", active ? "text-accent-hi" : "text-ink-3 group-hover:text-ink-2")}
                        strokeWidth={1.75}
                        aria-hidden="true"
                      />
                      <span className="truncate">{t(labelKey)}</span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        );
      })}
    </nav>
  );
}
