"use client";

import { PageHeader } from "@/components/ui/PageHeader";
import { useEffect, useMemo, useState } from "react";
import { useApi, useCourse } from "@/lib/ux/api";
import { Button } from "@/components/ui/Button";
import { LoadError } from "@/components/ui/LoadError";
import { EmptyState, Skeleton } from "@/components/ui/primitives";
import { Segmented } from "@/components/ui/Segmented";
import { Toggle } from "@/components/ui/Toggle";
import { ListChecks } from "lucide-react";
import { useTranslations } from "use-intl/react";
import { ToReviewPanel } from "@/components/method/ToReviewPanel";
import type { ToReviewView } from "@/lib/method/folder-view";
import { BankItem, Coverage, EmptyTab, PlanItem, TopicGroup, rankLabel, type BankQuestion, type PlanQuestion, type TopicShare } from "./RevisionParts";

type Data = {
  course: string; source: string;
  /** La liste « à revoir » de l'étudiant (synchro légère) ; absent ou null = rien à montrer. */
  to_review?: ToReviewView | null;
  bank: { stats: { qcm: number; open: number; byTopic: TopicShare[] }; qcm: BankQuestion[]; open: BankQuestion[] };
  plan: { stats: { qcm: number; open: number; topics: number }; questions: PlanQuestion[] };
};

function groupByTopic<T extends { topic: string; lectureRank: number | null }>(arr: T[]) {
  const m = new Map<string, { topic: string; lectureRank: number | null; items: T[] }>();
  for (const q of arr) { const k = q.topic; if (!m.has(k)) m.set(k, { topic: k, lectureRank: q.lectureRank, items: [] }); m.get(k)!.items.push(q); }
  return [...m.values()].sort((a, b) => (a.lectureRank ?? 99) - (b.lectureRank ?? 99) || a.topic.localeCompare(b.topic));
}

