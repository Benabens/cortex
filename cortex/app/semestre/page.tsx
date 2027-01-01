import type { Metadata } from "next";
import Link from "next/link";
import { headers } from "next/headers";
import { CalendarRange, Lock, Plug, Plus } from "lucide-react";
import { OWNER_USER } from "@/db/context";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { PageHeader } from "@/components/ui/PageHeader";
import { EmptyState, Panel, SectionHeader } from "@/components/ui/primitives";
import { MethodPaywall } from "@/components/method/MethodPaywall";
import { ensureCoursesLoaded } from "@/lib/courses";
import { fmt } from "@/lib/i18n/format";
import { getLocale, getT } from "@/lib/i18n/server";
import { methodAccess } from "@/lib/method/access";
import { lifetimeOfferPriceNow } from "@/lib/method/offer";
import { localFolderEnabled } from "@/lib/method/local-reads";
import { LocalSemester } from "@/components/method/LocalSemester";
import { needsOnboarding, nextAction, semesterOverview, type CourseOverview, type Risk } from "@/lib/method/overview";
import { cn } from "@/lib/ux/cn";
import { readableName } from "@/lib/ux/file-name";
import type { Tone } from "@/lib/ux/labels";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT("semester");
  return { title: t("metaTitle") };
}

// Seul un vrai risque prend une couleur : « faible » et « inconnu » restent neutres.
const RISK_TONE: Record<Risk, Tone> = { high: "danger", medium: "warning", low: "neutral", unknown: "neutral" };
const PAGE = "flex min-w-0 flex-col gap-6";
/** Valeur chiffrée ou datée d'une matière (date, durée, compte) : chasse fixe, chiffres alignés. */
const DATA = "font-data tabular text-[0.8rem]";
/** Case d'une mesure : une valeur en mots (« aucune feuille », « à jour ») reste dans la police de l'interface. */
const MEASURE = "text-[0.8125rem] leading-[1.5]";
const data = (value: React.ReactNode) => <span className={DATA}>{value}</span>;
type T = Awaited<ReturnType<typeof getT<"semester">>>;

const nameOf = (c: CourseOverview) => (c.course.code && c.course.code !== c.course.name ? `${c.course.code} · ${c.course.name}` : c.course.name);
const rowKey = (c: CourseOverview, i: number) => `${c.course.cortex_id ?? c.course.profile_id}-${i}`;
const folderHref = (c: CourseOverview) => (c.course.cortex_id ? `/cours/dossier?course=${encodeURIComponent(c.course.cortex_id)}` : null);
/** La page série (décision du 16/12) : la série proposée, ou sans série la première pas finie du cours. */
const sheetHref = (c: CourseOverview, sheet?: number) => (c.course.cortex_id && c.sheets?.total
  ? `/semestre/serie?course=${encodeURIComponent(c.course.cortex_id)}${sheet ? `&sheet=${sheet}` : ""}`
  : null);
/** Lien vers la série que l'action du jour propose (next_sheet, continue_sheet), sinon null. */
const actionSheetHref = (c: CourseOverview) => {
  const a = nextAction(c);
  return a.kind === "next_sheet" || a.kind === "continue_sheet" ? sheetHref(c, a.sheet.id) : null;
};

/** Le titre d'une série tel qu'on le lit (« CS-433_Problem_set_8.md » → « Problem set 8 ») : le nom exact reste sur sa page. */
const sheetTitle = (c: CourseOverview, title: string) => readableName(title, { courseCode: c.course.code });

function actionText(c: CourseOverview, t: T): string {
  const a = nextAction(c);
  switch (a.kind) {
    case "exam_soon": return t("action.exam_soon", { days: a.days });
    case "next_sheet": return t("action.next_sheet", { title: sheetTitle(c, a.sheet.title), n: a.exercise });
    case "continue_sheet": return t("action.continue_sheet", { title: sheetTitle(c, a.sheet.title), n: a.exercise, done: a.done, skipped: a.skipped, total: a.total });
    case "redo_missed": return t("action.redo_missed", { n: a.missed });
    case "past_exams": return a.exam ? t("action.past_exams_named", { title: sheetTitle(c, a.exam.title) }) : t("action.past_exams");
    default: return t(`action.${a.kind}`);
  }
}

