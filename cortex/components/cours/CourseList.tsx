"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Archive, Pencil, Plus, Trash2, Check, BookPlus } from "lucide-react";
import { EmptyState, Field, Input, Skeleton } from "@/components/ui/primitives";
import { Button } from "@/components/ui/Button";
import { ActionMenu } from "@/components/ui/ActionMenu";
import { Badge } from "@/components/ui/Badge";
import { StatusLine } from "@/components/ui/Notice";
import { ArchivedCourses } from "@/components/cours/ArchivedCourses";
import { sortCourses } from "@/lib/ux/course-list";
import { useCourse, type CourseInfo } from "@/lib/ux/api";
import {
  ExamFormatFields,
  FORMAT_KINDS,
  formatDraftOf,
  formatPayload,
  hasChoices,
  type DeclaredFormatDto,
  type ExamFormatDraft,
} from "@/components/cours/ExamFormatFields";
import { FormSection } from "@/components/cours/FormSection";
import { useTranslations } from "use-intl/react";
import { useFmt } from "@/lib/i18n/use-fmt";

/** Colonnes du tableau dès 768 px : le cours, son format déclaré, la date du final, le menu « … ». */
// Largeur fixe pour le menu : en-tête et lignes sont deux grilles, une colonne `auto` les décalerait.
const COURSE_COLUMNS = "md:grid md:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)_9.5rem_2.75rem] md:gap-x-6";

/**
 * MES COURS : un tableau à filets fins (dialecte M2), une ligne par cours, dans l'ordre de la barre
 * latérale (prochain final d'abord), avec le format d'examen déclaré. La ligne ouvre le cours (celui
 * déjà ouvert est marqué « En cours ») ; modifier, archiver (le cours quitte la liste où l'on choisit,
 * voir ArchivedCourses) et retirer sont dans son menu « … ». Modifier ouvre la fiche sous la ligne ;
 * retirer demande une confirmation qui dit ce qui est effacé (la fiche seule : corpus, examens et
 * faiblesses restent dans le compte).
 *
 * `?date=<id du cours>` (lien « ajoute la date » de l'Accueil) ouvre la fiche de ce cours sur le
 * champ de la date du final ; une fois enregistrée, on revient à l'Accueil.
 */
