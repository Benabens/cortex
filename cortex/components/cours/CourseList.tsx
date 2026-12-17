"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Archive, Pencil, Trash2, X, Check, AlertTriangle, BookPlus } from "lucide-react";
import { Panel } from "@/components/ui/primitives";
import { Button } from "@/components/ui/Button";
import { useCourse, type CourseInfo } from "@/lib/ux/api";
import { ArchivedCourses } from "@/components/cours/ArchivedCourses";
import { ExamFormatFields, formatDraftOf, formatPayload, type ExamFormatDraft } from "@/components/cours/ExamFormatFields";
import { useTranslations } from "use-intl/react";
import { useFmt } from "@/lib/i18n/use-fmt";

const field =
  "w-full rounded-lg border border-line-strong bg-surface-2/40 px-3 py-2 text-[0.85rem] text-ink-1 " +
  "placeholder:text-ink-4 focus:border-[color-mix(in_oklch,var(--color-accent)_50%,transparent)] focus:outline-none";

/**
 * MES COURS — renommer, dater le final, archiver (16/12 : le cours quitte la liste où l'on choisit, voir
 * ArchivedCourses), retirer. Le retrait ne supprime QUE la fiche : le
 * corpus, les examens générés et les faiblesses restent dans le tenant et sur
 * le volume. On le dit explicitement plutôt que de laisser croire à un effacement.
 *
 * `?date=<id du cours>` (lien « ajoute la date » de l'Accueil) ouvre la fiche de ce cours sur le
 * champ de la date du final ; une fois enregistrée, on revient à l'Accueil.
 */
export function CourseList() {
  const t = useTranslations("courses");
  const f = useFmt();
  const { courses, courseId, refresh } = useCourse();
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

  // Archiver (16/12) : le cours quitte la liste où l'on choisit un cours ; s'il était le cours courant, un autre est repris.
  const archive = async (id: string) => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/courses/${encodeURIComponent(id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ archived: true }),
      });
      const d = await res.json().catch(() => null);
      if (!res.ok) throw new Error(d?.error ?? t("errorStatus", { status: res.status }));
      setConfirming(null);
      setEditing(null);
      await refresh(courseId === id ? undefined : courseId);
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

  if (!courses.length) {
    return (
      <div className="flex flex-col gap-3">
        <Panel className="flex flex-col items-center gap-3 rounded-xl px-6 py-12 text-center">
          <BookPlus className="size-6 text-accent-hi" strokeWidth={2} aria-hidden="true" />
          <p className="text-[0.95rem] font-medium text-ink-1">{t("empty")}</p>
          <Button variant="primary" size="sm" href="/cours/nouveau">
            {t("createFirst")}
          </Button>
        </Panel>
        <ArchivedCourses />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      {error && (
        <p role="alert" className="inline-flex items-start gap-1.5 text-[0.8rem] text-danger-hi">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" strokeWidth={2.25} />
          {error}
        </p>
      )}

      {courses.map((c) => (
        <Panel key={c.id} className="p-4">
          {editing === c.id ? (
            <div className="flex flex-col gap-3">
              <input
                value={draft.name}
                onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))}
                aria-label={t("courseName")}
                className={field}
              />
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <input
                  value={draft.code}
                  onChange={(e) => setDraft((d) => ({ ...d, code: e.target.value }))}
                  placeholder={t("code")}
                  aria-label={t("courseCode")}
                  className={field}
                />
                <input
                  value={draft.university}
                  onChange={(e) => setDraft((d) => ({ ...d, university: e.target.value }))}
                  placeholder={t("institution")}
                  aria-label={t("institution")}
                  className={field}
                />
              </div>
              <label className="flex flex-col gap-1.5 sm:max-w-[calc(50%-0.375rem)]">
                <span className="text-[0.8rem] font-medium text-ink-2">{t("finalDate")}</span>
                <input
                  ref={dateField}
                  type="date"
                  value={draft.examDate}
                  onChange={(e) => setDraft((d) => ({ ...d, examDate: e.target.value }))}
                  className={field}
                />
                <span className="text-[0.76rem] leading-relaxed text-ink-3">
                  {t("finalDateHint")}
                </span>
              </label>
              <ExamFormatFields value={format} onChange={setFormat} fieldClass={field} />
              <div className="flex gap-2">
                <Button size="sm" variant="primary" loading={busy} onClick={() => save(c.id)}>
                  <Check className="size-4" strokeWidth={2.5} />
                  {t("save")}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setEditing(null)} disabled={busy}>
                  {t("cancel")}
                </Button>
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-3">
              <div className="min-w-0 flex-1 basis-full sm:basis-0">
                <p className="truncate text-[0.9rem] font-semibold text-ink-1">{c.name}</p>
                <p className="mt-0.5 truncate text-[0.78rem] text-ink-3">
                  {[c.code, c.university, c.examDate ? t("finalOn", { date: f.date(c.examDate) }) : null].filter(Boolean).join(" · ") ||
                    t("withoutDetails")}
                  <span className="text-ink-4"> · {c.id}</span>
                </p>
              </div>
              <div className="flex shrink-0 gap-2">
                <Button size="sm" variant="subtle" onClick={() => startEdit(c)} aria-label={t("editCourse", { name: c.name })}>
                  <Pencil className="size-3.5" strokeWidth={2.25} />
                  {t("edit")}
                </Button>
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => archive(c.id)} aria-label={t("archiveCourse", { name: c.name })}>
                  <Archive className="size-3.5" strokeWidth={2.25} />
                  {t("archive")}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => { setError(null); setEditing(null); setConfirming(confirming === c.id ? null : c.id); }}
                  aria-label={t("removeCourse", { name: c.name })}
                >
                  {confirming === c.id ? <X className="size-3.5" strokeWidth={2.25} /> : <Trash2 className="size-3.5" strokeWidth={2.25} />}
                  {confirming === c.id ? t("cancel") : t("remove")}
                </Button>
              </div>
            </div>
          )}

          {confirming === c.id && (
            <div className="mt-3 rounded-lg border border-line bg-surface-2/40 p-3">
              <p className="text-[0.82rem] leading-relaxed text-ink-2">
                {t.rich("deleteConfirm", { name: c.name, strong: (chunks) => <strong className="text-ink-1">{chunks}</strong> })}
              </p>
              <Button size="sm" variant="secondary" className="mt-3" loading={busy} onClick={() => remove(c.id)}>
                <Trash2 className="size-3.5" strokeWidth={2.25} />
                {t("deleteAll")}
              </Button>
            </div>
          )}
        </Panel>
      ))}

      <ArchivedCourses />
    </div>
  );
}
