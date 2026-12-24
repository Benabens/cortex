"use client";

import { FolderOpen } from "lucide-react";
import { PageHeader } from "@/components/ui/PageHeader";
import { LoadError } from "@/components/ui/LoadError";
import { EmptyState, Skeleton } from "@/components/ui/primitives";
import { FileManager, useReindex } from "@/components/sources/FileManager";
import { ImportPanel } from "@/components/sources/ImportPanel";
import { BackToCloudNote, CloudRetentionBanner } from "@/components/sources/OriginalsNotes";
import { useApi } from "@/lib/ux/api";
import type { SourcesResp } from "@/lib/ux/sources";
import { useTranslations } from "use-intl/react";

export default function SourcesPage() {
  const t = useTranslations("sources");
  const { data, loading, error, refetch } = useApi<SourcesResp>("/api/sources");
  const reindex = useReindex(refetch);

  return (
    <div className="flex min-w-0 flex-col gap-6">
      <PageHeader
        title={t("title")}
        description={t("description")}
      />
      {data?.originals && <CloudRetentionBanner originals={data.originals} />}
      {data?.originals && <BackToCloudNote originals={data.originals} />}
      {/* Reclassement d'un fichier : annoncé sans voler le focus, et toujours monté (la liste se
          démonte pendant son rechargement). */}
      <p role="status" aria-live="polite" className={reindex.notice ? "text-[0.8125rem] leading-normal text-ink-2" : "sr-only"}>
        {reindex.notice}
      </p>
      {/* Le corpus à gauche, l'import en panneau latéral séparé par un filet (sous le corpus tant que
          l'écran n'a pas la place des deux). */}
      <div className="grid items-start gap-8 xl:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="min-w-0">
          {/* Squelette UNIQUEMENT au premier chargement : un refetch (ex. coche « Référence »)
              garde la liste montée, sans saut ni remontage. */}
          {loading && !data ? (
            <CorpusSkeleton label={t("loading")} />
          ) : error ? (
            <LoadError title={t("loadTitle")} hint={t("loadHint")} onRetry={refetch} />
          ) : !data || (data.exams.length === 0 && data.corpus.length === 0) ? (
            <EmptyState Icon={FolderOpen} title={t("emptyTitle")} hint={t("emptyHint")} />
          ) : (
            <FileManager data={data} onChanged={refetch} reindex={reindex} />
          )}
        </div>
        <aside aria-labelledby="sources-import" className="min-w-0 border-t border-line pt-6 xl:border-l xl:border-t-0 xl:pl-8 xl:pt-0">
          <ImportPanel onChanged={refetch} unread={data?.unread} originals={data?.originals} />
        </aside>
      </div>
    </div>
  );
}

/**
 * Le corpus pendant son premier chargement : la forme du tableau (titre, filtres, lignes à filets).
 * Au téléphone les actions d'une ligne passent sous son titre, ici aussi : sinon l'import, plus bas,
 * saute quand la liste arrive.
 */
function CorpusSkeleton({ label }: { label: string }) {
  return (
    <div role="status" aria-busy="true" aria-label={label} className="flex flex-col gap-4">
      <Skeleton className="h-5 w-48" />
      <div className="flex gap-2">
        <Skeleton className="h-8 w-24" />
        <Skeleton className="h-8 w-28" />
        <Skeleton className="h-8 w-20" />
      </div>
      <div className="border-y border-line">
        {[0, 1, 2, 3, 4].map((row) => (
          <div key={row} className="flex flex-col gap-3 border-t border-line py-4 first:border-t-0 md:flex-row md:items-center md:justify-between md:gap-6">
            <Skeleton className="h-4 w-2/5" />
            <Skeleton className="h-9 w-3/4 md:h-4 md:w-1/4" />
          </div>
        ))}
      </div>
    </div>
  );
}