export function CourseList() {
  const t = useTranslations("courses");
  const formT = useTranslations("courseForm");
  const formatT = useTranslations("examFormat");
  const { courses, courseId, ready, refresh, setArchived } = useCourse();
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState({ name: "", code: "", university: "", examDate: "" });
  const [format, setFormat] = useState<ExamFormatDraft>(formatDraftOf(null));
  const router = useRouter();
  // Cours dont on vient dater le final depuis l'Accueil (lu une fois, quand la liste est là).
  const datingFromHome = useRef<string | null>(null);
  const dateField = useRef<HTMLInputElement>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const startEdit = (c: CourseInfo) => {
    setError(null);
    setConfirming(null);
    setEditing(c.id);
    setDraft({ name: c.name, code: c.code, university: c.university, examDate: c.examDate ?? "" });
    setFormat(formatDraftOf(c.examFormat));
  };

  useEffect(() => {
    if (datingFromHome.current || !courses.length) return;
    const wanted = new URLSearchParams(window.location.search).get("date");
    const target = wanted ? courses.find((c) => c.id === wanted) : undefined;
    if (!target) return;
    datingFromHome.current = target.id;
    // Ouverture demandée par l'URL, lue après le montage : la lire pendant le rendu ferait
    // diverger le HTML du serveur et celui du navigateur.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setEditing(target.id);
    setDraft({ name: target.name, code: target.code, university: target.university, examDate: target.examDate ?? "" });
    setFormat(formatDraftOf(target.examFormat));
    requestAnimationFrame(() => dateField.current?.focus());
  }, [courses]);

  const save = async (id: string) => {
    setBusy(true);
    setError(null);
    try {
      // On n'envoie que ce qui a changé : toucher au code réécrit aussi le nom court du cours
      // côté back, ce qu'on ne veut pas provoquer en ajoutant seulement une date.
      const before = courses.find((c) => c.id === id);
      const changes: Partial<typeof draft> & { examFormat?: ReturnType<typeof formatPayload> } = {};
      if (draft.name !== before?.name) changes.name = draft.name;
      if (draft.code !== before?.code) changes.code = draft.code;
      if (draft.university !== before?.university) changes.university = draft.university;
      if (draft.examDate !== (before?.examDate ?? "")) changes.examDate = draft.examDate;
      const nextFormat = formatPayload(format);
      if (JSON.stringify(nextFormat) !== JSON.stringify(formatPayload(formatDraftOf(before?.examFormat)))) changes.examFormat = nextFormat;
      if (Object.keys(changes).length) {
        const res = await fetch(`/api/courses/${encodeURIComponent(id)}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(changes),
        });
        const d = await res.json().catch(() => null);
        if (!res.ok) throw new Error(d?.error ?? t("errorStatus", { status: res.status }));
        await refresh(courseId);
      }
      setEditing(null);
      if (datingFromHome.current === id) router.push("/tableau-de-bord");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const remove = async (id: string) => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/courses/${encodeURIComponent(id)}`, { method: "DELETE" });
      const d = await res.json().catch(() => null);
      if (!res.ok) throw new Error(d?.error ?? t("errorStatus", { status: res.status }));
      setConfirming(null);
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  // La liste n'est pas encore revenue : la forme du tableau, pas un « aucun cours » qui se dédirait.
  if (!ready) return <CourseListSkeleton label={t("loading")} />;
  if (!courses.length) {
    return (
      <div className="grid gap-6">
        <NoCourse />
        <ArchivedCourses />
      </div>
    );
  }

  return (
    <div className="grid gap-6">
      {error && <StatusLine tone="error">{error}</StatusLine>}

      <div>
        {/* En-tête de colonnes : un repère visuel ; chaque cellule porte son libellé pour le téléphone et les lecteurs d'écran. */}
        <div aria-hidden="true" className={`hidden border-b border-line px-2 pb-2 text-[0.75rem] text-ink-3 ${COURSE_COLUMNS}`}>
          <span>{t("colCourse")}</span>
          <span>{formatT("legend")}</span>
          <span>{t("finalDate")}</span>
          <span />
        </div>
        <ul>
          {sortCourses(courses).map((c) => (
            <li key={c.id} className="border-b border-line">
              {editing === c.id ? (
                <form
                  className="px-2 py-5"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void save(c.id);
                  }}
                >
                  <FormSection title={formT("section")}>
                    <Field label={t("courseName")} className="sm:col-span-2">
                      {(control) => (
                        <Input {...control} value={draft.name} onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))} />
                      )}
                    </Field>
                    <Field label={t("courseCode")}>
                      {(control) => (
                        <Input {...control} value={draft.code} onChange={(e) => setDraft((d) => ({ ...d, code: e.target.value }))} />
                      )}
                    </Field>
                    <Field label={t("institution")}>
                      {(control) => (
                        <Input {...control} value={draft.university} onChange={(e) => setDraft((d) => ({ ...d, university: e.target.value }))} />
                      )}
                    </Field>
                    <Field label={t("finalDate")} hint={t("finalDateHint")} className="sm:col-span-2">
                      {(control) => (
                        <Input
                          {...control}
                          ref={dateField}
                          type="date"
                          value={draft.examDate}
                          onChange={(e) => setDraft((d) => ({ ...d, examDate: e.target.value }))}
                          className="sm:max-w-[calc(50%-0.5rem)]"
                        />
                      )}
                    </Field>
                  </FormSection>
                  <ExamFormatFields value={format} onChange={setFormat} />
                  <div className="flex flex-wrap gap-2 border-t border-line pt-4">
                    <Button type="submit" size="sm" variant="primary" loading={busy}>
                      <Check className="size-4" strokeWidth={2} aria-hidden="true" />
                      {t("save")}
                    </Button>
                    <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(null)} disabled={busy}>
                      {t("cancel")}
                    </Button>
                  </div>
                </form>
              ) : (
                <CourseLine
                  course={c}
                  current={c.id === courseId}
                  onEdit={() => startEdit(c)}
                  onArchive={() => void setArchived(c.id, true)}
                  onRemove={() => {
                    setError(null);
                    setEditing(null);
                    setConfirming(c.id);
                  }}
                />
              )}

              {confirming === c.id && (
                <div className="grid justify-items-start gap-3 px-2 pb-4">
                  <p className="max-w-[46rem] text-[0.875rem] leading-normal text-ink-2">
                    {t.rich("deleteConfirm", { name: c.name, strong: (chunks) => <strong className="font-semibold text-ink-1">{chunks}</strong> })}
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <Button size="sm" variant="danger" loading={busy} onClick={() => remove(c.id)}>
                      <Trash2 className="size-3.5" strokeWidth={2} aria-hidden="true" />
                      {t("deleteAll")}
                    </Button>
                    <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirming(null)}>
                      {t("cancel")}
                    </Button>
                  </div>
                </div>
              )}
            </li>
          ))}
        </ul>
      </div>

      <ArchivedCourses />
    </div>
  );
}

/**
 * Le format d'examen déclaré, en une ligne : « QCM · 20 questions · 45 min ». Rien de déclaré :
 * `null` (la ligne dit « Non déclaré »). On compte des questions quand l'épreuve en a, des
 * exercices ou sujets sinon, comme le formulaire.
 */
