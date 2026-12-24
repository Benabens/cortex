"use client";

import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { ListTree, Flame } from "lucide-react";
import { ProgressBar, Row } from "@/components/ui/primitives";
import { Segmented, type SegmentedOption } from "@/components/ui/Segmented";
import { TwoPane, useTwoPaneWide } from "@/components/ui/TwoPane";
import { ChapterDetail, ChapterSummary, NotionDetail, num, sep } from "./ChapterDetail";
import { FallenMark } from "./NotionRow";
import {
  buildPlan,
  byPriority,
  entryForLecture,
  entryNumber,
  fallenShare,
  lectureFromSearch,
  planEntries,
  searchWithLecture,
  sectionBlocks,
  sectionEntries,
  typesMeta,
  type ProgramChapter,
  type ProgramEntry,
  type UiType,
} from "@/lib/ux/program";
import { useTranslations } from "use-intl/react";

type Mode = "section" | "priority";

/** Ce que la liste montre, et le libellé du retour qui y ramène au téléphone. */
const BACK = { chapters: "allChapters", themes: "allThemes", notions: "allNotions" } as const;

/** Flèches, Début et Fin déplacent le focus dans la liste ; Entrée choisit (c'est un bouton). */
function moveInList(e: KeyboardEvent<HTMLUListElement>) {
  if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
  const buttons = [...e.currentTarget.querySelectorAll<HTMLElement>("button")];
  const from = buttons.indexOf(document.activeElement as HTMLElement);
  if (from < 0) return;
  const last = buttons.length - 1;
  const to = e.key === "ArrowDown" ? Math.min(from + 1, last) : e.key === "ArrowUp" ? Math.max(from - 1, 0) : e.key === "Home" ? 0 : last;
  e.preventDefault();
  buttons[to]?.focus();
}

/**
 * Explorateur du Programme, en deux panneaux. À gauche la liste : « Par chapitre » = le plan de
 * cours du prof (numéro, comptes, part des notions tombées en bleu) ; « Par priorité » = les
 * notions les plus tombées d'abord. À droite l'élément choisi, en grand. Sans plan de cours
 * dérivable, la liste devient les thèmes du cours, et le dit.
 *
 * Le chapitre ouvert s'écrit dans l'URL (`?chapitre=<n° de lecture>`) : le lien profond venu
 * d'un autre écran l'ouvre, un rechargement le garde. En vue « Par priorité » l'URL ne nomme
 * aucun chapitre. Au téléphone la liste vient seule, puis le détail seul avec son retour (cf. `TwoPane`).
 */
