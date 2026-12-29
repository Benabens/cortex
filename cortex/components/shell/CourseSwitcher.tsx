"use client";

import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { Archive, Check, ChevronRight, ChevronsUpDown, Plus, Search } from "lucide-react";
import { useTranslations } from "use-intl/react";
import { useCourse } from "@/lib/ux/api";
import { cn } from "@/lib/ux/cn";
import { FILTER_FROM, filterCourses, sortCourses } from "@/lib/ux/course-list";
import { GlassPanelMotion, PANEL_W, type GlassRefs } from "@/lib/ux/glass-panel";
import { useCourseMeta } from "./CoursePicker";

/** Réfraction des bords : `backdrop-filter: url(#…)` n'est rendu que par Chromium ; ailleurs, verre dépoli seul. */
function supportsLens(): boolean {
  if (typeof navigator === "undefined") return false;
  const brands = (navigator as Navigator & { userAgentData?: { brands?: { brand: string }[] } }).userAgentData?.brands;
  if (!brands?.some((b) => /Chromium/.test(b.brand))) return false;
  return !window.matchMedia?.("(prefers-reduced-transparency: reduce)").matches;
}

const FILTER_H = 44;
const noop = () => () => {};

/**
 * LE SÉLECTEUR DE COURS EN VERRE (barre latérale, ordinateur ; choix de Ben, 27/12/2026). Un bouton porte le cours
 * ouvert (nom, « CODE · final dans N j ») ; il ouvre un panneau de verre de 348 px avec tous les cours, les archivés
 * dépliables, « Ajouter un cours » et « Gérer ». Le mouvement (ressorts qui gardent leur vitesse, surlignage qui
 * glisse, nom qui remonte au bouton) est dans lib/ux/glass-panel : React ne rend rien image par image.
 *
 * Accessibilité : bouton `aria-haspopup="listbox"` + `aria-expanded` ; la liste est une vraie listbox à un seul arrêt
 * de tabulation (flèches, Début, Fin, Entrée, Échap) ; Échap et le choix rendent le focus au bouton ; un clic
 * dehors ou une tabulation qui sort ferment. Une option ne peut pas contenir de bouton : ceux d'archivage vivent
 * dans un groupe à part, posé sur les mêmes lignes.
 *
 * iPhone et petits écrans : la feuille (CourseSheet + CoursePicker) ne change pas.
 */
