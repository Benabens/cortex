"use client";

import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { useLocale, useTranslations } from "use-intl/react";
import { Button } from "@/components/ui/Button";
import { PageHeader } from "@/components/ui/PageHeader";
import { Segmented, type SegmentedOption } from "@/components/ui/Segmented";
import { MathText } from "@/components/ui/MathText";
import { Toggle } from "@/components/ui/Toggle";
import { useFmt } from "@/lib/i18n/use-fmt";
import { cn } from "@/lib/ux/cn";
import { trainHref } from "@/lib/ux/next-up";
import {
  columnsOf, detailOf, groupsOf, lastFinal, neverFallen, pctText, repeatsOf, sortsOf, summaryOf, topPicks,
  type FallColumn, type FallGroup, type FallPlace, type FallRow, type FallSort,
} from "@/lib/ux/what-falls";
import type { WhatFalls } from "@/lib/what-falls";
import type { ProgramChapter, ProgramTopic } from "@/lib/ux/program";
import { FallDetail, placeText } from "./FallDetail";
import { FallWhy } from "./FallWhy";

/** Le panneau de détail se pose à côté de la liste à partir de cette largeur ; en dessous, il s'ouvre en feuille. */
const WIDE = "(min-width: 1360px)";
const subscribeWide = (cb: () => void) => { const m = window.matchMedia(WIDE); m.addEventListener("change", cb); return () => m.removeEventListener("change", cb); };
const useWide = () => useSyncExternalStore(subscribeWide, () => window.matchMedia(WIDE).matches, () => true);

/** Largeur d'une colonne de la frise : la cible tactile entière (44 px). */
const CELL = 44;

/** L'épreuve gardée pour un examen blanc, par cours (préférence du navigateur, aucune migration). */
const keepKey = (course: string) => `cortex-falls-keep:${course}`;
function readKept(course: string): string | null {
  if (!course) return null;
  try { return window.localStorage.getItem(keepKey(course)); } catch { return null; }
}
function writeKept(course: string, session: string | null) {
  if (!course) return;
  try {
    if (session) window.localStorage.setItem(keepKey(course), session);
    else window.localStorage.removeItem(keepKey(course));
  } catch { /* stockage refusé : l'interrupteur vaut pour la visite */ }
}

type Course = { id: string; name: string; teachers: string[]; examDate: string | null; language?: string };
/** Ce que l'élève a choisi de regarder : un type, et l'exercice précis quand il a cliqué un rond. */
type FallPick = { topicId: number; exerciseId: number | null };

function daysUntil(date: string | null): number | null {
  if (!date) return null;
  const d = new Date(`${date.slice(0, 10)}T00:00:00`);
  if (Number.isNaN(d.getTime())) return null;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const n = Math.round((d.getTime() - today.getTime()) / 86_400_000);
  return n >= 0 ? n : null;
}

/**
 * « CE QUI TOMBE » (lot 2, maquette validée le 27/12/2026) — la page Programme quand des annales sont lues.
 * En tête le résumé (questions lues, épreuves, dont celles de mon prof) ; « À travailler d'abord » (les trois
 * premiers du tri Priorité) ; la liste de tous les types avec la frise (un rond par épreuve, sa taille = la part des
 * points, les colonnes de mon prof teintées) et la règle du tri écrite ; le détail du type choisi (à côté sur grand
 * écran, en feuille en dessous de 1360 px) ; les exercices repris à l'identique ; l'interrupteur qui garde le dernier
 * final pour un examen blanc. Tous les chiffres viennent de lib/what-falls, rangés par lib/ux/what-falls.
 */
