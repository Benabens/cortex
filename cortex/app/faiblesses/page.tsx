"use client";

import { PageHeader } from "@/components/ui/PageHeader";
import { WeaknessInbox } from "@/components/faiblesses/WeaknessInbox";
import { WeaknessBase } from "@/components/faiblesses/WeaknessBase";
import { LoadError } from "@/components/ui/LoadError";
import { Skeleton } from "@/components/ui/primitives";
import { useApi, useCourse } from "@/lib/ux/api";
import type { WeaknessesResp } from "@/lib/ux/weaknesses";
import { useTranslations } from "use-intl/react";

export default function FaiblessesPage() {
  const t = useTranslations("weaknessesPage");
  const { courseId, course } = useCourse();
  const { data, loading, error, refetch } = useApi<WeaknessesResp>("/api/weaknesses");

  return (
    <div className="flex flex-col gap-8">
      <PageHeader
        title={t("title")}
        description={t("description")}
      />

      <WeaknessInbox key={`inbox-${courseId}`} onAdded={refetch} />

      {loading ? (
        // La forme du tableau à venir : son filet de tête, puis trois lignes.
        <div aria-busy="true" aria-label={t("loading")}>
          <div className="flex items-center justify-between gap-3 border-b border-line pb-2">
            <Skeleton className="h-4 w-36" />
            <Skeleton className="h-[1.875rem] w-64 max-w-[50%] rounded-sm" />
          </div>
          {[0, 1, 2].map((i) => (
            <div key={i} className="flex items-center gap-3 border-b border-line px-2 py-2.5">
              <Skeleton className="h-3.5 w-3" />
              <div className="flex-1 space-y-1.5">
                <Skeleton className="h-4 w-1/2" />
                <Skeleton className="h-3 w-3/4" />
              </div>
              <Skeleton className="h-8 w-24 rounded-xs" />
            </div>
          ))}
        </div>
      ) : error || !data ? (
        <LoadError title={t("loadFailed")} hint={t("loadHint")} onRetry={refetch} />
      ) : (
        <WeaknessBase key={`base-${courseId}`} weaknesses={data.weaknesses} onChanged={refetch} language={course?.language} />
      )}
    </div>
  );
}