/** Le pourquoi de l'annale proposée (un choix ou la proposition du modèle), quand l'action du jour en nomme une. */
const examWhy = (c: CourseOverview, locale: string) => {
  const a = nextAction(c);
  return a.kind === "past_exams" && a.exam ? c.sheets?.past_exams?.why?.[locale === "fr" ? "fr" : "en"] ?? null : null;
};

/** Le point du semestre (B25) : la sortie de semesterOverview (B18), toutes matières, sans modèle. */
export default async function SemestrePage() {
  const t = await getT("semester");
  const locale = await getLocale();
  const userId = (await headers()).get("x-cortex-user") || OWNER_USER;
  const access = await methodAccess(userId);
  const header = <PageHeader title={t("title")} description={t("description")} />;

  if (!access.allowed) {
    const tm = (await getT("method")) as unknown as (key: string, values?: Record<string, string | number>) => string;
    const lifetime = await lifetimeOfferPriceNow();
    const price = lifetime ? fmt(locale).price(lifetime.amount, lifetime.currency) : null;
    return (
      <div className={PAGE}>
        {header}
        {price ? (
          <section aria-labelledby="plan-lock-title" className="grid max-w-[40rem] justify-items-start gap-3 rounded-sm border border-line-strong bg-surface-1 p-6 sm:p-7">
            <span className="grid size-9 place-items-center rounded-xs bg-card-active text-ink-1">
              <Lock className="size-4" strokeWidth={1.75} aria-hidden="true" />
            </span>
            <h2 id="plan-lock-title" className="font-display text-[1.25rem] font-medium leading-[1.25] text-ink-1">{t("planTitleOffer")}</h2>
            <p className="max-w-[36rem] text-[0.875rem] leading-[1.55] text-ink-2">{t("planBody")}</p>
            <MethodPaywall t={(key, values) => tm(`paywall.${key}`, values)} price={price} />
          </section>
        ) : (
          <EmptyState Icon={Lock} titleAs="h2" title={t("planTitle")} hint={t("planBody")}>
            <Button variant="primary" href="/compte">{t("planCta")}</Button>
          </EmptyState>
        )}
      </div>
    );
  }

  await ensureCoursesLoaded();
  const o = await semesterOverview(userId);
  const f = fmt(locale);
  const facts = [
    o.semester_week != null ? t("week", { n: o.semester_week }) : null,
    o.weekly_hours != null ? t("weeklyHours", { n: o.weekly_hours }) : null,
  ].filter(Boolean);
  const rhythm = o.rhythm ? t("rhythm", { rhythm: o.rhythm }) : null;

  if (!o.courses.length) {
    return (
      <div className={PAGE}>
        {header}
        <EmptyState Icon={CalendarRange} title={t("emptyTitle")} hint={t("emptyBody")}>
          <Button variant="primary" href="/cours/nouveau"><Plus className="size-4" strokeWidth={1.75} aria-hidden="true" />{t("addCourse")}</Button>
          <Button variant="secondary" href="/compte/assistants"><Plug className="size-4" strokeWidth={1.75} aria-hidden="true" />{t("connect")}</Button>
        </EmptyState>
      </div>
    );
  }

  const today = o.courses.slice(0, 3);
  // Une durée nulle s'écrit en mots (« aujourd'hui », « à jour ») : elle quitte la chasse fixe.
  const span = (n: number, text: string) => (n > 0 ? data(text) : text);
  const exam = (c: CourseOverview) => (c.exam.date
    ? <>{data(f.date(c.exam.date))}<span className="block text-ink-3">{span(c.exam.days_left ?? 0, t("inDays", { n: c.exam.days_left ?? 0 }))}</span></>
    : <span className="text-ink-3">{t("noDate")}</span>);
  const sheetsText = (c: CourseOverview) => (!c.sheets ? t("notOnCortex") : !c.sheets.total ? t("noSheets")
    : data(`${t("sheetsWorked", { worked: c.sheets.worked, total: c.sheets.total })}${c.sheets.missed_exercises ? ` · ${t("missed", { n: c.sheets.missed_exercises })}` : ""}`));
  /** Le compte des feuilles mène à la page série du cours quand il y en a une. */
  const sheets = (c: CourseOverview) => {
    const href = sheetHref(c);
    return href
      ? <Link href={href} className="underline-offset-4 hover:underline" aria-label={t("sheetsOf", { name: nameOf(c) })}>{sheetsText(c)}</Link>
      : sheetsText(c);
  };
  const last = (c: CourseOverview) => (c.last_exercise ? span(c.last_exercise.days_ago, t("daysAgo", { n: c.last_exercise.days_ago })) : t("none"));
  const behind = (c: CourseOverview) => (c.weeks.behind != null ? span(c.weeks.behind, t("weeksBehind", { n: c.weeks.behind }))
    : c.parts?.behind != null ? span(c.parts.behind, t("partsBehind", { n: c.parts.behind })) : t("none"));
  const hours = (c: CourseOverview) => (c.hours_needed != null ? data(t("hoursValue", { n: c.hours_needed })) : t("none"));
  const yieldOf = (c: CourseOverview) => (c.points_per_hour != null ? data(f.number(c.points_per_hour)) : t("none"));
  /** Les six mesures d'une matière, dans l'ordre des colonnes du tableau. */
  const measures = (c: CourseOverview): Array<[string, React.ReactNode]> => [
    [t("exam"), exam(c)], [t("sheets"), sheets(c)], [t("lastExercise"), last(c)],
    [t("behind"), behind(c)], [t("hours"), hours(c)], [t("pointsPerHour"), yieldOf(c)],
  ];
  /** Le sigle en chasse fixe puis le nom ; un lien vers le dossier quand la matière est sur Cortex. `block` : cible de 40 px (liste du téléphone). */
  const CourseName = ({ c, block = false }: { c: CourseOverview; block?: boolean }) => {
    const href = folderHref(c);
    const code = c.course.code && c.course.code !== c.course.name ? c.course.code : null;
    const label = <>{code && <><span className="font-data text-[0.8rem] font-normal text-ink-3">{code}</span>{" "}</>}{c.course.name}</>;
    const shape = cn("font-medium text-ink-1", block && "inline-flex min-h-10 flex-wrap items-center gap-x-1.5");
    return href
      ? <Link href={href} className={cn(shape, "underline-offset-4 hover:underline")} aria-label={t("openFolder", { name: nameOf(c) })}>{label}</Link>
      : <span className={shape}>{label}</span>;
  };
  const RiskBadge = ({ c, named = false }: { c: CourseOverview; named?: boolean }) => (
    <Badge size="xs" tone={RISK_TONE[c.risk]}>{named && <span className="sr-only">{t("risk")}{t("sep")}</span>}{t(`riskLabel.${c.risk}`)}</Badge>
  );

  return (
    <div className={PAGE}>
      <div className="grid gap-2">
        {header}
        {(facts.length > 0 || rhythm) && (
          <p className="flex max-w-[46rem] flex-wrap items-baseline gap-x-3 gap-y-1 text-[0.8125rem] leading-[1.45] text-ink-3">
            {facts.length > 0 && <span className="text-ink-2">{facts.join(" · ")}</span>}
            {rhythm && <span>{rhythm}</span>}
          </p>
        )}
      </div>

      {/* Dossier de l'ordinateur connecté (local-first) : plan du jour et avancement, lus dans le navigateur. */}
      {localFolderEnabled() && <LocalSemester />}

      {/* Quoi faire aujourd'hui : le seul bloc en carte de la page, les trois premières matières du plan. */}
      <section aria-label={t("todayTitle")}>
        <Panel className="p-4 sm:p-5">
          <SectionHeader title={t("todayTitle")} />
          {/* Sans aucune date d'examen : rien à ordonner, l'onboarding d'abord (même règle que get_semester_overview). */}
          {needsOnboarding(o.courses) ? <p className="max-w-[46rem] text-[0.875rem] leading-relaxed text-ink-2">{t("onboarding")}</p> : (
          <ol>
            {today.map((c, i) => {
              const href = actionSheetHref(c);
              return (
                <li key={rowKey(c, i)} className="grid grid-cols-[1.25rem_minmax(0,1fr)] items-baseline gap-x-2 border-t border-line py-2.5 text-[0.875rem] leading-normal first:border-t-0 first:pt-0 last:pb-0">
                  <span className={cn(DATA, "text-accent-hi")} aria-hidden="true">{i + 1}</span>
                  <p className="min-w-0 text-ink-2">
                    <CourseName c={c} />{t("sep")}{actionText(c, t)}{examWhy(c, locale) && ` ${examWhy(c, locale)}`}
                    {href && <>{" "}<Link href={href} className="whitespace-nowrap text-ink-1 underline underline-offset-4">{t("openSheet")}</Link></>}
                  </p>
                </li>
              );
            })}
          </ol>
          )}
        </Panel>
      </section>

      <section aria-label={t("coursesTitle")}>
        <SectionHeader title={t("coursesTitle")} />

        {/* Dès 1280 px : un tableau à filets ; en dessous : une matière par bloc, mêmes données. */}
        <table className="hidden w-full border-collapse text-left xl:table">
          <thead>
            <tr className="text-[0.75rem] text-ink-3">
              {[t("course"), t("exam"), t("sheets"), t("lastExercise"), t("behind"), t("hours"), t("pointsPerHour"), t("risk")].map((h) => <th key={h} scope="col" className="px-3 pb-2 font-medium first:pl-2 last:pr-2">{h}</th>)}
            </tr>
          </thead>
          <tbody className="text-ink-2">
            {o.courses.map((c, i) => (
              // Deux polices dans la ligne : les cases s'alignent sur leur première ligne de base.
              <tr key={rowKey(c, i)} className="border-t border-line align-baseline">
                <th scope="row" className="py-2.5 pl-2 pr-3 text-[0.875rem] font-normal leading-normal"><CourseName c={c} /></th>
                {measures(c).map(([label, value]) => <td key={label} className={cn(MEASURE, "px-3 py-2.5")}>{value}</td>)}
                <td className="py-2.5 pl-3 pr-2"><RiskBadge c={c} /></td>
              </tr>
            ))}
          </tbody>
        </table>

        <ul className="border-t border-line xl:hidden">
          {o.courses.map((c, i) => (
            <li key={rowKey(c, i)} className="flex flex-col gap-1.5 border-b border-line pb-3.5 pt-1.5 text-[0.875rem]">
              <div className="flex items-center justify-between gap-3">
                <CourseName c={c} block />
                <RiskBadge c={c} named />
              </div>
              <dl className="grid grid-cols-2 gap-x-4 gap-y-2.5 sm:grid-cols-3">
                {measures(c).map(([label, value]) => (
                  <div key={label} className="min-w-0">
                    <dt className="text-[0.75rem] leading-[1.4] text-ink-3">{label}</dt>
                    <dd className={cn(MEASURE, "mt-0.5 text-ink-2")}>{value}</dd>
                  </div>
                ))}
              </dl>
            </li>
          ))}
        </ul>
        {/* Le calcul se lit à la demande : replié, il ne pèse plus sur le tableau (retour de Ben, 16/12). */}
        <details className="group mt-4 max-w-[46rem]">
          <summary className="lnk inline-flex w-fit cursor-pointer list-none items-center text-[0.8125rem] pointer-coarse:min-h-11 [&::-webkit-details-marker]:hidden">
            {t("rulesToggle")}
          </summary>
          <p className="mt-2 text-[0.8125rem] leading-relaxed text-ink-2">{t("rules", { h: o.rules.hours_per_sheet })}</p>
        </details>
      </section>
    </div>
  );
}