export function FallsScreen({
  falls,
  topics,
  chapters,
  course,
  switcher,
  footer,
}: {
  falls: WhatFalls;
  topics: ProgramTopic[];
  chapters: ProgramChapter[];
  course: Course;
  /** La bascule « Ce qui tombe | Plan du cours ». */
  switcher?: ReactNode;
  footer?: ReactNode;
}) {
  const t = useTranslations("falls");
  const locale = useLocale();
  const wide = useWide();
  const sorts = sortsOf(falls);
  const [sortWanted, setSort] = useState<FallSort>("priority");
  const sort = sorts.includes(sortWanted) ? sortWanted : "priority";
  const last = lastFinal(falls);
  const [keptRaw, setKeptRaw] = useState<string | null>(() => (typeof window === "undefined" ? null : readKept(course.id)));
  // Seul le dernier final se garde : une préférence restée sur un final plus ancien ne masque rien.
  const kept = last && keptRaw === last.key ? keptRaw : null;
  const setKept = (on: boolean) => { const v = on && last ? last.key : null; setKeptRaw(v); writeKept(course.id, v); };

  const picks = topPicks(falls);
  const plan = useMemo(() => ({
    chapters: chapters.map((c) => ({ id: c.id, seq: c.seq, title: c.title })),
    chapterOf: new Map(topics.map((tp) => [tp.id, tp.chapterId ?? null])),
  }), [chapters, topics]);
  const groups = groupsOf(falls, sort, plan);
  const columns = columnsOf(falls);
  const firstRow = groups[0]?.rows[0]?.topicId ?? null;
  const [picked, setPicked] = useState<FallPick | null>(() => (picks[0] ?? null) ? { topicId: picks[0].topicId, exerciseId: null } : firstRow != null ? { topicId: firstRow, exerciseId: null } : null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const open = (p: FallPick) => { setPicked(p); if (!wide) setSheetOpen(true); };
  const detail = picked ? detailOf(falls, picked.topicId, kept) : null;
  const detailTitle = useId();

  const summary = summaryOf(falls);
  const teacherNames = new Intl.ListFormat(locale, { type: "conjunction" }).format(course.teachers);
  const days = daysUntil(course.examDate);
  const lead = [
    t("summary", { questions: summary.questions, counted: summary.counted, mine: summary.myCounted == null ? "none" : String(summary.myCounted), teachers: teacherNames }),
    days == null ? null : days === 0 ? t("examToday") : t("examIn", { days }),
  ].filter(Boolean).join(" ");
  const never = neverFallen(falls);
  const repeats = repeatsOf(falls, kept);

  // Les épreuves du prof sans barème alors que d'autres en ont un : sa moitié ne compte pas, et son tri suit le
  // nombre de ses épreuves (voir rankFalls) ; la règle le dit.
  const teacherNoScale = falls.teacherKnown && !!falls.myCounted && falls.scored > 0 && falls.myScored === 0;
  const ruleText = sort === "chapter" ? t("ruleChapter")
    : sort === "mine" ? (teacherNoScale ? t("ruleMineNoScale", { myCounted: falls.myCounted ?? 0 }) : t("ruleMine", { myCounted: falls.myCounted ?? 0 }))
    : falls.scored === 0 ? t("rulePriorityNoScale", { mine: falls.teacherKnown && falls.myCounted ? "yes" : "no" })
    : falls.teacherKnown && falls.myScored ? t("rulePriority", { counted: falls.scored, myCounted: falls.myScored })
    : teacherNoScale ? t("rulePriorityTeacherNoScale", { counted: falls.scored })
    : t("rulePriorityNoTeacher", { counted: falls.scored });
  const sortOptions: SegmentedOption<FallSort>[] = sorts.map((s) => ({ value: s, label: t(s === "priority" ? "sortPriority" : s === "mine" ? "sortMine" : "sortChapter") }));

  return (
    <div className="grid gap-9" data-falls="">
      <div className="grid gap-3">
        <PageHeader title={t("title", { course: course.name })} description={lead}>{switcher}</PageHeader>
        {falls.counted === 1 && <p className="text-[0.8125rem] text-ink-3">{t("oneExam")}</p>}
      </div>

      {picks.length > 0 && (
        <section aria-labelledby="falls-first" className="grid gap-3.5">
          <h2 id="falls-first" className="text-[1.0625rem] font-semibold leading-[1.25]">{t("firstTitle")}</h2>
          <ol className="grid gap-3.5 md:grid-cols-3">
            {picks.map((p, i) => (
              <li key={p.topicId} className="d2-card flex flex-col gap-2.5 p-5">
                <button
                  type="button"
                  onClick={() => open({ topicId: p.topicId, exerciseId: null })}
                  aria-haspopup={wide ? undefined : "dialog"}
                  className="min-h-11 rounded-xs text-left text-[1.125rem] font-semibold leading-[1.25] [overflow-wrap:anywhere] hover:text-accent-hi focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-hi"
                  lang={course.language}
                >
                  {p.label}
                </button>
                <p className="flex-1 text-[0.875rem] leading-[1.5] text-ink-3"><FallWhy type={p} falls={falls} /></p>
                <Button variant={i === 0 ? "primary" : "secondary"} href={trainHref(p.label)} className="self-start">
                  {t("train")}
                </Button>
              </li>
            ))}
          </ol>
        </section>
      )}

      <div className="flex items-start gap-7">
        <section aria-labelledby="falls-all" className="grid min-w-0 flex-1 gap-3">
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <h2 id="falls-all" className="text-[1.0625rem] font-semibold leading-[1.25]">{t("allTitle")}</h2>
            <Segmented label={t("sortLabel")} options={sortOptions} value={sort} onChange={setSort} variant="line" />
          </div>
          <p className="max-w-[70ch] text-[0.8125rem] leading-[1.5] text-ink-3">
            {ruleText} {falls.scored > 0 ? t("ruleDots") : t("ruleDotsNoScale")}
            {falls.scored > 0 && falls.scored < falls.counted && <> {t("partialScale", { scored: falls.scored })}</>}
          </p>
          <FallsList groups={groups} columns={columns} sort={sort} picked={picked} onPick={open} sheet={!wide} language={course.language} />
          {never.length > 0 && (
            <p className="max-w-[70ch] text-[0.8125rem] leading-[1.55] text-ink-3">
              {t("never", { counted: falls.counted, list: new Intl.ListFormat(locale, { type: "conjunction" }).format(never) })}
            </p>
          )}
        </section>
        {wide && detail && (
          <aside aria-labelledby={detailTitle} className="d2-card sticky top-[calc(var(--shell-bar)+1.5rem)] max-h-[calc(100dvh-var(--shell-bar)-3rem)] w-[23rem] shrink-0 overflow-y-auto p-5">
            <FallDetail key={`${detail.type.topicId}-${picked?.exerciseId ?? ""}-${kept ?? ""}`} detail={detail} falls={falls} focus={picked?.exerciseId ?? null} titleId={detailTitle} language={course.language} />
          </aside>
        )}
      </div>

      {repeats.length > 0 && (
        <section aria-labelledby="falls-repeats" className="grid gap-1.5">
          <h2 id="falls-repeats" className="text-[1.0625rem] font-semibold leading-[1.25]">{t("repeatsTitle")}</h2>
          <p className="mb-2 text-[0.875rem] text-ink-3">{t("repeatsLead", { count: repeats.length })}</p>
          <ul className="grid">
            {repeats.map((r) => (
              <li key={r.key} className="border-t border-line">
                {r.topicId == null ? (
                  // Exercice repris sans type rattaché : montré tel quel (compté dans la phrase), sans cible inventée.
                  <div className="flex min-h-11 flex-wrap items-baseline justify-between gap-x-6 gap-y-1 px-2.5 py-3">
                    <RepeatText statement={r.statement} label={null} language={course.language} />
                    <RepeatPlaces places={r.places} />
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => open({ topicId: r.topicId!, exerciseId: r.exerciseId })}
                    aria-haspopup={wide ? undefined : "dialog"}
                    className="flex min-h-11 w-full flex-wrap items-baseline justify-between gap-x-6 gap-y-1 rounded-xs px-2.5 py-3 text-left hover:bg-card focus-visible:outline-2 focus-visible:outline-accent-hi"
                  >
                    <RepeatText statement={r.statement} label={falls.types.find((x) => x.topicId === r.topicId)?.label ?? null} language={course.language} />
                    <RepeatPlaces places={r.places} />
                  </button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      {last && (
        <section aria-label={t("keepTitle", { title: last.title })} className="d2-card flex flex-wrap items-center justify-between gap-x-6 gap-y-3 px-5 py-4">
          <div className="min-w-0 flex-[1_1_20rem]">
            <p className="font-medium">{t("keepTitle", { title: last.title })}</p>
            <p className="text-[0.875rem] text-ink-3">{t("keepHint")}</p>
          </div>
          <Toggle checked={kept != null} onChange={setKept} label={t("keepLabel", { title: last.title })} className="min-h-11!" />
        </section>
      )}

      {footer && <div data-falls-footer="">{footer}</div>}

      {!wide && detail && (
        <DetailSheet open={sheetOpen} onClose={() => setSheetOpen(false)} titleId={detailTitle}>
          <FallDetail key={`${detail.type.topicId}-${picked?.exerciseId ?? ""}-${kept ?? ""}`} detail={detail} falls={falls} focus={picked?.exerciseId ?? null} titleId={detailTitle} onClose={() => setSheetOpen(false)} language={course.language} />
        </DetailSheet>
      )}
    </div>
  );
}

function RepeatPlaces({ places }: { places: FallPlace[] }) {
  const t = useTranslations("falls");
  return (
    <span className="text-[0.875rem] text-ink-3">
      {places.map((p, i) => (
        <span key={`${p.title}-${i}`}>
          {i > 0 && <span aria-hidden="true">{" → "}</span>}
          {placeText(t, p)}
          {i < places.length - 1 && <span className="sr-only">,</span>}
        </span>
      ))}
    </span>
  );
}

function RepeatText({ statement, label, language }: { statement: string | null; label: string | null; language?: string }) {
  const t = useTranslations("falls");
  if (statement == null && label == null) return <span className="font-medium text-ink-3">{t("repeatMasked")}</span>;
  return (
    <span className="grid min-w-0 gap-0.5">
      <span className="line-clamp-2 font-medium [overflow-wrap:anywhere]" lang={language}>{statement != null ? <MathText text={statement} /> : label}</span>
      {statement == null && <span className="text-[0.8125rem] text-ink-3">{t("repeatMasked")}</span>}
    </span>
  );
}

/**
 * La liste de tous les types : une ligne par type (nom, erreurs notées, la frise, la fraction d'épreuves, la part
 * des points). Grand écran : une grille commune, la frise défile seule quand les épreuves sont nombreuses (le nom
 * reste à gauche, les chiffres à droite). Téléphone : la frise passe sous le nom.
 */
function FallsList({ groups, columns, sort, picked, onPick, sheet, language }: {
  groups: FallGroup[];
  columns: FallColumn[];
  sort: FallSort;
  picked: FallPick | null;
  onPick: (p: FallPick) => void;
  sheet: boolean;
  language?: string;
}) {
  const t = useTranslations("falls");
  const template = { "--falls-cols": `minmax(11rem,1fr) ${columns.length * CELL}px 3.5rem 3.75rem` } as React.CSSProperties;
  return (
    <div className="falls-scroll overflow-x-auto pb-1" style={template} data-columns={columns.length}>
      <div className="sm:min-w-min">
        <div className="falls-row hidden pb-2 text-[0.75rem] text-ink-3 sm:grid" aria-hidden="true">
          <span className="falls-name falls-sticky" />
          <span className="falls-dots grid" style={{ gridTemplateColumns: `repeat(${columns.length}, ${CELL}px)` }}>
            {columns.map((c) => <span key={c.key} className={cn("whitespace-nowrap text-center", c.mine && "font-semibold text-accent-hi")}>{c.label}</span>)}
          </span>
          <span className="falls-n falls-sticky text-right">{t("colExams")}</span>
          <span className="falls-pct falls-sticky pr-2.5 text-right">{t("colPoints")}</span>
        </div>
        {groups.map((g, i) => (
          <div key={`${g.kind}-${g.title ?? i}`}>
            {(g.title || g.kind === "notYetMine" || g.kind === "unattached") && (
              <h3 className="sticky left-0 px-2.5 pb-2 pt-5 text-[0.8125rem] font-medium text-ink-3" lang={g.kind === "chapter" ? language : undefined}>
                {g.kind === "notYetMine" ? t("notYetMine") : g.kind === "unattached" ? t("unattached") : g.title}
              </h3>
            )}
            <ul>
              {g.rows.map((r) => <Row key={r.topicId} r={r} columns={columns} sort={sort} picked={picked} onPick={onPick} sheet={sheet} language={language} />)}
            </ul>
          </div>
        ))}
      </div>
    </div>
  );
}

function Row({ r, columns, sort, picked, onPick, sheet, language }: {
  r: FallRow; columns: FallColumn[]; sort: FallSort; picked: FallPick | null; onPick: (p: FallPick) => void; sheet: boolean; language?: string;
}) {
  const t = useTranslations("falls");
  const locale = useLocale();
  const selected = picked?.topicId === r.topicId;
  const mineSort = sort === "mine";
  const fraction = mineSort && r.myExams != null && r.myCounted != null ? `${r.myExams}/${r.myCounted}` : `${r.exams}/${r.counted}`;
  // La colonne Points montre la part qui fait l'ordre du tri : chez mon prof pour « Mon prof », sinon celle de « Priorité ».
  const pct = pctText(mineSort ? r.myPct : r.priorityPct, locale);
  const session = (c: FallColumn) => (c.teachers.length ? `${c.title}, ${new Intl.ListFormat(locale, { type: "conjunction" }).format(c.teachers)}` : c.title);
  const fmt = useFmt().number;
  return (
    <li className="falls-row border-t border-line" data-selected={selected ? "" : undefined}>
      <button
        type="button"
        onClick={() => onPick({ topicId: r.topicId, exerciseId: null })}
        aria-haspopup={sheet ? "dialog" : undefined}
        className="falls-name falls-sticky min-h-11 min-w-0 px-2.5 py-2.5 text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent-hi"
      >
        <span className="block font-medium leading-[1.3] [overflow-wrap:anywhere]" lang={language}>{r.label}</span>
        {(r.errors > 0 || r.mastered) && (
          <span className="block text-[0.8125rem] leading-[1.4]">
            {r.errors > 0 && <span className="text-warning">{t("errorsInLog", { count: r.errors })}</span>}
            {r.errors > 0 && r.mastered && <span className="text-ink-3"> · </span>}
            {r.mastered && <span className="text-ink-3">{t("mastered")}</span>}
          </span>
        )}
      </button>
      <span className="falls-dots grid self-stretch" style={{ gridTemplateColumns: `repeat(${columns.length}, ${CELL}px)` }}>
        {r.cells.map((c, i) => (
          <span key={c.session} className={cn("grid place-items-center", c.mine && "bg-[color-mix(in_oklch,var(--color-accent)_13%,transparent)]", mineSort && !columns[i].mine && "opacity-35")}>
            {c.hit ? (
              <button
                type="button"
                onClick={() => onPick({ topicId: r.topicId, exerciseId: c.exerciseId })}
                aria-haspopup={sheet ? "dialog" : undefined}
                aria-label={t("dot", { session: session(columns[i]), points: c.points == null ? "none" : fmt(c.points) })}
                title={t("dot", { session: session(columns[i]), points: c.points == null ? "none" : fmt(c.points) })}
                className="grid size-11 place-items-center rounded-xs focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent-hi"
              >
                <span
                  className={cn("block rounded-full transition-transform duration-quick ease-out motion-reduce:transition-none", c.mine ? "bg-accent" : "bg-ink-3", selected && picked?.exerciseId === c.exerciseId && "ring-2 ring-ink-1 ring-offset-2 ring-offset-bg")}
                  style={{ width: c.size, height: c.size }}
                />
              </button>
            ) : (
              <span role="img" aria-label={t("dotMissed", { session: session(columns[i]) })} className="block size-1 rounded-full bg-line-strong" />
            )}
          </span>
        ))}
      </span>
      <span className="falls-n falls-sticky text-right font-data text-[0.9375rem] tabular-nums">
        <span className="sr-only">{mineSort ? t("colMine") : t("colExams")} </span>{fraction}
      </span>
      <span className="falls-pct falls-sticky pr-2.5 text-right font-data text-[0.9375rem] tabular-nums text-ink-3">
        <span className="sr-only">{t("colPoints")} </span>{pct ?? <span title={t("noPct")}>—<span className="sr-only">{t("noPct")}</span></span>}
      </span>
    </li>
  );
}

/** La feuille du détail sous 1360 px : un <dialog> modal qui monte du bas (mêmes classes que la feuille des cours). */
function DetailSheet({ open, onClose, titleId, children }: { open: boolean; onClose: () => void; titleId: string; children: ReactNode }) {
  const t = useTranslations("falls");
  const ref = useRef<HTMLDialogElement>(null);
  const close = useRef(onClose);
  useEffect(() => { close.current = onClose; }, [onClose]);
  useEffect(() => {
    const node = ref.current;
    if (!node || !open) return;
    const previous = document.body.style.overflow;
    node.showModal();
    document.body.style.overflow = "hidden";
    return () => { node.close(); document.body.style.overflow = previous; };
  }, [open]);
  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onCancel={(e) => { e.preventDefault(); close.current(); }}
      className="drawer-dialog sheet-dialog fixed inset-0 m-0 h-dvh max-h-none w-screen max-w-none border-0 bg-transparent p-0 text-ink-1 backdrop:bg-scrim"
    >
      <button type="button" onClick={onClose} aria-label={t("closeBackdrop")} tabIndex={-1} className="absolute inset-0 cursor-default" />
      <div className="drawer-panel absolute inset-x-0 bottom-0 mx-auto max-h-[85dvh] max-w-2xl overflow-y-auto rounded-t-md border-t border-line-strong bg-surface-1 px-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] pt-5">
        {children}
      </div>
    </dialog>
  );
}
