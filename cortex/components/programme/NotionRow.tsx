"use client";

import { useState } from "react";
import { ChevronDown, FileText } from "lucide-react";
import { cn } from "@/lib/ux/cn";
import { DeepLink, sourceChip } from "./DeepLink";
import type { UiType } from "@/lib/ux/program";
import { useTranslations } from "use-intl/react";

/**
 * « Tombé N fois », sinon « au programme ». Les mots sont dans la police de l'interface, le compte
 * en chasse fixe. Dans une liste : la mention entière en bleu (la notion tombée est un emploi du
 * bleu). `big` : le chiffre clé d'une notion ouverte, seul en grand et en bleu.
 */
export function FallenMark({ count, big = false, className }: { count: number; big?: boolean; className?: string }) {
  const t = useTranslations("notionRow");
  const words = big ? "text-[0.9375rem] text-ink-2" : "text-[0.75rem]";
  if (count <= 0) return <span className={cn(words, !big && "text-ink-3", className)}>{t("inSyllabus")}</span>;
  const figure = big ? "font-data tabular text-[1.5rem] leading-none text-accent-hi" : "font-data tabular text-[0.8rem]";
  return (
    <span className={cn(words, !big && "text-accent-hi", className)} aria-label={t("fallenLabel", { count })}>
      {t.rich("fallen", { count, num: (v) => <span className={figure}>{v}</span> })}
    </span>
  );
}

/**
 * Les sources d'une notion : chaque final où elle est tombée (à la bonne page) et le passage de
 * cours. Une occurrence sans lien reste écrite, sans faux lien.
 */
export function NotionSources({ notion, language, className }: { notion: UiType; language?: string; className?: string }) {
  const t = useTranslations("notionRow");
  if (notion.occurrences.length === 0 && !notion.courseHref) return null;
  return (
    <div className={cn("flex flex-wrap items-center gap-x-5 gap-y-3", className)}>
      {notion.occurrences.length > 0 && (
        <ul className="flex flex-wrap gap-2">
          {notion.occurrences.map((o) => (
            <li key={o.key}>
              {o.examHref ? (
                <DeepLink variant="chip" href={o.examHref} Icon={FileText}>
                  <span lang={language}>{o.label}</span>
                </DeepLink>
              ) : (
                <span className={cn(sourceChip, "text-ink-3 shadow-[inset_0_0_0_1px_var(--color-line)]")}>
                  <FileText className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                  <span lang={language}>{o.label}</span>
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {notion.courseHref && <DeepLink href={notion.courseHref}>{t("coursePassage")}</DeepLink>}
    </div>
  );
}

const rowGrid = "grid w-full grid-cols-[minmax(0,1fr)_auto_1rem] items-baseline gap-x-4 gap-y-1 py-3.5 text-left";

/**
 * Une notion dans le détail d'un chapitre. Repliée : la notion, sa méthode et « tombé N fois ».
 * Dépliée : TOUTES ses occurrences réelles (chaque final et sa page) et le passage de cours.
 * Une notion sans source n'est pas un bouton : il n'y a rien à déplier.
 */
export function NotionRow({ t: notion, language }: { t: UiType; language?: string }) {
  const [open, setOpen] = useState(false);
  const hasDetail = notion.occurrences.length > 0 || !!notion.courseHref;
  const panelId = `notion-${notion.key}`;

  const head = (
    <>
      <span className="text-[1rem] font-medium leading-[1.35] text-ink-1 [overflow-wrap:anywhere]" lang={language}>
        {notion.title}
      </span>
      <FallenMark count={notion.count} className="whitespace-nowrap" />
      {hasDetail ? (
        <ChevronDown
          className={cn("size-4 self-center text-ink-3 transition-transform duration-quick ease-out group-hover:text-ink-1", open && "rotate-180")}
          strokeWidth={1.75}
          aria-hidden="true"
        />
      ) : (
        <span aria-hidden="true" />
      )}
      {notion.desc && (
        <span className="col-start-1 text-[0.875rem] leading-normal text-ink-2 [overflow-wrap:anywhere]" lang={language}>
          {notion.desc}
        </span>
      )}
    </>
  );

  return (
    <div className="border-t border-line">
      {hasDetail ? (
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
          aria-controls={panelId}
          className={cn(rowGrid, "group rounded-xs")}
        >
          {head}
        </button>
      ) : (
        <div className={rowGrid}>{head}</div>
      )}
      {hasDetail && open && (
        <div id={panelId} className="pb-4">
          <NotionSources notion={notion} language={language} />
        </div>
      )}
    </div>
  );
}
