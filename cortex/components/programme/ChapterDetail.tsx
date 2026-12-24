"use client";

import type { ReactNode } from "react";
import { ArrowUpRight } from "lucide-react";
import { NotionRow, FallenMark, NotionSources } from "./NotionRow";
import { DeepLink } from "./DeepLink";
import { entryNumber, type PlanChapterUi, type UiType } from "@/lib/ux/program";
import { useTranslations } from "use-intl/react";

/** Grand titre du panneau de détail : Funnel Display, le chapitre ou la notion en cours. */
const detailTitle =
  "font-display text-[clamp(1.75rem,3vw,2.5rem)] font-[460] leading-[1.05] tracking-[-0.02em] [overflow-wrap:anywhere]";

// Chiffres et séparateur d'une ligne de comptes (détail et liste) : la phrase traduite garde ses
// repères. Les chiffres sont en chasse fixe (0,8 rem, son plancher), les mots dans la police de l'interface.
export const num = (v: ReactNode) => <span className="font-data tabular text-[0.8rem] text-ink-2">{v}</span>;
export const sep = (v: ReactNode) => <span className="mx-1">{v}</span>;

/** « 5 notions · 3 tombées », ou « aucune notion ». */
export function ChapterSummary({ c }: { c: Pick<PlanChapterUi, "notions" | "fallenCount"> }) {
  const t = useTranslations("chapterAccordion");
  const n = c.notions.length;
  return <>{n === 0 ? t("noNotion") : t.rich("summary", { count: n, fallen: c.fallenCount, num, sep })}</>;
}

/**
 * Le chapitre choisi, en grand : son numéro de lecture et ses comptes, son titre, puis ses
 * notions (chacune dépliable jusqu'à ses finals et son passage de cours) et la lecture du prof.
 * Un chapitre sans notion tombée reste dans le plan : il le dit, et renvoie à sa lecture.
 */
export function ChapterDetail({ c, approx, language }: { c: PlanChapterUi; approx?: string; language?: string }) {
  const t = useTranslations("chapterAccordion");
  const no = entryNumber(c.lectureNo);
  return (
    <article className="grid content-start gap-6">
      <header className="grid gap-3">
        <p className="text-[0.8125rem] text-ink-3">
          {no && (
            <>
              {num(no)}
              {sep("·")}
            </>
          )}
          <ChapterSummary c={c} />
          {approx && (
            <>
              {sep("·")}
              {approx}
            </>
          )}
        </p>
        <h2 className={detailTitle} lang={language}>{c.title}</h2>
      </header>
      {c.notions.length === 0 ? (
        <p className="max-w-[38rem] text-[0.9375rem] leading-normal text-ink-2">{t("empty")}</p>
      ) : (
        <div className="border-b border-line">
          {c.notions.map((n) => (
            <NotionRow key={n.key} t={n} language={language} />
          ))}
        </div>
      )}
      {c.sourceHref && (
        <DeepLink href={c.sourceHref} Icon={ArrowUpRight} className="justify-self-start">
          {t("openLecture")}
        </DeepLink>
      )}
    </article>
  );
}

/**
 * La notion choisie dans la vue « Par priorité » : son chapitre, son titre, combien de fois elle
 * est tombée (le chiffre clé, en bleu), sa méthode, puis ses finals et son passage de cours.
 */
export function NotionDetail({ notion, chapter, language }: { notion: UiType; chapter: string | null; language?: string }) {
  return (
    <article className="grid content-start gap-6">
      <header className="grid gap-3">
        {chapter && <p className="text-[0.75rem] text-ink-3" lang={language}>{chapter}</p>}
        <h2 className={detailTitle} lang={language}>{notion.title}</h2>
      </header>
      <p className="leading-[1.2]">
        <FallenMark count={notion.count} big />
      </p>
      {notion.desc && (
        <p className="max-w-[38rem] text-[1.0625rem] leading-normal text-ink-2 [overflow-wrap:anywhere]" lang={language}>
          {notion.desc}
        </p>
      )}
      <NotionSources notion={notion} language={language} />
    </article>
  );
}
