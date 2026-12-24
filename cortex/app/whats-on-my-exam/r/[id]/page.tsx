import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ArrowRight, Check } from "lucide-react";
import { contactEmail } from "@/lib/contact";
import { freeToolEnabled } from "@/lib/exam-topics/config";
import type { ExamTopic, ExamTopicsResult } from "@/lib/exam-topics/result";
import { getRun } from "@/lib/exam-topics/runs";
import { getLocale, getT } from "@/lib/i18n/server";
import { DEFAULT_LANDING_URL, landingOrigin } from "@/lib/legal";
import { publicOrigin } from "@/lib/public-url";
import { NOINDEX } from "@/lib/seo";
import { ArrivalLead, ArrivalTitle } from "@/components/arrivee/ArrivalFrame";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { ToolFrame } from "../../ToolFrame";
import { CopyLink } from "./CopyLink";
import { RunPoller } from "./RunPoller";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

/** Résultat partageable : jamais indexé (le lien circule, la page ne se cherche pas). */
export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const t = await getT("examTopics");
  const run = await getRun((await params).id);
  const subject = run?.status === "done" ? run.result.subject : null;
  const title = subject ? t("resultMetaTitle", { subject }) : t("resultMetaTitleNoSubject");
  const origin = publicOrigin();
  return {
    ...NOINDEX,
    title,
    description: t("resultMetaDescription"),
    metadataBase: origin ? new URL(origin) : undefined,
    // i18n-allow: nom de marque
    openGraph: { type: "article", siteName: "Cortex", title, description: t("resultMetaDescription") },
    twitter: { card: "summary", title, description: t("resultMetaDescription") },
  };
}

export default async function ExamTopicsResultPage({ params }: Params) {
  const { id } = await params;
  if (!freeToolEnabled()) notFound();
  const run = await getRun(id);
  if (!run) notFound();
  const t = await getT("examTopics");
  const locale = await getLocale();
  return (
    <ToolFrame locale={locale} home={landingOrigin() ?? DEFAULT_LANDING_URL}>
      {run.status === "running" && (
        <section aria-live="polite" className={STATE}>
          <RunPoller id={id} />
          <ArrivalTitle size="title" className="mt-6">{t("runningTitle")}</ArrivalTitle>
          <ArrivalLead>{t("runningBody")}</ArrivalLead>
        </section>
      )}
      {run.status === "failed" && <Failure code={run.error} t={t} />}
      {run.status === "done" && <Result result={run.result} t={t} locale={locale} />}
    </ToolFrame>
  );
}

type T = Awaited<ReturnType<typeof getT<"examTopics">>>;

/** Attente et échec : un titre et une phrase au milieu de la page, comme les autres impasses. */
const STATE = "flex flex-1 flex-col justify-center py-12";

const FAILURES = ["unreadable", "no_questions", "budget", "llm", "interrupted", "internal"] as const;

function Failure({ code, t }: { code: string; t: T }) {
  const c = (FAILURES as readonly string[]).includes(code) ? (code as (typeof FAILURES)[number]) : "internal";
  return (
    <section role="alert" className={STATE}>
      <ArrivalTitle size="title">{t(`failed_${c}`)}</ArrivalTitle>
      <ArrivalLead>{t(`failed_${c}_body`, { contact: contactEmail() })}</ArrivalLead>
      <div className="mt-7">
        <Button href="/whats-on-my-exam" variant="primary">{t("again")}</Button>
      </div>
    </section>
  );
}

