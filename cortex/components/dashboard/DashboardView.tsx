"use client";

import { useApi, asText } from "@/lib/ux/api";
import type { Dash } from "@/lib/ux/types";
import { Coverage } from "@/components/dashboard/Coverage";
import { Deadline } from "@/components/dashboard/Deadline";
import { Doors } from "@/components/dashboard/Doors";
import { FirstSteps } from "@/components/dashboard/FirstSteps";
import { JobBanner } from "@/components/dashboard/JobBanner";
import { LatestGenerations } from "@/components/dashboard/LatestGenerations";
import { NextUpBlock } from "@/components/dashboard/NextUpBlock";
import { OnboardingHero } from "@/components/dashboard/OnboardingHero";
import { UpNext } from "@/components/dashboard/UpNext";
import { LoadError } from "@/components/ui/LoadError";
import { PageHeader } from "@/components/ui/PageHeader";
import { Panel, Skeleton } from "@/components/ui/primitives";
import { useTranslations } from "use-intl/react";

// Gabarit M2 : la colonne de travail et, à droite, une colonne de faits séparée par un filet.
// Au téléphone, une seule colonne : les blocs se suivent au même pas, sans filet entre eux.
// `grid-cols-1` (minmax(0, 1fr)) : une piste automatique prendrait la largeur de son contenu et
// sortirait de l'écran au téléphone.
const frame = "grid grid-cols-1 gap-y-7 border-t border-line py-5 lg:grid-cols-[minmax(0,1fr)_20.5rem] lg:gap-y-0 lg:py-0";
const mainCol = "grid min-w-0 grid-cols-1 content-start gap-7 lg:col-start-1 lg:row-start-1 lg:py-5 lg:pr-6";
const sideCol = "grid min-w-0 grid-cols-1 content-start gap-7 lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:border-l lg:border-line lg:py-5 lg:pl-5";

export function DashboardView() {
  const t = useTranslations("home");
  const navT = useTranslations("nav");
  const { data, loading, error, refetch } = useApi<Dash>("/api/dashboard");

  return (
    <div className="grid min-w-0 gap-5">
      <PageHeader title={navT("dashboard")} />
      {loading ? (
        <DashboardSkeleton />
      ) : error || !data ? (
        <LoadError title={t("loadTitle")} hint={t("loadHint")} onRetry={refetch} />
      ) : (
        <DashboardBody data={data} onRefetch={refetch} />
      )}
    </div>
  );
}

/**
 * Le tableau de bord d'un cours. La prochaine chose à faire d'abord (ou, tant que le cours n'est
 * pas préparé, le geste pour le préparer), puis l'échéance, la couverture et les dernières
 * générations. Une génération en cours remonte ses générations juste sous la priorité : c'est ce
 * que l'on vient voir ; sinon elles ferment la page.
 */
export function DashboardBody({ data, onRefetch }: { data: Dash; onRefetch: () => void }) {
  const next = data.next;
  const nextLabel = next ? asText(next.label) : null;
  // Rien d'actionnable (cours pas analysé, ou données inutilisables) : on apprend à préparer le cours.
  const onboarding = !data.analyzed || !next || !nextLabel;
  const exams = data.exams ?? [];
  const running = !!data.job;

  // Un cours pas encore préparé n'a rien généré : la section n'apparaît que si elle a quelque chose à dire.
  const latest = (running || exams.length > 0 || !onboarding) && (
    <div className="min-w-0 lg:col-start-1 lg:row-start-2 lg:pb-5 lg:pr-6 lg:pt-2">
      <LatestGenerations exams={exams} running={running}>
        {data.job && (
          <JobBanner
            key={`${data.course.id}-${data.job.id}`}
            initial={data.job}
            onDone={onRefetch}
            className={exams.length > 0 ? "mb-3" : undefined}
          />
        )}
      </LatestGenerations>
    </div>
  );

  return (
    <div className={`${frame} lg:grid-rows-[auto_1fr]`}>
      <div className={mainCol}>
        {onboarding ? (
          <OnboardingHero courseName={data.course.name} />
        ) : (
          <>
            <NextUpBlock
              title={nextLabel}
              facts={{
                count: next.count,
                examWeight: next.examWeight,
                status: next.status,
                mastery: next.mastery,
                chapter: next.chapter ? { lectureNo: next.chapter.lectureNo, title: asText(next.chapter.title) } : null,
              }}
            />
            <UpNext topics={data.upNext ?? []} />
          </>
        )}
      </div>
      {running && latest}
      <aside className={sideCol}>
        <FirstSteps />
        <Deadline courseId={data.course.id} countdown={data.countdown} />
        <Coverage stats={data.stats} />
        <Doors weaknessCount={data.weaknesses.count} reviewsDue={data.schedule.due} />
      </aside>
      {!running && latest}
    </div>
  );
}

/** Squelette à la forme de la page : le bloc de priorité, la liste, la colonne de faits. */
function DashboardSkeleton() {
  const t = useTranslations("home");
  return (
    <div className={frame} aria-busy="true" aria-label={t("loadingLabel")}>
      <div className={mainCol}>
        <Panel className="grid grid-cols-1 gap-3 p-5 sm:p-6">
          <Skeleton className="h-4 w-40" />
          <Skeleton className="h-9 w-[24rem] max-w-full" />
          <Skeleton className="h-4 w-[32rem] max-w-full" />
          <Skeleton className="mt-1 h-11 w-36" />
        </Panel>
        <div className="grid gap-3">
          <Skeleton className="h-4 w-16" />
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-10" />
          ))}
        </div>
      </div>
      <div className={sideCol}>
        {[0, 1].map((i) => (
          <div key={i} className="grid gap-3">
            <Skeleton className="h-4 w-24" />
            <Skeleton className="h-8" />
            <Skeleton className="h-8" />
          </div>
        ))}
      </div>
    </div>
  );
}