export default function RevisionPage() {
  const t = useTranslations("revisionPage");
  const { courseId, ready, course } = useCourse();
  const language = course?.language || undefined; // "" = langue pas encore détectée : pas de lang vide
  // Données via le crochet commun : il expose l'ERREUR et une reprise : avant,
  // un catch muet laissait l'écran en squelette pour toujours.
  const { data: loaded, loading: fetching, error, refetch } = useApi<Data>("/api/revision");
  // Au changement de cours, les données de l'ancien ne sont pas montrées le temps
  // du rechargement ; compte sans cours : rien à charger, état vide.
  const d = loaded && (!loaded.course || loaded.course === courseId) ? loaded : null;
  const loading = !ready || (!!courseId && (fetching || (!d && !error)));
  const [tab, setTab] = useState<"qcm" | "open" | "plan">("qcm");
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [reveal, setReveal] = useState<Record<number, boolean>>({});
  const [done, setDone] = useState<Record<string, boolean>>({});
  const [hideDone, setHideDone] = useState(false);

  // progression locale : coche « fait » par question, persiste entre sessions (localStorage, par cours)
  useEffect(() => {
    if (!d?.course) return;
    try {
      const raw = localStorage.getItem(`cortex:revision:done:${d.course}`);
      /* eslint-disable react-hooks/set-state-in-effect -- hydratation locale après montage, sans accès au stockage pendant le rendu */
      setDone(raw ? JSON.parse(raw) : {});
      setHideDone(localStorage.getItem(`cortex:revision:hideDone:${d.course}`) === "1");
      /* eslint-enable react-hooks/set-state-in-effect */
    } catch {}
  }, [d?.course]);
  const toggleDone = (k: string) => setDone((prev) => {
    const next: Record<string, boolean> = { ...prev, [k]: !prev[k] };
    if (!next[k]) delete next[k];
    try { localStorage.setItem(`cortex:revision:done:${d?.course}`, JSON.stringify(next)); } catch {}
    return next;
  });
  const toggleHide = () => setHideDone((v) => {
    const nv = !v;
    try { localStorage.setItem(`cortex:revision:hideDone:${d?.course}`, nv ? "1" : "0"); } catch {}
    return nv;
  });
  const resetDone = () => { setDone({}); try { localStorage.removeItem(`cortex:revision:done:${d?.course}`); } catch {} };
  const qcmGroups = useMemo(() => groupByTopic(d?.bank.qcm ?? []), [d]);
  const openGroups = useMemo(() => groupByTopic(d?.bank.open ?? []), [d]);
  const planGroups = useMemo(() => groupByTopic(d?.plan.questions ?? []), [d]);
  const totBank = (d?.bank.stats.qcm ?? 0) + (d?.bank.stats.open ?? 0);
  const doneTotal = Object.values(done).filter(Boolean).length;
  const toggleGroup = (key: string) => setOpen((o) => ({ ...o, [key]: !o[key] }));
  const revealAnswer = (id: number) => setReveal((r) => ({ ...r, [id]: true }));

  return (
    <div className="flex flex-col gap-8">
      <PageHeader
        title={t("title")}
        description={t("description")}
      />

      {!loading && error && (
        <LoadError
          title={t("loadFailed")}
          hint={t("loadHint")}
          onRetry={refetch}
        />
      )}

      {loading && (
        // La forme de l'écran à venir : le tableau de couverture, puis les onglets et leurs sujets.
        <div aria-busy="true" className="flex flex-col gap-8">
          <div>
            <div className="border-b border-line pb-2"><Skeleton className="h-4 w-72 max-w-[70%]" /></div>
            {[0, 1, 2].map((i) => (
              <div key={i} className="flex items-center gap-3 border-b border-line px-2 py-2.5">
                <div className="flex-1 space-y-1.5">
                  <Skeleton className="h-4 w-1/3" />
                  <Skeleton className="h-3 w-24" />
                </div>
                <Skeleton className="h-1.5 w-28" />
              </div>
            ))}
          </div>
          <Skeleton className="h-[1.875rem] w-80 max-w-full rounded-sm" />
        </div>
      )}

      {/* La liste « à revoir » est indépendante de la banque de questions : visible même quand celle-ci est vide. */}
      {!loading && !error && d?.to_review && <ToReviewPanel toReview={d.to_review} language={language} />}

      {!loading && !error && totBank === 0 && (d?.plan.stats.qcm ?? 0) === 0 && (
        <EmptyState Icon={ListChecks} title={t("emptyTitle")} hint={t("emptyHint")} />
      )}

      {!loading && d && totBank > 0 && (
        <>
          {/* récap proportions par sujet (ordre du cours) */}
          <Coverage topics={d.bank.stats.byTopic} qcm={d.bank.stats.qcm} open={d.bank.stats.open} language={language} />

          <section>
            {/* onglets, puis la progression locale sur la même barre */}
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-line pb-2">
              <Segmented
                size="sm"
                className="mr-auto"
                label={t("displayed")}
                options={[
                  { value: "qcm", label: t("qcmBank"), count: d.bank.stats.qcm },
                  { value: "open", label: t("openBank"), count: d.bank.stats.open },
                  { value: "plan", label: t("generatedPlan"), count: d.plan.stats.qcm + d.plan.stats.open },
                ]}
                value={tab}
                onChange={setTab}
              />
              <Toggle checked={hideDone} onChange={toggleHide} label={t("hideDone")} labelVisible />
              <p className="text-[0.8125rem] text-ink-3">{t.rich("markedDone", { count: doneTotal, strong: (c) => <strong className="font-data font-medium tabular text-ink-1">{c}</strong> })}</p>
              {doneTotal > 0 && <Button variant="ghost" size="sm" onClick={resetDone}>{t("reset")}</Button>}
            </div>

            {tab !== "plan" && (() => {
              const groups = tab === "qcm" ? qcmGroups : openGroups;
              // Un cours à questions ouvertes n'a pas de QCM, et inversement : l'onglet dit où aller.
              if (!groups.length) return <EmptyTab tab={tab} onGo={() => setTab(tab === "qcm" ? "open" : "qcm")} />;
              const showRank = groups.some((g) => rankLabel(g.lectureRank));
              return (
                <ul>
                  {groups.map((g) => {
                    const key = `${tab}:${g.topic}`;
                    return (
                      <TopicGroup
                        key={key}
                        topic={g.topic}
                        rank={rankLabel(g.lectureRank)}
                        showRank={showRank}
                        summary={t("groupDone", { done: g.items.filter((x) => done[`${tab}-${x.id}`]).length, total: g.items.length })}
                        open={!!open[key]}
                        onToggle={() => toggleGroup(key)}
                        language={language}
                      >
                        {g.items.map((q) => {
                          const dk = `${tab}-${q.id}`;
                          if (hideDone && done[dk]) return null;
                          return <BankItem key={q.id} q={q} done={!!done[dk]} onToggleDone={() => toggleDone(dk)} revealed={!!reveal[q.id]} onReveal={() => revealAnswer(q.id)} language={language} />;
                        })}
                      </TopicGroup>
                    );
                  })}
                </ul>
              );
            })()}

            {tab === "plan" && (
              (d.plan.questions.length === 0)
                ? <EmptyState Icon={ListChecks} className="mt-4" title={t("planEmptyTitle")} hint={t("planEmptyHint")} />
                : (
                  <ul>
                    {planGroups.map((g) => {
                      const key = `plan:${g.topic}`;
                      return (
                        <TopicGroup
                          key={key}
                          topic={g.topic}
                          rank={rankLabel(g.lectureRank)}
                          showRank={planGroups.some((x) => rankLabel(x.lectureRank))}
                          summary={t("planGroup", { done: g.items.filter((x) => done[`plan-${x.id}`]).length, total: g.items.length, qcm: g.items.filter((x) => x.kind === "qcm").length })}
                          open={!!open[key]}
                          onToggle={() => toggleGroup(key)}
                          language={language}
                        >
                          {g.items.map((q) => {
                            const dk = `plan-${q.id}`;
                            if (hideDone && done[dk]) return null;
                            return <PlanItem key={q.id} q={q} done={!!done[dk]} onToggleDone={() => toggleDone(dk)} revealed={!!reveal[q.id]} onReveal={() => revealAnswer(q.id)} language={language} />;
                          })}
                        </TopicGroup>
                      );
                    })}
                  </ul>
                )
            )}
          </section>
        </>
      )}
    </div>
  );
}