function Result({ result, t, locale }: { result: ExamTopicsResult; t: T; locale: string }) {
  const top = Math.max(...result.topics.map((x) => x.sharePct), 1);
  const pct = (n: number) => n.toLocaleString(locale === "fr" ? "fr-FR" : "en-GB", { maximumFractionDigits: 1 });
  return (
    <>
      {/* Grand écran : le sujet et le partage restent en vue à gauche pendant qu'on lit le classement. */}
      <div className="grid gap-x-16 gap-y-10 pb-14 pt-10 lg:grid-cols-[minmax(0,23rem)_minmax(0,1fr)] lg:items-start lg:pt-16">
        <header className="min-w-0 lg:sticky lg:top-8">
          <ArrivalTitle size="title">{result.subject ? t("heading", { subject: result.subject }) : t("headingNoSubject")}</ArrivalTitle>
          <p className="mt-3 text-[1rem] leading-normal text-ink-2">{t("summary", { questions: result.questions, papers: result.papers })}</p>
          <div className="mt-6 flex flex-wrap items-center gap-x-5 gap-y-1">
            <CopyLink />
            <a href="/whats-on-my-exam" className="lnk inline-flex min-h-11 items-center rounded-xs text-[0.875rem]">
              {t("again")}
            </a>
          </div>
          <p className="mt-4 max-w-[30rem] text-[0.8125rem] leading-normal text-ink-3">{t("shareNote")}</p>
        </header>

        <div className="min-w-0">
          <ol className="flex flex-col">
            {result.topics.map((topic, i) => (
              <TopicRow key={`${i}-${topic.label}`} rank={i + 1} topic={topic} total={result.papers} widthPct={(topic.sharePct / top) * 100} t={t} pct={pct} />
            ))}
          </ol>
          <p className="mt-6 border-t border-line pt-4 text-[0.8125rem] leading-normal text-ink-3">{t("disclaimer")}</p>
        </div>
      </div>

      <section className="mb-16 grid gap-x-12 gap-y-7 rounded-sm border border-line bg-surface-1 p-6 sm:p-8 md:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)] md:items-center lg:mb-24">
        <div className="min-w-0">
          <h2 className="font-display text-[1.5rem] font-[460] leading-[1.15] tracking-[-0.015em] text-ink-1">{t("ctaTitle")}</h2>
          <p className="mt-2 max-w-[34rem] text-[0.9375rem] leading-normal text-ink-2">{t("ctaBody")}</p>
          <Button href="/login" variant="primary" size="lg" className="mt-6">
            {t("ctaButton")}
            <ArrowRight aria-hidden className="size-4" strokeWidth={2} />
          </Button>
        </div>
        <ul className="flex flex-col gap-3 text-[0.9375rem] leading-normal text-ink-1">
          {(["cta1", "cta2", "cta3"] as const).map((k) => (
            <li key={k} className="flex gap-3">
              <Check aria-hidden className="mt-[0.2em] size-4 shrink-0 text-accent-hi" strokeWidth={2} />
              <span>{t(k)}</span>
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}

function TopicRow({ rank, topic, total, widthPct, t, pct }: { rank: number; topic: ExamTopic; total: number; widthPct: number; t: T; pct: (n: number) => string }) {
  return (
    <li className="grid grid-cols-[1.75rem_minmax(0,1fr)] gap-x-3 border-t border-line py-6 first:border-t-0 first:pt-0">
      <span className="pt-[0.2rem] font-data text-[0.8125rem] tabular-nums text-ink-3">{rank}</span>
      <div className="min-w-0">
        <div className="flex flex-col gap-1 sm:flex-row sm:items-baseline sm:justify-between sm:gap-6">
          <h2 className="text-[1.0625rem] font-medium leading-snug text-ink-1">{topic.label}</h2>
          <p className="shrink-0 text-[0.875rem] tabular-nums text-ink-2">
            <span className="font-medium text-accent-hi">{t("share", { pct: pct(topic.sharePct) })}</span>
            {topic.pointsPct !== null && <span> · {t("points", { pct: pct(topic.pointsPct) })}</span>}
          </p>
        </div>
        {/* Part relative au sujet le plus fréquent : un trait sans piste de fond (une piste ferait lire « 100 % »). */}
        <div aria-hidden className="mt-3 h-1 rounded-[2px] bg-accent" style={{ width: `${Math.max(4, widthPct)}%` }} />
        <p className="mt-3 text-[0.8125rem] text-ink-3">
          {t("occurrences", { n: topic.occurrences })}
          {total > 1 && <> · {t("papers", { n: topic.papers, total })}</>}
        </p>
        {/* Téléphone : chaque libellé colle à sa valeur, un blanc sépare les paires. */}
        <dl className="mt-4 grid gap-x-6 gap-y-1 text-[0.875rem] leading-normal sm:grid-cols-[9.5rem_minmax(0,1fr)] sm:gap-y-2.5 [&>dt:not(:first-child)]:mt-2.5 sm:[&>dt:not(:first-child)]:mt-0">
          {topic.forms.length > 0 && (<>
            <dt className="text-ink-3">{t("forms")}</dt>
            <dd className="flex flex-wrap gap-1.5">
              {topic.forms.map((f) => (
                <Badge key={f} size="xs">{f}</Badge>
              ))}
            </dd>
          </>)}
          {topic.method && (<>
            <dt className="text-ink-3">{t("method")}</dt>
            <dd className="text-ink-2">{topic.method}</dd>
          </>)}
          {topic.example && (<>
            <dt className="text-ink-3">{t("example")}</dt>
            <dd className="text-ink-2">{topic.example}</dd>
          </>)}
          {topic.trap && (<>
            <dt className="text-ink-3">{t("trap")}</dt>
            <dd className="text-ink-2">{topic.trap}</dd>
          </>)}
        </dl>
      </div>
    </li>
  );
}