function useFormatSummary(): (format: DeclaredFormatDto | null) => string | null {
  const t = useTranslations("courses");
  const formatT = useTranslations("examFormat");
  return (format) => {
    const kind = format && FORMAT_KINDS.find((k) => k.value && k.value === format.kind);
    if (!format || !kind) return null;
    return [
      formatT(kind.key),
      format.kind === "mixed" && format.questionCount
        ? (format.openCount ? t("formatMixed", { qcm: format.questionCount, open: format.openCount }) : t("formatMixedQcmOnly", { count: format.questionCount }))
        : format.kind === "mixed" && format.openCount ? t("formatOpenOnly", { count: format.openCount })
        : format.questionCount ? t(hasChoices(format.kind) ? "formatQuestions" : "formatSubjects", { count: format.questionCount }) : null,
      format.durationMin ? t("formatMinutes", { minutes: format.durationMin }) : null,
    ].filter(Boolean).join(" · ");
  };
}

/**
 * La ligne d'un cours : nom (lien qui ouvre le cours, sur toute la ligne), code et établissement,
 * format déclaré, date du final, et le menu « … » (modifier, archiver, retirer), posé au-dessus du lien.
 */
export function CourseLine({
  course: c,
  current,
  onEdit,
  onArchive,
  onRemove,
}: {
  course: CourseInfo;
  /** Le cours ouvert dans l'app : marqué « En cours ». */
  current: boolean;
  onEdit: () => void;
  onArchive: () => void;
  onRemove: () => void;
}) {
  const t = useTranslations("courses");
  const formatT = useTranslations("examFormat");
  const f = useFmt();
  const summary = useFormatSummary()(c.examFormat);
  const details = [c.code, c.university].filter(Boolean).join(" · ");
  /** Libellé de la cellule : visible au téléphone (pas d'en-tête de colonnes), lu seulement dès 768 px. */
  const cellLabel = (label: string) => <span className="text-ink-3 md:sr-only">{t("labelled", { label })}</span>;

  return (
    <div className={`relative grid gap-y-1.5 px-2 py-3.5 text-[0.875rem] transition-colors duration-quick has-[a:hover]:bg-card max-md:pr-12 md:items-center ${COURSE_COLUMNS}`}>
      <div className="grid min-w-0 gap-y-0.5">
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
          {/* Le lien couvre toute la ligne (::after) ; le menu passe au-dessus. */}
          <Link
            href={`/tableau-de-bord?course=${encodeURIComponent(c.id)}`}
            aria-current={current ? "true" : undefined}
            lang={c.language || undefined}
            className="font-medium leading-[1.35] text-ink-1 [overflow-wrap:anywhere] after:absolute after:inset-0 after:content-['']"
          >
            {c.name}
          </Link>
          {current && <Badge tone="accent" size="xs">{t("current")}</Badge>}
        </p>
        <p className="text-[0.8125rem] leading-[1.4] text-ink-3 [overflow-wrap:anywhere]">{details || t("withoutDetails")}</p>
      </div>
      <p className="min-w-0 leading-[1.4] [overflow-wrap:anywhere]">
        {cellLabel(formatT("legend"))}
        <span className={summary ? "text-ink-2" : "text-ink-3"}>{summary ?? t("formatUndeclared")}</span>
      </p>
      {/* Sans date, la cellule reste vide : rien à dire, rien d'inventé. */}
      <p className="min-w-0 leading-[1.4] text-ink-2 max-md:empty:hidden">
        {c.examDate && (
          <>
            {cellLabel(t("finalDate"))}
            <time dateTime={c.examDate}>{f.date(c.examDate)}</time>
          </>
        )}
      </p>
      <ActionMenu
        label={t("actions", { name: c.name })}
        className="z-[1] justify-self-end max-md:absolute max-md:right-1 max-md:top-2.5 has-aria-expanded:z-10"
        actions={[
          { label: t("edit"), Icon: Pencil, onSelect: onEdit },
          { label: t("archive"), Icon: Archive, onSelect: onArchive },
          { label: t("remove"), Icon: Trash2, danger: true, onSelect: onRemove },
        ]}
      />
    </div>
  );
}

/**
 * « Ajouter un cours », dans l'en-tête de la page. Compte sans cours : l'état vide porte déjà
 * l'action (« Créer ma première matière »), on n'en montre pas deux pour la même intention.
 */
export function AddCourseLink() {
  const t = useTranslations("courses");
  const { courses, ready } = useCourse();
  if (ready && !courses.length) return null;
  return (
    <Button variant="primary" href="/cours/nouveau">
      <Plus className="size-4" strokeWidth={1.75} aria-hidden="true" />
      {t("add")}
    </Button>
  );
}

/** Compte sans cours : ce qui manque et l'unique action pour commencer. */
export function NoCourse() {
  const t = useTranslations("courses");
  return (
    <EmptyState Icon={BookPlus} title={t("empty")}>
      <Button variant="primary" href="/cours/nouveau">
        {t("createFirst")}
      </Button>
    </EmptyState>
  );
}

function CourseListSkeleton({ label }: { label: string }) {
  return (
    <div aria-busy="true" aria-label={label} className="grid">
      {[0, 1, 2].map((i) => (
        <div key={i} className="grid gap-2 border-b border-line px-2 py-4">
          <Skeleton className="h-4 w-48 max-w-full" />
          <Skeleton className="h-3 w-72 max-w-full" />
        </div>
      ))}
    </div>
  );
}
