"use client";

import { useState } from "react";
import { ArchiveRestore, ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { useCourse } from "@/lib/ux/api";
import { useTranslations } from "use-intl/react";

/**
 * COURS ARCHIVÉS (réponse de Ben du 16/12) — repliés sous la liste des cours. Un cours archivé n'est plus
 * proposé au choix (sélecteur, page des cours, plan du semestre) ; ici on le voit et on le réactive. Rien
 * n'est rendu tant qu'aucun cours n'est archivé. Même tableau à filets que la liste, sans carte.
 */
export function ArchivedCourses() {
  const t = useTranslations("courses");
  const { archived, setArchived } = useCourse();
  const [busy, setBusy] = useState<string | null>(null);

  if (!archived.length) return null;

  // L'échec, comme la réussite, se dit dans le message de la coquille (CourseNotice).
  const restore = async (id: string) => {
    setBusy(id);
    await setArchived(id, false);
    setBusy(null);
  };

  return (
    <details className="group border-t border-line">
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 px-2 text-[0.875rem] font-medium text-ink-2 transition-colors duration-quick hover:text-ink-1 [&::-webkit-details-marker]:hidden">
        <ChevronDown className="size-4 shrink-0 -rotate-90 text-ink-3 transition-transform duration-quick group-open:rotate-0" strokeWidth={1.75} aria-hidden="true" />
        {t("archivedTitle", { count: archived.length })}
      </summary>
      <div className="grid gap-2 pb-2">
        <p className="max-w-[46rem] px-2 text-[0.8125rem] leading-[1.45] text-ink-3">{t("archivedHint")}</p>
        <ul>
          {archived.map((c) => (
            <li key={c.id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-line px-2 py-3 last:border-b-0">
              <div className="grid min-w-0 flex-1 basis-full gap-y-0.5 sm:basis-0">
                <p lang={c.language || undefined} className="text-[0.875rem] font-medium leading-[1.35] text-ink-2 [overflow-wrap:anywhere]">{c.name}</p>
                <p className="text-[0.8125rem] leading-[1.4] text-ink-3 [overflow-wrap:anywhere]">
                  {[c.code, c.university].filter(Boolean).join(" · ") || t("withoutDetails")}
                </p>
              </div>
              <Button
                size="sm"
                variant="ghost"
                loading={busy === c.id}
                disabled={busy !== null && busy !== c.id}
                onClick={() => restore(c.id)}
                aria-label={t("unarchiveCourse", { name: c.name })}
                className="-ml-3 sm:ml-0"
              >
                <ArchiveRestore className="size-3.5" strokeWidth={2} aria-hidden="true" />
                {t("unarchive")}
              </Button>
            </li>
          ))}
        </ul>
      </div>
    </details>
  );
}