export function CourseSwitcher() {
  const t = useTranslations("coursePicker");
  const { courses, archived, courseId, course, ready, error, setCourseId, setArchived, refresh } = useCourse();
  const meta = useCourseMeta();
  const id = useId();
  // Le panneau vit dans un portail : seulement côté navigateur, jamais dans le HTML du serveur.
  const mounted = useSyncExternalStore(noop, () => true, () => false);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState<string | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  /** Pendant que le nom choisi remonte au bouton, le bouton garde l'ancien cours ; il change à l'arrivée. */
  const [frozen, setFrozen] = useState<string | null>(null);

  const button = useRef<HTMLButtonElement>(null);
  const label = useRef<HTMLSpanElement>(null);
  const chevron = useRef<HTMLSpanElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const motion = useRef<GlassPanelMotion | null>(null);
  /** Le dernier geste venait du clavier : ouvrir ou fermer sans mouvement (on n'anime pas un geste clavier). */
  const byKeyboard = useRef(false);

  const sorted = useMemo(() => sortCourses(courses), [courses]);
  const filterable = courses.length >= FILTER_FROM;
  const shown = useMemo(() => (filterable ? filterCourses(sorted, query) : sorted), [filterable, sorted, query]);
  const has = (wanted: string | null) => shown.some((c) => c.id === wanted);
  const active = has(cursor) ? cursor : has(courseId) ? courseId : shown[0]?.id ?? null;
  const showArchivedRow = archived.length > 0 && !query.trim();
  const order = useMemo(() => [
    ...shown.map((c) => `c:${c.id}`),
    ...(showArchivedRow ? ["arch"] : []),
    ...(showArchivedRow && showArchived ? archived.map((c) => `a:${c.id}`) : []),
  ], [shown, showArchivedRow, showArchived, archived]);

  const switchable = courses.length > 1 || (courses.length === 1 && archived.length > 0);
  /** Plus rien à choisir (dernier cours archivé ailleurs) : le panneau n'a plus lieu d'être ouvert. */
  const isOpen = open && switchable;
  const labelled = (frozen ? courses.find((c) => c.id === frozen) : null) ?? course;

  // Le contrôleur du mouvement naît avec le panneau (portail monté) et meurt avec lui.
  useLayoutEffect(() => {
    const root = layer.current;
    if (!mounted || !switchable || !root || !button.current || !label.current || !chevron.current) return;
    const q = <T extends Element>(sel: string) => root.querySelector(sel) as T;
    const refs: GlassRefs = {
      button: button.current,
      label: label.current,
      chevron: chevron.current,
      glass: q("[data-glass-pane]"),
      shadow: q("[data-glass-shadow]"),
      panel: q("[data-glass-panel]"),
      body: q("[data-glass-body]"),
      scroller: q("[data-glass-scroller]"),
      spacer: q("[data-glass-spacer]"),
      ghosts: q("[data-glass-ghosts]"),
      highlight: q("[data-glass-highlight]"),
      foot: q("[data-glass-foot]"),
      fly: q("[data-glass-fly]"),
      lensImage: q<SVGFEImageElement>("feImage"),
      lensScale: q<SVGFEDisplacementMapElement>("feDisplacementMap"),
    };
    const m = new GlassPanelMotion(refs, { lens: supportsLens() });
    motion.current = m;
    m.measureAnchor();
    const onResize = () => m.measureAnchor();
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      m.destroy();
      motion.current = null;
    };
  }, [mounted, switchable]);

  // Après chaque rendu : les lignes ont pu changer (archivage, filtre, archivés dépliés) → nouvelles places.
  useLayoutEffect(() => {
    motion.current?.sync(order, filterable ? FILTER_H : 0);
  });

  const focusActive = useCallback(() => {
    layer.current?.querySelector<HTMLElement>('[role="option"][tabindex="0"]')?.focus({ preventScroll: true });
  }, []);

  useLayoutEffect(() => {
    const m = motion.current;
    if (!m) return;
    if (isOpen) {
      m.open(byKeyboard.current);
      focusActive();
    } else {
      m.close(byKeyboard.current);
    }
  }, [isOpen, focusActive]);

  const close = useCallback((returnFocus: boolean, keyboard = false) => {
    byKeyboard.current = keyboard;
    setOpen(false);
    setQuery("");
    setCursor(null);
    motion.current?.hover(null);
    if (returnFocus) button.current?.focus({ preventScroll: true });
  }, []);

  // Clic dehors : ferme (sans voler le focus à ce qu'on vient de cliquer). Le message « Annuler » n'est pas dehors.
  useEffect(() => {
    if (!isOpen) return;
    const onDown = (e: PointerEvent) => {
      const target = e.target as Element | null;
      if (!target || layer.current?.contains(target) || button.current?.contains(target) || target.closest("[data-course-notice]")) return;
      close(false);
    };
    document.addEventListener("pointerdown", onDown, true);
    return () => document.removeEventListener("pointerdown", onDown, true);
  }, [isOpen, close]);

  // Le bouton relâché n'importe où : il se redresse.
  useEffect(() => {
    const up = () => motion.current?.press(false);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    return () => {
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
    };
  }, []);

  /** `keyboard` : Entrée choisit et referme d'un coup, sans faire voyager le nom. */
  const choose = (next: string, keyboard = false) => {
    const target = courses.find((c) => c.id === next);
    if (!target) return;
    if (next !== courseId) {
      const m = motion.current;
      if (m && !keyboard) {
        setFrozen(courseId);
        m.fly(`c:${next}`, target.name, meta(target), () => setFrozen(null));
      }
      setCourseId(next);
    }
    close(true, keyboard);
  };

  const move = (next: string | undefined) => {
    if (!next) return;
    setCursor(next);
    document.getElementById(`${id}-${next}`)?.focus();
    motion.current?.hover(`c:${next}`);
  };

  const onListKey = (e: React.KeyboardEvent) => {
    const at = shown.findIndex((c) => c.id === active);
    const step: Record<string, number> = { ArrowDown: Math.min(at + 1, shown.length - 1), ArrowUp: Math.max(at - 1, 0), Home: 0, End: shown.length - 1 };
    if (e.key in step) {
      e.preventDefault();
      move(shown[step[e.key]]?.id);
    } else if ((e.key === "Enter" || e.key === " ") && active) {
      e.preventDefault();
      choose(active, true);
    }
  };

  const onFilterKey = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      move(shown[0]?.id);
    } else if (e.key === "Enter" && query.trim() && shown[0]) {
      e.preventDefault();
      choose(shown[0].id, true);
    } else if (e.key === "Escape" && query) {
      e.preventDefault();
      e.stopPropagation();
      setQuery("");
    }
  };

  const onPanelKey = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      close(true, true);
    }
  };

  // Tabulation qui sort du panneau : il se ferme, le focus va où l'étudiant l'envoie.
  const onPanelBlur = (e: React.FocusEvent) => {
    const next = e.relatedTarget as Node | null;
    if (next && !layer.current?.contains(next) && next !== button.current && !(next as Element).closest?.("[data-course-notice]")) close(false, true);
  };

  const onHover = (e: React.PointerEvent) => {
    if (e.pointerType !== "mouse") return;
    const key = (e.target as Element).closest<HTMLElement>("[data-glass-key]")?.dataset.glassKey ?? null;
    motion.current?.hover(key);
  };

  /** Le bouton cliqué disparaît avec sa ligne : le focus passe à la liste au lieu de se perdre. */
  const archive = async (course: string, value: boolean) => {
    setBusy(course);
    await setArchived(course, value);
    setBusy(null);
    requestAnimationFrame(() => {
      if (!document.activeElement || document.activeElement === document.body) focusActive();
    });
  };

  if (!ready) {
    return <div className="skeleton h-[3.375rem] shrink-0 rounded-[10px]" aria-busy="true" aria-label={t("loading")} />;
  }

  if (error && !courses.length) {
    return (
      <div role="alert" className="shrink-0 rounded-[10px] border border-line px-2.5 py-2 text-[0.8125rem] leading-[1.45] text-ink-2">
        {error}
        <button type="button" onClick={() => void refresh()} className="mt-1 flex min-h-9 items-center font-medium text-accent-hi">{t("retry")}</button>
      </div>
    );
  }

  const addLink = (
    <Link href="/cours/nouveau" className="flex min-h-9 items-center gap-2 rounded-shell px-2.5 text-[0.8125rem] text-ink-2 transition-colors duration-quick hover:bg-card hover:text-ink-1">
      <Plus className="size-4 shrink-0 text-ink-3" strokeWidth={1.75} aria-hidden="true" />
      {t("add")}
    </Link>
  );

  if (!switchable) {
    // Aucun cours, ou un seul : son nom, sans promesse de choix ; l'ajout reste à portée.
    return (
      <div className="flex shrink-0 flex-col gap-0.5">
        {course && (
          <div className="course-switch-face flex min-h-[3.375rem] flex-col justify-center rounded-[10px] px-2.5 py-1.5">
            <span lang={course.language || undefined} className="line-clamp-2 text-[0.9375rem] font-semibold leading-[1.3] text-ink-1">{course.name}</span>
            <span className="mt-0.5 truncate font-data text-[0.75rem] text-ink-3">{meta(course)}</span>
          </div>
        )}
        <div className="flex items-center gap-1">
          <div className="min-w-0 flex-1">{addLink}</div>
          {(course || archived.length > 0) && (
            <Link href="/cours" aria-label={t("manageLabel")} className="flex min-h-9 items-center rounded-shell px-2.5 text-[0.8125rem] text-ink-3 transition-colors duration-quick hover:bg-card hover:text-ink-1">
              {t("manage")}
            </Link>
          )}
        </div>
      </div>
    );
  }

  return (
    <>
      <button
        ref={button}
        type="button"
        data-tour={courses.length > 1 ? "courses" : undefined}
        aria-haspopup="listbox"
        aria-expanded={isOpen}
        aria-controls={`${id}-list`}
        aria-label={labelled ? t("change", { name: labelled.name }) : t("title")}
        onPointerDown={(e) => { if (e.button === 0) motion.current?.press(true); }}
        onClick={(e) => {
          // detail = 0 : clic produit par Entrée ou Espace.
          if (isOpen) return close(true, e.detail === 0);
          byKeyboard.current = e.detail === 0;
          setOpen(true);
        }}
        className="course-switch-face course-switch-button flex min-h-[3.375rem] w-full shrink-0 items-center gap-2 rounded-[10px] px-2.5 py-1.5 text-left"
      >
        <span ref={label} className="min-w-0 flex-1">
          <span lang={labelled?.language || undefined} className="line-clamp-2 text-[0.9375rem] font-semibold leading-[1.3] text-ink-1">{labelled?.name}</span>
          <span className="mt-0.5 block truncate font-data text-[0.75rem] text-ink-3">{labelled ? meta(labelled) : ""}</span>
        </span>
        <span ref={chevron} className="course-switch-chevron grid shrink-0 text-ink-3">
          <ChevronsUpDown className="size-4" strokeWidth={1.75} aria-hidden="true" />
        </span>
      </button>

      {mounted && createPortal(
        <div ref={layer} className="glass-layer" inert={!isOpen} onKeyDown={onPanelKey} onBlur={onPanelBlur}>
          <svg width="0" height="0" className="absolute" aria-hidden="true">
            <filter id={`${id}-lens`} x="0" y="0" width="100%" height="100%" colorInterpolationFilters="sRGB" primitiveUnits="userSpaceOnUse">
              {/* Même flou que le verre sans réfraction (blur 14 px) : rien ne change quand elle s'allume. */}
              <feGaussianBlur in="SourceGraphic" stdDeviation="14" result="b" />
              <feImage x="0" y="0" preserveAspectRatio="none" result="m" />
              <feDisplacementMap in="b" in2="m" scale="0" xChannelSelector="R" yChannelSelector="G" />
            </filter>
          </svg>
          <div data-glass-shadow className="glass-shadow" />
          <div data-glass-pane className="glass-pane" style={{ "--glass-lens": `url(#${CSS.escape(`${id}-lens`)})` } as React.CSSProperties}>
            <i />
          </div>
          <div data-glass-panel className="glass-panel" style={{ width: PANEL_W }}>
            <div data-glass-body className="absolute inset-x-0">
              {filterable && (
                <div className="flex h-11 items-center px-1.5 pt-1.5">
                  <div className="flex h-9 w-full items-center gap-2.5 rounded-[9px] bg-[var(--glass-well)] px-2.5 focus-within:outline-2 focus-within:outline-offset-1 focus-within:outline-accent-hi">
                    <Search className="size-[1.0625rem] shrink-0 text-[var(--glass-ink-3)]" strokeWidth={1.75} aria-hidden="true" />
                    <input
                      type="search"
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                      onKeyDown={onFilterKey}
                      aria-label={t("filterLabel")}
                      aria-controls={`${id}-list`}
                      placeholder={t("filter")}
                      autoComplete="off"
                      className="min-w-0 flex-1 bg-transparent text-[0.875rem] text-ink-1 outline-none placeholder:text-[var(--glass-ink-3)] [&::-webkit-search-cancel-button]:appearance-none"
                    />
                  </div>
                </div>
              )}
              <div data-glass-scroller className="glass-scroll" onPointerMove={onHover} onPointerLeave={() => motion.current?.hover(null)}>
                <div data-glass-highlight className="glass-highlight" />
                <div data-glass-ghosts className="glass-items" />
                <div id={`${id}-list`} role="listbox" aria-label={t("list")} onKeyDown={onListKey} className="glass-items">
                  {shown.map((c) => {
                    const selected = c.id === courseId;
                    return (
                      <div
                        key={c.id}
                        id={`${id}-${c.id}`}
                        role="option"
                        aria-selected={selected}
                        tabIndex={c.id === active ? 0 : -1}
                        data-glass-key={`c:${c.id}`}
                        data-glass-primary
                        onClick={() => choose(c.id)}
                        onFocus={(e) => { if (e.currentTarget.matches(":focus-visible")) motion.current?.hover(`c:${c.id}`); }}
                        className="glass-item glass-option"
                      >
                        <span data-glass-name className="min-w-0 flex-1">
                          <span data-course-name lang={c.language || undefined} className={cn("line-clamp-2 text-[0.9063rem] leading-[1.3]", selected ? "font-semibold text-ink-1" : "text-[var(--glass-ink-2)]")}>{c.name}</span>
                          <span className="mt-0.5 block truncate font-data text-[0.75rem] text-[var(--glass-ink-3)]">{meta(c)}</span>
                        </span>
                        {selected && <Check className="glass-check size-[1.0625rem] shrink-0 text-accent-hi" strokeWidth={2} aria-hidden="true" />}
                      </div>
                    );
                  })}
                </div>
                <div role="group" aria-label={t("archiveGroup")} className="glass-items pointer-events-none">
                  {shown.map((c) => (
                    <div key={c.id} data-glass-key={`c:${c.id}`} className="glass-item glass-archive-slot">
                      <button
                        type="button"
                        tabIndex={c.id === active ? 0 : -1}
                        disabled={busy !== null}
                        title={t("archive")}
                        aria-label={t("archiveCourse", { name: c.name })}
                        onClick={() => void archive(c.id, true)}
                        className="glass-archive"
                      >
                        <Archive className="size-4" strokeWidth={1.75} aria-hidden="true" />
                      </button>
                    </div>
                  ))}
                </div>
                {showArchivedRow && (
                  <div className="glass-items">
                    <div data-glass-key="arch" data-glass-primary className="glass-item">
                      <button
                        type="button"
                        aria-expanded={showArchived}
                        aria-controls={`${id}-archived`}
                        onClick={() => setShowArchived((v) => !v)}
                        className="flex min-h-[2.375rem] w-full items-center gap-2.5 rounded-[8px] px-2.5 text-left text-[0.875rem] text-[var(--glass-ink-2)] transition-colors duration-quick hover:text-ink-1"
                      >
                        <ChevronRight className={cn("glass-disclosure size-4 shrink-0 text-[var(--glass-ink-3)]", showArchived && "rotate-90")} strokeWidth={1.75} aria-hidden="true" />
                        {t("archived", { count: archived.length })}
                      </button>
                    </div>
                    <ul id={`${id}-archived`} hidden={!showArchived} className="contents">
                      {archived.map((c) => (
                        <li key={c.id} data-glass-key={`a:${c.id}`} data-glass-primary className="glass-item flex min-h-[2.625rem] items-center gap-2 pl-2.5 pr-1">
                          <span lang={c.language || undefined} className="line-clamp-2 min-w-0 flex-1 py-1 text-[0.875rem] leading-[1.3] text-[var(--glass-ink-2)]">{c.name}</span>
                          <button
                            type="button"
                            disabled={busy !== null}
                            aria-label={t("restoreCourse", { name: c.name })}
                            onClick={() => void archive(c.id, false)}
                            className="min-h-8 shrink-0 rounded-[6px] px-2 text-[0.8125rem] font-medium text-[var(--glass-action)] transition-colors duration-quick hover:bg-[var(--glass-well)] disabled:opacity-50"
                          >
                            {t("restore")}
                          </button>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                <div data-glass-spacer aria-hidden="true" />
              </div>
            </div>
            <div data-glass-foot className="glass-foot">
              <Link href="/cours/nouveau" onClick={() => close(false)} className="glass-link min-w-0 flex-1">
                <Plus className="size-4 shrink-0 text-[var(--glass-ink-3)]" strokeWidth={1.75} aria-hidden="true" />
                {t("add")}
              </Link>
              <Link href="/cours" onClick={() => close(false)} aria-label={t("manageLabel")} className="glass-link shrink-0 text-[var(--glass-ink-2)]">
                {t("manage")}
              </Link>
            </div>
          </div>
          <div data-glass-fly className="glass-fly" aria-hidden="true">
            <span data-fly-name className="block truncate text-[0.9375rem] font-semibold leading-[1.3] text-ink-1" />
            <span data-fly-meta className="mt-0.5 block truncate font-data text-[0.75rem] text-ink-3" />
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
