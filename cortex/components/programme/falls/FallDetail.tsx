"use client";

import { useState } from "react";
import { ChevronDown, ExternalLink, X } from "lucide-react";
import { useLocale, useTranslations } from "use-intl/react";
import { Button, buttonClass } from "@/components/ui/Button";
import { MathText } from "@/components/ui/MathText";
import { useFmt } from "@/lib/i18n/use-fmt";
import { cn } from "@/lib/ux/cn";
import type { DetailOccurrence, FallDetail as Detail, FallPlace } from "@/lib/ux/what-falls";
import { FallWhy } from "./FallWhy";
import type { WhatFalls } from "@/lib/what-falls";

/** Lien externe ouvert à côté (PDF, corrigé, série) : un <a> simple, jamais préchargé (route de fichier). */
function FileLink({ href, children, className }: { href: string; children: React.ReactNode; className?: string }) {
  const t = useTranslations("falls");
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className={buttonClass("secondary", "md", cn("px-3.5", className))}>
      {children}
      <ExternalLink className="size-3.5 shrink-0 text-ink-3" strokeWidth={1.75} aria-hidden="true" />
      <span className="sr-only">{t("newTab")}</span>
    </a>
  );
}

export const placeText = (t: ReturnType<typeof useTranslations<"falls">>, p: FallPlace) => t("place", { title: p.title, page: p.page == null ? "none" : String(p.page) });

function Occurrence({ o, open, onToggle, language }: { o: DetailOccurrence; open: boolean; onToggle: () => void; language?: string }) {
  const t = useTranslations("falls");
  const locale = useLocale();
  const fmt = useFmt();
  const list = new Intl.ListFormat(locale, { type: "conjunction" });
  const meta = t("occMeta", { page: o.page == null ? "none" : String(o.page), points: o.points == null ? "none" : fmt.number(o.points) });
  const id = `occ-${o.exerciseId}`;
  return (
    <li className="border-t border-line">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={onToggle}
        className="flex min-h-11 w-full items-center justify-between gap-3 rounded-xs text-left text-[0.9375rem] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-hi"
      >
        <span className={cn("min-w-0 font-medium [overflow-wrap:anywhere]", o.mine && "text-accent-hi")}>
          {o.title}
          {o.teachers.length > 0 && <span className="font-normal text-ink-3">{`, ${list.format(o.teachers)}`}</span>}
        </span>
        <span className="flex shrink-0 items-center gap-2 whitespace-nowrap text-[0.8125rem] text-ink-3">
          {meta}
          <ChevronDown className={cn("size-4 transition-transform duration-quick ease-out motion-reduce:transition-none", open && "rotate-180")} strokeWidth={1.75} aria-hidden="true" />
        </span>
      </button>
      {open && (
        <div id={id} className="grid gap-3 pb-4 pt-0.5">
          {o.masked ? (
            <p className="text-[0.875rem] text-ink-3">{t("masked")}</p>
          ) : o.statement ? (
            <p className="rounded-sm bg-sheet px-4 py-3 text-[0.9375rem] leading-[1.55] text-sheet-ink [overflow-wrap:anywhere]" lang={language}>
              <MathText text={o.statement} />
            </p>
          ) : (
            <p className="text-[0.875rem] text-ink-3">{t("noStatement")}</p>
          )}
          {o.repeatedIn.length > 0 && <p className="text-[0.875rem] text-accent-hi">{t("repeatedIn", { list: list.format(o.repeatedIn.map((p) => placeText(t, p))) })}</p>}
          {!o.masked && (
            <div className="flex flex-wrap items-center gap-2">
              {o.pdf && (
                <FileLink href={o.pdf.href}>
                  {o.pdf.onComputer
                    ? o.pdf.page != null ? t("openLocal", { page: o.pdf.page }) : t("openLocalNoPage")
                    : o.pdf.page != null ? t("openPdf", { page: o.pdf.page }) : t("openPdfNoPage")}
                </FileLink>
              )}
              {o.solutionHref ? <FileLink href={o.solutionHref}>{t("solution")}</FileLink> : <span className="text-[0.8125rem] text-ink-3">{t("noSolution")}</span>}
            </div>
          )}
          {o.pdf?.onComputer && <p className="text-[0.8125rem] text-ink-3">{t("onComputer")}</p>}
        </div>
      )}
    </li>
  );
}

