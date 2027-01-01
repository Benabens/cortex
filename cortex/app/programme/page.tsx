"use client";

import { useState } from "react";
import { FolderUp } from "lucide-react";
import { PageHeader } from "@/components/ui/PageHeader";
import { Button } from "@/components/ui/Button";
import { EmptyState, Skeleton } from "@/components/ui/primitives";
import { LoadError } from "@/components/ui/LoadError";
import { TwoPane } from "@/components/ui/TwoPane";
import { ReanalyzeButton } from "@/components/programme/ReanalyzeButton";
import { ProgramExplorer } from "@/components/programme/ProgramExplorer";
import { FallsScreen } from "@/components/programme/falls/FallsScreen";
import { Segmented } from "@/components/ui/Segmented";
import { useApi, useCourse } from "@/lib/ux/api";
import { buildTypes, lectureFromSearch, type ProgramResp } from "@/lib/ux/program";
import { useTranslations } from "use-intl/react";

export default function ProgrammePage() {
  const t = useTranslations("programPage");
  const tf = useTranslations("falls");
  const { course } = useCourse();
  const { data, loading, error, refetch } = useApi<ProgramResp>("/api/program");
  // « Ce qui tombe » dès qu'une annale est lue ; le plan du cours sinon, ou quand un lien ouvre un chapitre.
  const [view, setView] = useState<View | null>(null);

  if (loading) return <ProgrammeSkeleton title={t("title")} loadingLabel={t("loading")} />;

  if (error || !data) {
    return (
      <div className="flex flex-col gap-6">
        <PageHeader title={t("title")} />
        <LoadError title={t("loadFailed")} hint={t("loadHint")} onRetry={refetch} />
      </div>
    );
  }

  const types = buildTypes(data.topics, t);
  const chapters = data.chapters ?? [];
  const planOk = !!data.planOk;

  // Rien d'exploitable (cours non analysé) → état qui enseigne.
  if (types.length === 0) {
    return (
      <div className="flex flex-col gap-6">
        <PageHeader title={t("title")} description={t("emptyDescription")} />
        <EmptyState Icon={FolderUp} title={t("emptyTitle")} hint={t("emptyHint")}>
          <Button variant="primary" href="/sources">
            {t("addPastExams")}
          </Button>
        </EmptyState>
      </div>
    );
  }

  const falls = data.falls;
  const hasFalls = !!falls && falls.counted > 0;
  const shown: View = hasFalls ? view ?? (lectureFromSearch(window.location.search) == null ? "falls" : "plan") : "plan";
  const switcher = hasFalls ? (
    <Segmented
      label={tf("viewLabel")}
      variant="line"
      value={shown}
      onChange={setView}
      options={[{ value: "falls", label: tf("viewFalls") }, { value: "plan", label: tf("viewPlan") }]}
    />
  ) : null;

  if (shown === "falls" && falls) {
    return (
      <FallsScreen
        // Un autre cours repart de zéro : tri, type choisi et épreuve gardée sont ceux de CE cours.
        key={course?.id ?? ""}
        falls={falls}
        topics={data.topics}
        chapters={chapters}
        course={{ id: course?.id ?? "", name: course?.name ?? t("title"), teachers: course?.teachers ?? [], examDate: course?.examDate ?? null, language: course?.language }}
        switcher={switcher}
        footer={<ReanalyzeButton onDone={refetch} />}
      />
    );
  }

  return (
    <ProgramExplorer
      types={types}
      chapters={chapters}
      planOk={planOk}
      language={course?.language}
      header={
        <div className="grid gap-3">
          <PageHeader title={t("title")} description={t("description")} />
          {switcher}
          {!hasFalls && <p className="text-[0.8125rem] leading-[1.45] text-ink-3">{tf("noExams")}</p>}
        </div>
      }
      footer={<ReanalyzeButton onDone={refetch} />}
    />
  );
}

type View = "falls" | "plan";

/** Le chargement a la forme de l'écran : la liste à gauche, le chapitre en grand à droite. */
function ProgrammeSkeleton({ title, loadingLabel }: { title: string; loadingLabel: string }) {
  return (
    <div aria-busy="true" aria-label={loadingLabel}>
      <TwoPane
        listLabel={loadingLabel}
        detailLabel={loadingLabel}
        open={false}
        header={
          <div className="grid gap-4">
            <PageHeader title={title} />
            <Skeleton className="h-8 w-52 rounded-sm" />
          </div>
        }
        list={
          <div className="grid gap-3 px-3 pt-1">
            {[0, 1, 2, 3, 4].map((i) => (
              <div key={i} className="grid gap-2">
                <Skeleton className="h-4 w-3/4" />
                <Skeleton className="h-3 w-1/2" />
              </div>
            ))}
          </div>
        }
        detail={
          <div className="grid gap-6">
            <div className="grid gap-3">
              <Skeleton className="h-3 w-40" />
              <Skeleton className="h-10 w-4/5" />
            </div>
            <div className="grid gap-4">
              {[0, 1, 2, 3].map((i) => (
                <Skeleton key={i} className="h-12" />
              ))}
            </div>
          </div>
        }
      />
    </div>
  );
}
