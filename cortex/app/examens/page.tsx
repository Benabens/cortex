"use client";

import styles from "@/components/examens/examens.module.css";
import { ClipboardList, ExternalLink, FileText, Trash2 } from "lucide-react";
import { PageHeader } from "@/components/ui/PageHeader";
import { EmptyState, Skeleton } from "@/components/ui/primitives";
import { LoadError } from "@/components/ui/LoadError";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Alert } from "@/components/ui/Notice";
import { ExamComposer } from "@/components/examens/ExamComposer";
import { useApi, useCourse, asText } from "@/lib/ux/api";
import type { ComposeResp, ExamsResp } from "@/lib/ux/exams";
import { useId, useState } from "react";
import { apiDelete } from "@/lib/ux/write";
import { cn } from "@/lib/ux/cn";
import { useTranslations } from "use-intl/react";
import { useFmt } from "@/lib/i18n/use-fmt";
import { DOC_LINK, DOC_LINK_LEAD, DOC_LINK_PLAIN } from "@/components/exam/doc-link";

export default function ExamensPage() {
  const t = useTranslations("examsPage");
  const to = useTranslations("examOutput");
  const f = useFmt();
  const compose = useApi<ComposeResp>("/api/compose");
  const exams = useApi<ExamsResp>("/api/exams");
  const { courseId, course } = useCourse();
  const readyId = useId();
  const [deleting, setDeleting] = useState<number | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [recompiling, setRecompiling] = useState<number | null>(null);
  // Vrai tant que le suivi remplace « Générer l'examen » dans le compositeur.
  const [generating, setGenerating] = useState(false);
  const lang = course?.language || undefined;

  // PDF manquant (examen QCM) : recompilé depuis la base, sans le modèle, gratuitement.
  const recompile = async (id: number) => {
    if (recompiling) return;
    setRecompiling(id);
    setDeleteError(null);
    try {
      const res = await fetch(`/api/exams/${id}/pdf?course=${encodeURIComponent(courseId)}`, { method: "POST" });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) setDeleteError(d.error ?? t("pdfFailed"));
      exams.refetch();
    } finally {
      setRecompiling(null);
    }
  };

  const removeExam = async (id: number) => {
    if (deleting) return;
    if (!window.confirm(t("deleteConfirm", { id }))) return;
    setDeleting(id);
    setDeleteError(null);
    try {
      await apiDelete(`/api/exams?id=${id}&course=${encodeURIComponent(courseId)}`);
      exams.refetch();
    } catch (e) {
      setDeleteError((e as Error).message);
    } finally {
      setDeleting(null);
    }
  };

  const plan = compose.data?.plan ?? null;
  const composable = !compose.loading && !compose.error && plan != null && plan.kind !== "unknown";
  // Un seul bouton plein par écran : « Générer l'examen » (ou « Préparer le cours », « Déclarer
  // le format »). Pendant une génération il laisse la place au suivi : le premier examen prêt
  // prend alors le bouton plein, comme sur la maquette. Si le format n'a pas pu être lu, aussi.
  const leadRow = compose.error ? true : composable && generating;

  return (
    <div>
      <PageHeader variant="display" title={t("title")} description={t("description")} />

      <div className={styles.body}>
        {/* Compositeur ← GET /api/compose (plan réel, forme variable selon le cours) */}
        {compose.loading ? (
          <div className={styles.grid} aria-busy="true" aria-label={t("loadingCompose")}>
            <Skeleton className={styles.skeletonMain} />
            <Skeleton className={styles.skeletonSide} />
          </div>
        ) : compose.error ? (
          <LoadError title={t("formatUnavailable")} hint={t("formatUnavailableHint")} onRetry={compose.refetch} />
        ) : !plan ? (
          <EmptyState title={t("formatMissing")} hint={t("formatMissingHint")} Icon={FileText}>
            <Button variant="primary" href="/sources">
              {t("prepare")}
            </Button>
          </EmptyState>
        ) : plan.kind === "unknown" ? (
          <EmptyState title={t("formatUnknown")} Icon={FileText}>
            {/* Le résumé vient du cours, dans sa langue : il prend la place de l'aide de l'état vide. */}
            <div className="-mt-3 basis-full">
              <p className="mx-auto max-w-[30rem] text-[0.875rem] leading-normal text-ink-3" lang={lang}>{plan.summary}</p>
            </div>
            <Button variant="primary" href="/cours" className="mt-2.5">
              {t("declareFormat")}
            </Button>
          </EmptyState>
        ) : (
          <ExamComposer plan={plan} onGenerated={exams.refetch} onRunningChange={setGenerating} />
        )}

        {/* Examens prêts ← GET /api/exams (réel ; 500 possible sur cs-202) */}
        <section className={styles.ready} aria-labelledby={readyId}>
          <header className={styles.readyHead}>
            <h2 id={readyId} className={cn(styles.cardTitle, "font-display font-medium leading-[1.15] tracking-[-0.015em] text-ink-1")}>{t("readyTitle")}</h2>
            <p className="text-[0.8125rem] leading-[1.45] text-ink-3">{t("readyHint")}</p>
          </header>

          {deleteError && <Alert className="mb-3">{t("deleteFailed", { error: deleteError })}</Alert>}

          {exams.loading ? (
            <div className={styles.readyList} aria-busy="true" aria-label={t("loadingReady")}>
              {[0, 1].map((i) => (
                <Skeleton key={i} className={styles.skeletonRow} />
              ))}
            </div>
          ) : exams.error ? (
            <LoadError title={t("listFailed")} hint={t("listFailedHint")} onRetry={exams.refetch} />
          ) : !exams.data || exams.data.exams.length === 0 ? (
            <EmptyState title={t("emptyTitle")} hint={t("emptyHint")} Icon={ClipboardList} />
          ) : (
            <ul className={styles.readyList}>
              {exams.data.exams.map((e, i) => {
                const ready = e.status === "ready";
                const summary = asText(e.verifySummary);
                const day = f.date(e.createdAt, "short");
                // Page en ligne (/mock/N) quand elle existe ; un examen écrit n'a que ses PDF.
                const online = e.onlineUrl && e.onlineUrl !== e.url ? e.onlineUrl : null;
                const lead = leadRow && i === 0;
                return (
                  <li key={e.id} className={styles.readyItem}>
                    <span className={cn(styles.sheet, styles.readySheet)} aria-hidden="true"><i /><i /><i /><i /><i /></span>
                    <div className={styles.readyId}>
                      <h3 className="font-display text-[1.25rem] font-medium leading-[1.1] text-ink-1">
                        {/* Toujours ouvrable en ligne, PDF ou pas (examen 4 de CS-290). */}
                        {e.onlineUrl ? (
                          <a href={e.onlineUrl} className="rounded-xs underline-offset-[0.2em] hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-hi pointer-coarse:-my-2 pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:items-center">{t("exam", { id: e.id })}</a>
                        ) : (
                          <>{t("exam", { id: e.id })}</>
                        )}
                      </h3>
                      {/* L'état n'est dit que lorsqu'il informe : la section ne liste sinon que des examens prêts. */}
                      {ready ? (
                        <span className="sr-only">{t("ready")}</span>
                      ) : (
                        <Badge tone={e.status === "generating" ? "accent" : "warning"} size="xs">
                          {e.status === "generating" ? (e.kind === "blocks" ? t("pdfRunning") : t("openRunning")) : t("incomplete")}
                        </Badge>
                      )}
                    </div>
                    <p className={cn(styles.readyMeta, "line-clamp-2 text-[0.8125rem] leading-[1.4] text-ink-3")} lang={summary ? lang : undefined}>
                      {summary ?? t("questions", { count: e.questionCount })}
                    </p>
                    {day && <span className={cn(styles.readyDate, "whitespace-nowrap font-data text-[0.8rem] tabular-nums text-ink-3")}>{day}</span>}
                    {/* Au téléphone, les actions passent sous le titre (sinon elles le recouvrent). */}
                    <div className={styles.readyAct}>
                      {online && (
                        <a href={online} className={cn(DOC_LINK, lead ? DOC_LINK_LEAD : DOC_LINK_PLAIN)}>
                          {to("openExam")}
                        </a>
                      )}
                      {e.url && (
                        <a href={e.url} target="_blank" rel="noopener noreferrer" className={cn(DOC_LINK, lead && !online ? DOC_LINK_LEAD : DOC_LINK_PLAIN)}>
                          {t("statement")}
                          <ExternalLink className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                        </a>
                      )}
                      {e.solutionsUrl && (
                        <a href={e.solutionsUrl} target="_blank" rel="noopener noreferrer" className={cn(DOC_LINK, DOC_LINK_PLAIN)}>
                          {t("solution")}
                          <ExternalLink className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                        </a>
                      )}
                      {e.pdfMissing && (
                        <Button variant="ghost" size="sm" onClick={() => recompile(e.id)} disabled={recompiling === e.id}>
                          {recompiling === e.id ? t("recompiling") : t("recompile")}
                        </Button>
                      )}
                    </div>
                    {/* Hors de la rangée d'actions : au téléphone il reste en haut à droite au lieu de tomber seul sur une ligne. */}
                    <button
                      type="button"
                      onClick={() => removeExam(e.id)}
                      disabled={deleting === e.id}
                      aria-label={t("delete", { id: e.id })}
                      className={cn(styles.iconButton, styles.readyDel)}
                    >
                      <Trash2 className="size-4" strokeWidth={1.75} aria-hidden="true" />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