/**
 * Le panneau de détail d'un type : ce qu'il pèse (mêmes phrases que « À travailler d'abord »), M'entraîner
 * pré-rempli sur le type, chaque épreuve où il tombe (dépliable : énoncé, PDF à la page, corrigé), les examens
 * blancs à part, les erreurs notées et les séries citées. Rien d'affiché pour une donnée absente.
 */
export function FallDetail({
  detail,
  falls,
  focus,
  titleId,
  onClose,
  language,
}: {
  detail: Detail;
  falls: WhatFalls;
  /** L'exercice cliqué (un rond, un exercice repris) : déplié à l'ouverture. */
  focus: number | null;
  titleId: string;
  /** Présent dans la feuille (petits écrans) : le bouton Fermer. */
  onClose?: () => void;
  language?: string;
}) {
  const t = useTranslations("falls");
  const first = focus ?? detail.occurrences[0]?.exerciseId ?? null;
  const [opened, setOpened] = useState<Set<number>>(() => new Set(first == null ? [] : [first]));
  const toggle = (id: number) => setOpened((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const list = (items: DetailOccurrence[]) => (
    <ul className="grid">
      {items.map((o) => <Occurrence key={o.exerciseId} o={o} open={opened.has(o.exerciseId)} onToggle={() => toggle(o.exerciseId)} language={language} />)}
    </ul>
  );
  return (
    <div className="grid gap-5">
      <div className="flex items-start justify-between gap-3">
        <h2 id={titleId} className="text-[1.375rem] font-semibold leading-[1.2] [overflow-wrap:anywhere] [text-wrap:balance]" lang={language}>{detail.type.label}</h2>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label={t("close")}
            className="-mr-2 -mt-1.5 grid size-11 shrink-0 place-items-center rounded-shell text-ink-3 transition-colors duration-quick hover:bg-card hover:text-ink-1 focus-visible:outline-2 focus-visible:outline-accent-hi"
          >
            <X className="size-5" strokeWidth={1.75} aria-hidden="true" />
          </button>
        )}
      </div>
      <p className="text-[0.9375rem] leading-[1.5] text-ink-2"><FallWhy type={detail.type} falls={falls} /></p>
      <Button variant="primary" href={detail.trainHref}>{t("trainType")}</Button>
      <section className="grid gap-1.5" aria-label={t("inExams")}>
        <h3 className="text-[0.8125rem] font-medium text-ink-3">{t("inExams")}</h3>
        {list(detail.occurrences)}
      </section>
      {detail.mocks.length > 0 && (
        <section className="grid gap-1.5" aria-label={t("inMocks")}>
          <h3 className="text-[0.8125rem] font-medium text-ink-3">{t("inMocks")}</h3>
          {list(detail.mocks)}
        </section>
      )}
      {detail.errors.length > 0 && (
        <section className="grid gap-1.5" aria-label={t("errorsTitle")}>
          <h3 className="text-[0.8125rem] font-medium text-ink-3">{t("errorsTitle")}</h3>
          <ul className="grid gap-1.5">
            {detail.errors.map((e) => <li key={e} className="text-[0.9375rem] leading-[1.45] text-warning">{e}</li>)}
          </ul>
        </section>
      )}
      {detail.series.length > 0 && (
        <section className="grid gap-2 border-t border-line pt-4" aria-label={t("seriesTitle")}>
          <h3 className="text-[0.8125rem] font-medium text-ink-3">{t("seriesTitle")}</h3>
          <div className="flex flex-wrap gap-2">
            {detail.series.map((s) => <FileLink key={s.href} href={s.href}>{s.title}</FileLink>)}
          </div>
        </section>
      )}
    </div>
  );
}
