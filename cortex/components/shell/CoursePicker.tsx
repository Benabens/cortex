"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { Archive, Check, ChevronDown, Plus, Search } from "lucide-react";
import { useTranslations } from "use-intl/react";
import { useCourse, type CourseInfo } from "@/lib/ux/api";
import { cn } from "@/lib/ux/cn";
import { FILTER_FROM, daysToFinal, filterCourses, sortCourses } from "@/lib/ux/course-list";

/** « CS-202 · final dans 29 j » : le code, puis l'échéance si elle est connue. */
export function useCourseMeta(): (course: CourseInfo) => string {
  const t = useTranslations("coursePicker");
  return (course) => {
    const days = daysToFinal(course.examDate);
    const final = days === null ? null : days < 0 ? t("finalPast") : t("finalIn", { count: days });
    const label = course.code || (course.short !== course.name ? course.short : "");
    return [label, final].filter(Boolean).join(" · ");
  };
}

/**
 * LA LISTE DES COURS (choix de Ben, 21/12/2026) — permanente en haut de la barre latérale, la même dans la feuille
 * iPhone. Seule la zone des cours défile. Un clic ouvre le cours ; l'archivage est une action de la ligne, sans
 * confirmation parce qu'il s'annule (CourseNotice) ; les archivés se déplient au bas de la même zone.
 *
 * Accessibilité : vraie listbox à un seul arrêt de tabulation. Une option ne peut pas contenir de bouton : ceux
 * d'archivage vivent dans un groupe à part, posé sur les mêmes lignes de grille (subgrid), et Tab mène de la ligne
 * active à son bouton.
 */