export function ProgramExplorer({
  types,
  chapters,
  planOk,
  language,
  header,
  footer,
}: {
  types: UiType[];
  chapters: ProgramChapter[];
  planOk: boolean;
  language?: string;
  /** Titre et description de la page, en tête du panneau de gauche. */
  header?: ReactNode;
  /** Action de la page (ré-analyser), au pied du panneau de gauche. */
  footer?: ReactNode;
}) {
  const t = useTranslations("programExplorer");
  const programT = useTranslations("programPage");
  const modes: SegmentedOption<Mode>[] = [
    { value: "section", label: t("byChapter"), Icon: ListTree },
    { value: "priority", label: t("byPriority"), Icon: Flame },
  ];
  const hasPlan = planOk && chapters.length > 0;
  // Repli honnête : le plan de cours n'a pas pu être dérivé → les thèmes (category), sans rien inventer.
  const entries: ProgramEntry[] = hasPlan
    ? planEntries(buildPlan(types, chapters, programT))
    : sectionEntries(sectionBlocks(types), t("noTheme"));
  const flat = byPriority(types);
  const meta = typesMeta(types);
  const chapterTitle = new Map(chapters.map((c) => [c.id, c.title]));
  /** Le chapitre d'une notion (ou son thème sans plan) ; rien quand elle n'est rattachée à rien. */
  const homeOf = (n: UiType) => (hasPlan ? (n.chapterId == null ? null : chapterTitle.get(n.chapterId) ?? null) : n.section);

  const [mode, setMode] = useState<Mode>("section");
  // Lien profond ?chapitre=<n° de lecture> : ouvre ce chapitre. Lu à l'initialisation : ce composant
  // n'est rendu que côté client, une fois les données chargées (aucun écart d'hydratation).
  const [pickedEntry, setPickedEntry] = useState<string | null>(() =>
    typeof window === "undefined" ? null : entryForLecture(entries, lectureFromSearch(window.location.search))?.key ?? null
  );
  const [pickedNotion, setPickedNotion] = useState<number | null>(null);
  // Sur grand écran le détail n'est jamais vide : sans choix, le premier élément. Au téléphone,
  // sans choix, la liste seule.
  const wide = useTwoPaneWide();
  const shownEntry = mode === "section" ? entries.find((e) => e.key === pickedEntry) ?? (wide ? entries[0] ?? null : null) : null;
  const shownNotion = mode === "priority" ? flat.find((n) => n.key === pickedNotion) ?? (wide ? flat[0] ?? null : null) : null;
  const shownTitle = shownEntry?.title ?? shownNotion?.title ?? null;

  // L'URL suit le chapitre choisi dans la vue par chapitre, sans ajouter d'entrée d'historique
  // (celle du détail au téléphone est posée par TwoPane, dont l'effet passe avant celui-ci).
  const lecture = mode === "section" ? entries.find((e) => e.key === pickedEntry)?.lectureNo ?? null : null;
  useEffect(() => {
    if (lectureFromSearch(window.location.search) === lecture) return;
    const search = searchWithLecture(window.location.search, lecture);
    window.history.replaceState(window.history.state, "", `${window.location.pathname}${search}${window.location.hash}`);
  }, [lecture]);

  // Précédent ou Suivant vers une entrée qui nomme un chapitre : on le rouvre.
  const latestEntries = useRef(entries);
  useEffect(() => {
    latestEntries.current = entries;
  });
  useEffect(() => {
    const onPop = () => {
      const entry = entryForLecture(latestEntries.current, lectureFromSearch(window.location.search));
      if (!entry) return;
      setMode("section");
      setPickedEntry(entry.key);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const bySection = mode === "section";
  const kind = bySection ? (hasPlan ? "chapters" : "themes") : "notions";
  const numbered = entries.some((e) => e.lectureNo != null);

  return (
    <TwoPane
      title={programT("title")}
      listLabel={t(kind)}
      detailLabel={shownTitle ?? t(kind)}
      detailLang={shownTitle != null ? language : undefined}
      open={shownTitle != null}
      onClose={() => {
        setPickedEntry(null);
        setPickedNotion(null);
      }}
      backLabel={t(BACK[kind])}
      header={
        <div className="grid gap-4">
          {header}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <Segmented label={t("organize")} options={modes} value={mode} onChange={setMode} size="sm" />
            <p className="text-[0.75rem] text-ink-3">
              {bySection && hasPlan
                ? t.rich("chaptersAndNotions", { chapters: entries.filter((e) => e.id != null).length, notions: meta.total, num, sep })
                : t.rich(bySection ? "notionsIndicative" : "notionsPriority", { count: meta.total, num })}
            </p>
          </div>
          {bySection && !hasPlan && <p className="text-[0.8125rem] leading-[1.45] text-ink-3">{t("fallback")}</p>}
        </div>
      }
      list={
        bySection ? (
          <ul className="grid gap-0.5" onKeyDown={moveInList}>
            {entries.map((e) => (
              <li key={e.key}>
                <Row as="button" variant="item" selected={shownEntry?.key === e.key} onClick={() => setPickedEntry(e.key)}>
                  {/* Le numéro de lecture sur la ligne de base du titre ; une entrée hors plan garde la colonne. */}
                  <span className="flex w-full items-baseline gap-x-2.5">
                    {numbered && <span className="w-[1.375rem] shrink-0 font-data text-[0.8rem] text-ink-3">{entryNumber(e.lectureNo)}</span>}
                    <span className="grid min-w-0 flex-1 gap-y-1">
                      <span className="font-medium leading-[1.35] text-ink-1 [overflow-wrap:anywhere]" lang={language}>{e.title}</span>
                      <span className="text-[0.75rem] text-ink-3">
                        <ChapterSummary c={e} />
                      </span>
                      <ProgressBar thin value={fallenShare(e)} className="mt-1" />
                    </span>
                  </span>
                </Row>
              </li>
            ))}
          </ul>
        ) : (
          <ul className="grid gap-0.5" onKeyDown={moveInList}>
            {flat.map((n) => {
              const home = homeOf(n);
              return (
                <li key={n.key}>
                  <Row as="button" variant="item" selected={shownNotion?.key === n.key} onClick={() => setPickedNotion(n.key)}>
                    <span className="grid w-full grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-3 gap-y-1">
                      <span className="font-medium leading-[1.35] text-ink-1 [overflow-wrap:anywhere]" lang={language}>{n.title}</span>
                      <FallenMark count={n.count} className="whitespace-nowrap" />
                      {home && <span className="col-span-2 text-[0.75rem] text-ink-3 [overflow-wrap:anywhere]" lang={language}>{home}</span>}
                    </span>
                  </Row>
                </li>
              );
            })}
          </ul>
        )
      }
      footer={footer}
      detail={
        shownEntry ? (
          <ChapterDetail key={shownEntry.key} c={shownEntry} approx={shownEntry.approx ? t("approximateOrder") : undefined} language={language} />
        ) : shownNotion ? (
          <NotionDetail key={shownNotion.key} notion={shownNotion} chapter={homeOf(shownNotion)} language={language} />
        ) : null
      }
    />
  );
}
