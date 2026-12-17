"use client";

import { useState } from "react";
import { AlertTriangle, ArchiveRestore, ChevronDown } from "lucide-react";
import { Panel } from "@/components/ui/primitives";
import { Button } from "@/components/ui/Button";
import { useCourse } from "@/lib/ux/api";
import { useTranslations } from "use-intl/react";

/**
 * COURS ARCHIVÉS (réponse de Ben du 16/12) — repliés sous la liste des cours. Un cours archivé n'est plus
 * proposé au choix (sélecteur, page des cours, plan du semestre) ; ici on le voit et on le désarchive. Rien
 * n'est rendu tant qu'aucun cours n'est archivé.
 */
export function ArchivedCourses() {
  const t = useTranslations("courses");
  const { archived, courseId, refresh } = useCourse();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (!archived.length) return null;

  const unarchive = async (id: string) => {
    setBusy(id);
    setError(null);
    try {
      const res = await fetch(`/api/courses/${encodeURIComponent(id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ archived: false }),
      });
      const d = await res.json().catch(() => null);
      if (!res.ok) throw new Error(d?.error ?? t("errorStatus", { status: res.status }));
      // Le cours courant reste choisi ; sans cours courant (tout était archivé), on reprend celui-ci.
      await refresh(courseId || id);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <Panel className="overflow-hidden">
      <details className="group">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-4 px-4 py-3 transition-colors duration-150 hover:bg-surface-2/50 [&::-webkit-details-marker]:hidden">
          <span className="text-[0.9rem] font-medium text-ink-2">{t("archivedTitle", { count: archived.length })}</span>
          <ChevronDown className="size-4 shrink-0 text-ink-3 transition-transform duration-150 group-open:rotate-180" strokeWidth={2} aria-hidden="true" />
        </summary>
        <div className="flex flex-col gap-3 border-t border-line px-4 py-3">
          <p className="text-[0.8rem] leading-relaxed text-ink-3">{t("archivedHint")}</p>
          {error && (
            <p role="alert" className="inline-flex items-start gap-1.5 text-[0.8rem] text-danger-hi">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" strokeWidth={2.25} />
              {error}
            </p>
          )}
          <ul className="flex flex-col divide-y divide-line">
            {archived.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center gap-3 py-2.5 first:pt-0 last:pb-0">
                <div className="min-w-0 flex-1 basis-full sm:basis-0">
                  <p className="truncate text-[0.88rem] font-medium text-ink-2">{c.name}</p>
                  <p className="mt-0.5 truncate text-[0.76rem] text-ink-3">
                    {[c.code, c.university].filter(Boolean).join(" · ") || t("withoutDetails")}
                    <span className="text-ink-4"> · {c.id}</span>
                  </p>
                </div>
                <Button
                  size="sm"
                  variant="subtle"
                  loading={busy === c.id}
                  disabled={busy !== null && busy !== c.id}
                  onClick={() => unarchive(c.id)}
                  aria-label={t("unarchiveCourse", { name: c.name })}
                >
                  <ArchiveRestore className="size-3.5" strokeWidth={2.25} />
                  {t("unarchive")}
                </Button>
              </li>
            ))}
          </ul>
        </div>
      </details>
    </Panel>
  );
}
