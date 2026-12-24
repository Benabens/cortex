"use client";

import { useId } from "react";
import { Check, ChevronRight, ListChecks } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { MathText } from "@/components/ui/MathText";
import { EmptyState, ProgressBar } from "@/components/ui/primitives";
import { DOC_LINK, DOC_LINK_PLAIN } from "@/components/exam/doc-link";
import { cn } from "@/lib/ux/cn";
import { useTranslations } from "use-intl/react";

/** Question d'annale, telle que la rend /api/revision. */
export type BankQuestion = { id: number; topic: string; lectureRank: number | null; statement: string; options: string | null; officialAnswer: string | null; sourceExam: string; examYear: number | null; examPage: number | null; examHref: string | null };
/** Question du parcours généré. */
export type PlanQuestion = { id: number; kind: "qcm" | "open"; topic: string; lectureRank: number | null; statement: string; options: string | null; correct: string | null; explanation: string | null; solution: string | null; verified: number | null; verifyMethod: string | null };
export type TopicShare = { topic: string; lectureRank: number | null; qcm: number; open: number };

/** Rang du cours (« L3 ») ; 99 ou rien = rang inconnu, donc rien à écrire. */
export function rankLabel(n: number | null): string | null {
  return n && n < 99 ? `L${n}` : null;
}

const RANK = "w-8 shrink-0 font-data text-[0.8rem] tabular text-ink-3";

/**
 * Part de chaque sujet dans les finals, dans l'ordre du cours : une ligne fine par sujet, la part
 * en barre bleue (une mesure, un des emplois du bleu) et en chiffres. Deux colonnes sur grand écran,
 * remplies de haut en bas pour garder l'ordre du cours à la lecture.
 */