export function CoursePicker({ open = true, onDone }: {
  /** Feuille : la liste reste montée fermée ; à l'ouverture, le cours ouvert est ramené à l'écran. */
  open?: boolean;
  /** Un cours a été choisi, ou l'étudiant quitte la page : la feuille se ferme. */
  onDone?: () => void;
}) {
  const t = useTranslations("coursePicker");
  const { courses, archived, courseId, ready, error, setCourseId, setArchived, refresh } = useCourse();
  const meta = useCourseMeta();
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState<string | null>(null); // ligne atteinte aux flèches, sans changer de cours
  const [hot, setHot] = useState<string | null>(null); // ligne survolée ou focalisée au clavier : son action se montre
  const [showArchived, setShowArchived] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  const sorted = useMemo(() => sortCourses(courses), [courses]);
  const filterable = courses.length >= FILTER_FROM;
  const shown = useMemo(() => (filterable ? filterCourses(sorted, query) : sorted), [filterable, sorted, query]);
  const has = (wanted: string | null) => shown.some((c) => c.id === wanted);
  const active = has(cursor) ? cursor : has(courseId) ? courseId : shown[0]?.id ?? null;

  const optionOf = (course: string | null) => (course ? document.getElementById(`${id}-${course}`) : null);
  const focusActive = () => root.current?.querySelector<HTMLElement>('[role="option"][tabindex="0"]')?.focus();

  // Le cours ouvert reste visible : à l'affichage, à l'ouverture de la feuille, et quand on change de cours.
  useEffect(() => {
    if (open && ready) document.getElementById(`${id}-${courseId}`)?.scrollIntoView({ block: "nearest" });
  }, [open, ready, courseId, id, sorted]);

  // Fenêtre rétrécie : la zone aussi, et le cours ouvert pouvait sortir du cadre.
  useEffect(() => {
    const keep = () => document.getElementById(`${id}-${courseId}`)?.scrollIntoView({ block: "nearest" });
    window.addEventListener("resize", keep);
    return () => window.removeEventListener("resize", keep);
  }, [id, courseId]);

  const choose = (course: string) => {
    setCourseId(course);
    setCursor(null);
    setQuery("");
    onDone?.();
  };

  const move = (course: string | undefined) => {
    if (!course) return;
    setCursor(course);
    optionOf(course)?.focus();
  };

  const onListKey = (e: React.KeyboardEvent) => {
    const at = shown.findIndex((c) => c.id === active);
    const step: Record<string, number> = { ArrowDown: Math.min(at + 1, shown.length - 1), ArrowUp: Math.max(at - 1, 0), Home: 0, End: shown.length - 1 };
    if (e.key in step) {
      e.preventDefault();
      move(shown[step[e.key]]?.id);
    } else if ((e.key === "Enter" || e.key === " ") && active) {
      e.preventDefault();
      choose(active);
    } else if (e.key === "Escape" && active !== courseId && has(courseId)) {
      // Parcours abandonné : retour au cours ouvert. Dans la feuille, un second Échap la ferme.
      e.preventDefault();
      e.stopPropagation();
      move(courseId);
    }
  };

  const onFilterKey = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      move(shown[0]?.id);
    } else if (e.key === "Enter" && query.trim() && shown[0]) {
      e.preventDefault();
      choose(shown[0].id);
    } else if (e.key === "Escape" && query) {
      e.preventDefault();
      e.stopPropagation();
      setQuery("");
    }
  };

  /** Le bouton cliqué disparaît avec sa ligne : le focus passe à la liste au lieu de se perdre. */
  const archive = async (course: string, value: boolean) => {
    setBusy(course);
    await setArchived(course, value);
    setBusy(null);
    setHot(null);
    requestAnimationFrame(() => { if (!document.activeElement || document.activeElement === document.body) focusActive(); });
  };

  const toggleArchived = () => {
    setShowArchived((v) => !v);
    if (!showArchived) requestAnimationFrame(() => scroller.current?.scrollTo({ top: grid.current?.offsetHeight ?? 0, behavior: "smooth" }));
  };

  if (!ready) {
    return (
      <div className="flex flex-col gap-1.5" aria-busy="true" aria-label={t("loading")}>
        {[0, 1, 2].map((i) => <div key={i} className="skeleton h-12 rounded-sm" />)}
      </div>
    );
  }

  const row = "min-h-12 pointer-coarse:min-h-14";
  return (
    <div ref={root} className="flex min-h-0 flex-col gap-1.5">
      {error && !courses.length && (
        <div role="alert" className="px-2.5 py-2 text-[0.8125rem] leading-[1.45] text-ink-2">
          {error}
          <button type="button" onClick={() => void refresh()} className="mt-1 flex min-h-9 items-center font-medium text-accent-hi pointer-coarse:min-h-11">{t("retry")}</button>
        </div>
      )}

      {filterable && (
        <div className="flex h-9 shrink-0 items-center gap-2.5 rounded-shell bg-wash px-2.5 transition-colors duration-quick hover:bg-wash-hi focus-within:outline-2 focus-within:outline-offset-1 focus-within:outline-accent-hi pointer-coarse:h-11">
          <Search className="size-[1.0625rem] shrink-0 text-ink-3" strokeWidth={1.75} aria-hidden="true" />
          <input
            type="search"
            data-focus-parent
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onFilterKey}
            aria-label={t("filterLabel")}
            aria-controls={`${id}-list`}
            placeholder={t("filter")}
            autoComplete="off"
            className="min-w-0 flex-1 bg-transparent text-[0.875rem] text-ink-1 placeholder:text-ink-3 [&::-webkit-search-cancel-button]:appearance-none"
          />
        </div>
      )}

      <div ref={scroller} className="relative -mx-1 min-h-0 max-h-(--picker-max) overflow-y-auto overscroll-contain px-1">
        {courses.length === 1 ? (
          // Un seul cours : son nom, sans liste ni choix promis.
          <div ref={grid} className={cn("flex flex-col justify-center rounded-sm px-2.5 py-1.5", row)}>
            <span lang={courses[0].language || undefined} className="text-[0.875rem] font-medium leading-[1.35] text-ink-1">{courses[0].name}</span>
            <span className="mt-0.5 font-data text-[0.75rem] text-ink-3">{meta(courses[0])}</span>
          </div>
        ) : shown.length > 0 ? (
          <div ref={grid} className="grid" style={{ gridTemplateRows: `repeat(${shown.length}, auto)` }} onPointerLeave={() => setHot(null)}>
            <div
              id={`${id}-list`}
              role="listbox"
              aria-label={t("list")}
              onKeyDown={onListKey}
              className="col-start-1 row-start-1 grid grid-rows-subgrid"
              style={{ gridRowEnd: `span ${shown.length}` }}
            >
              {shown.map((c) => {
                const selected = c.id === courseId;
                return (
                  <div
                    key={c.id}
                    id={`${id}-${c.id}`}
                    role="option"
                    aria-selected={selected}
                    tabIndex={c.id === active ? 0 : -1}
                    onClick={() => choose(c.id)}
                    onPointerEnter={(e) => { if (e.pointerType === "mouse") setHot(c.id); }}
                    onFocus={(e) => { if (e.currentTarget.matches(":focus-visible")) setHot(c.id); }}
                    className={cn(
                      "flex cursor-pointer scroll-my-10 items-center gap-2 rounded-sm px-2.5 py-1.5 transition-colors duration-quick pointer-coarse:pr-13",
                      "focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent-hi",
                      row,
                      selected ? "bg-(--nav-active-bg)" : hot === c.id ? "bg-card" : "active:bg-card",
                    )}
                  >
                    <span className="min-w-0 flex-1">
                      <span lang={c.language || undefined} className={cn("line-clamp-2 text-[0.875rem] leading-[1.35]", selected ? "font-medium text-ink-1" : "text-ink-2")}>{c.name}</span>
                      {/* Au survol, l'action se pose au bout de cette ligne : elle raccourcit, le nom ne bouge pas. */}
                      <span className={cn("mt-0.5 block truncate font-data text-[0.75rem] text-ink-3", hot === c.id && (selected ? "pointer-fine:pr-3" : "pointer-fine:pr-8"))}>{meta(c)}</span>
                    </span>
                    {selected && <Check className={cn("size-4 shrink-0 text-accent-hi", hot === c.id && "pointer-fine:invisible")} strokeWidth={2} aria-hidden="true" />}
                  </div>
                );
              })}
            </div>
            <div
              role="group"
              aria-label={t("archiveGroup")}
              className="pointer-events-none col-start-1 row-start-1 grid grid-rows-subgrid justify-items-end"
              style={{ gridRowEnd: `span ${shown.length}` }}
            >
              {shown.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  tabIndex={c.id === active ? 0 : -1}
                  disabled={busy !== null}
                  title={t("archive")}
                  aria-label={t("archiveCourse", { name: c.name })}
                  onClick={() => void archive(c.id, true)}
                  onPointerEnter={(e) => { if (e.pointerType === "mouse") setHot(c.id); }}
                  className={cn(
                    "pointer-events-auto mr-1 mb-1 grid size-7 place-items-center self-end rounded-xs text-ink-3 transition-colors duration-quick hover:bg-card-active hover:text-ink-1 focus-visible:opacity-100",
                    "pointer-coarse:mr-0.5 pointer-coarse:mb-0 pointer-coarse:size-11 pointer-coarse:self-center pointer-coarse:opacity-100",
                    hot === c.id ? "opacity-100" : "pointer-fine:pointer-events-none opacity-0",
                  )}
                >
                  <Archive className="size-4" strokeWidth={1.75} aria-hidden="true" />
                </button>
              ))}
            </div>
          </div>
        ) : (
          courses.length > 0 && <p role="status" className="px-2.5 py-3 text-[0.8125rem] text-ink-3">{t("noMatch", { query: query.trim() })}</p>
        )}

        {archived.length > 0 && !query.trim() && (
          <>
            {/* Collé au bas de la zone tant que la liste le dépasse : toujours à portée, sans second défilement. */}
            <button
              type="button"
              aria-expanded={showArchived}
              aria-controls={`${id}-archived`}
              onClick={toggleArchived}
              className="sticky bottom-0 z-10 flex min-h-9 w-full items-center gap-2 bg-[var(--picker-bg)] px-2.5 text-left text-[0.8125rem] font-medium text-ink-3 transition-colors duration-quick hover:text-ink-1 pointer-coarse:min-h-11"
            >
              <ChevronDown className={cn("size-4 shrink-0 transition-transform duration-quick", !showArchived && "-rotate-90")} strokeWidth={1.75} aria-hidden="true" />
              {t("archived", { count: archived.length })}
            </button>
            <ul id={`${id}-archived`} hidden={!showArchived}>
              {archived.map((c) => (
                <li key={c.id} className={cn("flex items-center gap-2 pl-2.5", row)}>
                  <span className="min-w-0 flex-1">
                    <span lang={c.language || undefined} className="block truncate text-[0.8125rem] text-ink-2" title={c.name}>{c.name}</span>
                    {c.code && <span className="block truncate font-data text-[0.75rem] text-ink-3">{c.code}</span>}
                  </span>
                  <button
                    type="button"
                    disabled={busy !== null}
                    aria-label={t("restoreCourse", { name: c.name })}
                    onClick={() => void archive(c.id, false)}
                    className="min-h-8 shrink-0 rounded-xs px-2 text-[0.8125rem] font-medium text-accent-hi transition-colors duration-quick hover:bg-card disabled:opacity-50 pointer-coarse:min-h-11 pointer-coarse:px-3"
                  >
                    {t("restore")}
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-1">
        <Link
          href="/cours/nouveau"
          onClick={onDone}
          className="flex min-h-9 min-w-0 flex-1 items-center gap-2 rounded-shell px-2.5 text-[0.8125rem] text-ink-2 transition-colors duration-quick hover:bg-card hover:text-ink-1 pointer-coarse:min-h-11"
        >
          <Plus className="size-4 shrink-0 text-ink-3" strokeWidth={1.75} aria-hidden="true" />
          {t("add")}
        </Link>
        {(courses.length > 0 || archived.length > 0) && (
          <Link
            href="/cours"
            onClick={onDone}
            aria-label={t("manageLabel")}
            className="flex min-h-9 shrink-0 items-center rounded-shell px-2.5 text-[0.8125rem] text-ink-3 transition-colors duration-quick hover:bg-card hover:text-ink-1 pointer-coarse:min-h-11"
          >
            {t("manage")}
          </Link>
        )}
      </div>
    </div>
  );
}
