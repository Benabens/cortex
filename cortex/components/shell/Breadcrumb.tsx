"use client";

import { usePathname } from "next/navigation";
import { ChevronRight } from "lucide-react";
import { useTranslations } from "use-intl/react";
import { useCourse } from "@/lib/ux/api";
import { cn } from "@/lib/ux/cn";
import { courseScoped, crumbFor, type Crumb } from "./nav";

function useCrumbLabel(crumb: Crumb | null): string | null {
  const nav = useTranslations("nav");
  const shell = useTranslations("shell");
  const revision = useTranslations("revisionPage");
  const reports = useTranslations("reportsPage");
  const qa = useTranslations("qa");
  if (!crumb) return null;
  switch (crumb.ns) {
    case "nav": return nav(crumb.key);
    case "shell": return shell(crumb.key);
    case "revisionPage": return revision(crumb.key);
    case "reportsPage": return reports(crumb.key);
    case "qa": return qa(crumb.key);
  }
}

/**
 * Fil d'Ariane du bandeau : le code du cours ouvert (là où la page en dépend), puis la page.
 * Rien ne se coupe à moitié : quand la place manque (pastille de génération), la page passe à la
 * ligne du dessous, masquée. Sous 1024 px le code n'y figure pas : le nom du cours est juste sous le
 * bandeau, en bouton qui ouvre la liste des cours (CourseHeading).
 */
export function Breadcrumb({ className }: { className?: string }) {
  const t = useTranslations("shell");
  const pathname = usePathname();
  const { course } = useCourse();
  const page = useCrumbLabel(crumbFor(pathname));
  const code = courseScoped(pathname) ? course?.code || course?.short || null : null;
  if (!page && !code) return null;
  return (
    <nav aria-label={t("breadcrumb")} className={cn("min-w-0", className)}>
      <ol className="flex h-5 min-w-0 flex-wrap content-start items-center gap-x-1.5 overflow-hidden text-[0.8125rem] leading-5">
        {code && <li className="hidden max-w-full min-w-0 truncate font-data text-ink-3 lg:block">{code}</li>}
        {page && (
          <li aria-current="page" className="flex max-w-full min-w-0 items-center gap-1.5 font-medium text-ink-1">
            {code && <ChevronRight className="hidden size-3.5 shrink-0 text-ink-3 lg:block" strokeWidth={1.75} aria-hidden="true" />}
            <span className="min-w-0 truncate">{page}</span>
          </li>
        )}
      </ol>
    </nav>
  );
}