export function Coverage({ topics, qcm, open, language }: { topics: TopicShare[]; qcm: number; open: number; language?: string }) {
  const t = useTranslations("revisionPage");
  const titleId = useId();
  const total = qcm + open;
  const showRank = topics.some((topic) => rankLabel(topic.lectureRank));
  return (
    <section aria-labelledby={titleId}>
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 border-b border-line pb-2">
        <h2 id={titleId} className="mr-auto text-[0.875rem] font-semibold leading-[1.3] text-ink-1">{t("coverage")}</h2>
        <p className="text-xs text-ink-3">{t("types", { qcm, open })}</p>
      </div>
      <ul className="xl:columns-2 xl:gap-x-10">
        {topics.map((topic) => {
          const pct = Math.round(((topic.qcm + topic.open) / Math.max(1, total)) * 100);
          return (
            <li key={topic.topic} className="flex break-inside-avoid items-center gap-3 border-b border-line px-2 py-2">
              {showRank && <span className={RANK}>{rankLabel(topic.lectureRank)}</span>}
              <div className="min-w-0 flex-1">
                <p className="truncate text-[0.875rem] font-medium text-ink-1" lang={language} title={topic.topic}>{topic.topic}</p>
                <p className="text-xs text-ink-3">{t("types", { qcm: topic.qcm, open: topic.open })}</p>
              </div>
              <span role="img" aria-label={t("percentLabel", { value: pct })} className="block w-16 shrink-0 sm:w-28">
                <ProgressBar value={pct / 100} thin />
              </span>
              <span className="w-11 shrink-0 text-right font-data text-[0.8rem] tabular text-ink-1">{t("percent", { value: pct })}</span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/**
 * Un sujet et ses questions, replié par défaut : toute la ligne est le bouton, le chevron tourne
 * à l'ouverture (l'état est aussi dit par `aria-expanded`). Replié, les questions ne sont pas rendues.
 */
export function TopicGroup({
  topic,
  rank,
  showRank,
  summary,
  open,
  onToggle,
  language,
  children,
}: {
  topic: string;
  rank: string | null;
  showRank: boolean;
  summary: string;
  open: boolean;
  onToggle: () => void;
  language?: string;
  children?: React.ReactNode;
}) {
  const panelId = useId();
  return (
    <li className="border-b border-line">
      <h3>
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={open}
          aria-controls={open ? panelId : undefined}
          className={
            "flex min-h-11 w-full items-center gap-3 px-2 py-2 text-left transition-colors duration-quick ease-out " +
            "hover:bg-card focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent-hi"
          }
        >
          <ChevronRight
            className={cn("size-4 shrink-0 text-ink-3 transition-transform duration-quick ease-out motion-reduce:transition-none", open && "rotate-90")}
            strokeWidth={1.75}
            aria-hidden="true"
          />
          {showRank && <span className={RANK}>{rank}</span>}
          <span className="min-w-0 flex-1 text-[0.875rem] font-medium text-ink-1" lang={language}>{topic}</span>
          <span className="shrink-0 whitespace-nowrap text-xs tabular-nums text-ink-3">{summary}</span>
        </button>
      </h3>
      {open && (
        <ul id={panelId} className="rise-in pb-1 pl-2 pr-2 sm:pl-9">
          {children}
        </ul>
      )}
    </li>
  );
}

const MARK =
  "inline-flex h-8 shrink-0 items-center gap-2 rounded-xs border px-2.5 text-[0.8125rem] font-medium " +
  "transition-[scale,background-color,border-color,color] duration-quick ease-out pointer-coarse:h-11 " +
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-hi " +
  "active:scale-[0.97] motion-reduce:active:scale-100";
// Faite : la coche réussie est un des emplois du bleu (trait clair, voile de l'aplat).
const MARK_ON = "border-[color-mix(in_oklch,var(--color-accent-hi)_55%,transparent)] bg-[color-mix(in_oklch,var(--color-accent)_14%,transparent)] text-ink-1";
const MARK_OFF = "border-line-strong text-ink-2 hover:bg-card hover:text-ink-1";

/** La coche « fait » d'une question : un bouton à deux états, gardé dans le navigateur par cours. */
function DoneMark({ done, onToggle }: { done: boolean; onToggle: () => void }) {
  const t = useTranslations("revisionPage");
  return (
    <button type="button" onClick={onToggle} aria-pressed={done} title={done ? t("doneTitle") : t("todoTitle")} className={cn(MARK, done ? MARK_ON : MARK_OFF)}>
      <span className={cn("grid size-3.5 place-items-center rounded-[3px] border", done ? "border-accent-hi text-accent-hi" : "border-ink-3")} aria-hidden="true">
        {done && <Check className="size-3" strokeWidth={3} />}
      </span>
      {done ? t("done") : t("todo")}
    </button>
  );
}

const ITEM = "border-t border-line py-3 first:border-t-0 first:pt-1.5";
const STATEMENT = "mt-2 max-w-[75ch] text-[0.875rem] leading-[1.55] [overflow-wrap:anywhere]";
const OPTIONS = "mt-1.5 max-w-[75ch] whitespace-pre-wrap text-[0.8125rem] leading-[1.55] text-ink-2 [font-family:inherit] [overflow-wrap:anywhere]";
const ANSWER = "mt-2.5 max-w-[75ch] rounded-sm bg-wash px-3 py-2 text-[0.8125rem] leading-[1.55] text-ink-1 [overflow-wrap:anywhere]";

function RevealButton({ onReveal }: { onReveal: () => void }) {
  const t = useTranslations("revisionPage");
  return <Button variant="secondary" size="sm" onClick={onReveal} className="mt-2.5">{t("reveal")}</Button>;
}

/** Une question d'annale : faite ou non, d'où elle vient, son PDF, puis la réponse officielle à la demande. */
export function BankItem({
  q,
  done,
  onToggleDone,
  revealed,
  onReveal,
  language,
}: {
  q: BankQuestion;
  done: boolean;
  onToggleDone: () => void;
  revealed: boolean;
  onReveal: () => void;
  language?: string;
}) {
  const t = useTranslations("revisionPage");
  return (
    <li className={ITEM}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <DoneMark done={done} onToggle={onToggleDone} />
        <span className="min-w-0 text-xs text-ink-3" lang={language}>{q.sourceExam?.replace(/_/g, " ").slice(0, 28)}{q.examYear ? ` ${q.examYear}` : ""}{q.examPage ? ` · p.${q.examPage}` : ""}</span>
        {q.examHref && <a className={cn(DOC_LINK, DOC_LINK_PLAIN, "ml-auto")} href={q.examHref} target="_blank" rel="noopener">{t("openPdf")}</a>}
      </div>
      <div className={cn(STATEMENT, done ? "text-ink-2" : "text-ink-1")} lang={language}><MathText text={q.statement} /></div>
      {q.options && <pre className={OPTIONS} lang={language}><MathText text={q.options} /></pre>}
      {q.officialAnswer && (
        revealed
          ? <div className={ANSWER}><strong className="font-semibold">{t("officialAnswer")}</strong> <span lang={language}><MathText text={q.officialAnswer} /></span></div>
          : <RevealButton onReveal={onReveal} />
      )}
    </li>
  );
}

/** Une question du parcours généré : son type, ce qu'on sait de sa réponse, puis la réponse ou le corrigé. */
export function PlanItem({
  q,
  done,
  onToggleDone,
  revealed,
  onReveal,
  language,
}: {
  q: PlanQuestion;
  done: boolean;
  onToggleDone: () => void;
  revealed: boolean;
  onReveal: () => void;
  language?: string;
}) {
  const t = useTranslations("revisionPage");
  return (
    <li className={ITEM}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-2">
        <DoneMark done={done} onToggle={onToggleDone} />
        <Badge size="xs">{q.kind === "qcm" ? t("qcmKind") : t("openKind")}</Badge>
        {/* Seule la preuve par le calcul est dite. Le label « vérifié (relecture) » de l'ancien écran
            est retiré, comme partout dans la refonte : `verified` reste dans la donnée, sans label. */}
        {q.verifyMethod === "deterministic" && <span title={t("provedTitle")} className="inline-flex"><Badge size="xs" tone="accent">{t("proved")}</Badge></span>}
      </div>
      <div className={cn(STATEMENT, done ? "text-ink-2" : "text-ink-1")} lang={language}><MathText text={q.statement} /></div>
      {q.options && <pre className={OPTIONS} lang={language}><MathText text={q.options} /></pre>}
      {revealed
        ? (
          <div className={cn(ANSWER, "whitespace-pre-line")}>
            {q.kind === "qcm"
              ? <><strong className="font-semibold">{t("answer")}</strong> <span lang={language}>{q.correct}. <MathText text={q.explanation} /></span></>
              : <><strong className="font-semibold">{t("solution")}</strong> <span lang={language}><MathText text={q.solution} /></span></>}
          </div>
        )
        : <RevealButton onReveal={onReveal} />}
    </li>
  );
}

/**
 * Onglet d'annales sans question : un cours à questions ouvertes n'a pas de QCM (c'est l'onglet par
 * défaut), et inversement. On dit pourquoi, et on mène à l'onglet qui en a.
 */
export function EmptyTab({ tab, onGo }: { tab: "qcm" | "open"; onGo: () => void }) {
  const t = useTranslations("revisionPage");
  return (
    <EmptyState Icon={ListChecks} className="mt-4" title={t(tab === "qcm" ? "qcmEmptyTitle" : "openEmptyTitle")} hint={t(tab === "qcm" ? "qcmEmptyHint" : "openEmptyHint")}>
      <Button variant="secondary" size="sm" onClick={onGo}>{t(tab === "qcm" ? "goToOpen" : "goToQcm")}</Button>
    </EmptyState>
  );
}
