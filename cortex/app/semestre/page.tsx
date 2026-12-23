import type { Metadata } from "next";
import Link from "next/link";
import { headers } from "next/headers";
import { CalendarRange, Plug, Plus } from "lucide-react";
import styles from "@/app/secondary.module.css";
import { OWNER_USER } from "@/db/context";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { MethodPaywall } from "@/components/method/MethodPaywall";
import { ensureCoursesLoaded } from "@/lib/courses";
import { fmt } from "@/lib/i18n/format";
import { getLocale, getT } from "@/lib/i18n/server";
import { methodAccess } from "@/lib/method/access";
import { lifetimeOfferPriceNow } from "@/lib/method/offer";
import { localFolderEnabled } from "@/lib/method/local-reads";
import { LocalSemester } from "@/components/method/LocalSemester";
import { needsOnboarding, nextAction, semesterOverview, type CourseOverview, type Risk } from "@/lib/method/overview";
import type { Tone } from "@/lib/ux/labels";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT("semester");
  return { title: t("metaTitle") };
}

const RISK_TONE: Record<Risk, Tone> = { high: "danger", medium: "warning", low: "success", unknown: "neutral" };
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

function actionText(c: CourseOverview, t: T): string {
  const a = nextAction(c);
  switch (a.kind) {
    case "exam_soon": return t("action.exam_soon", { days: a.days });
    case "next_sheet": return t("action.next_sheet", { title: a.sheet.title, n: a.exercise });
    case "continue_sheet": return t("action.continue_sheet", { title: a.sheet.title, n: a.exercise, done: a.done, skipped: a.skipped, total: a.total });
    case "redo_missed": return t("action.redo_missed", { n: a.missed });
    default: return t(`action.${a.kind}`);
  }
}

/** Le point du semestre (B25) : la sortie de semesterOverview (B18), toutes matières, sans modèle. */
export default async function SemestrePage() {
  const t = await getT("semester");
  const locale = await getLocale();
  const userId = (await headers()).get("x-cortex-user") || OWNER_USER;
  const access = await methodAccess(userId);
  const header = (
    <div>
      <h1 className="text-3xl font-semibold leading-tight tracking-tight sm:text-4xl">{t("title")}</h1>
      <p className="mt-2 max-w-2xl text-[0.95rem] text-ink-2">{t("description")}</p>
    </div>
  );

  if (!access.allowed) {
    const tm = (await getT("method")) as unknown as (key: string, values?: Record<string, string | number>) => string;
    const lifetime = await lifetimeOfferPriceNow();
    const price = lifetime ? fmt(locale).price(lifetime.amount, lifetime.currency) : null;
    return (
      <div className={styles.page}>
        {header}
        <section className="d2-card flex flex-col items-start gap-3 p-6 sm:p-8">
          <h2 className="text-lg font-semibold text-ink-1">{t(price ? "planTitleOffer" : "planTitle")}</h2>
          <p className="max-w-xl text-[0.92rem] text-ink-2">{t("planBody")}</p>
          {price ? <MethodPaywall t={(key, values) => tm(`paywall.${key}`, values)} price={price} />
            : <Button variant="secondary" href="/compte">{t("planCta")}</Button>}
        </section>
      </div>
    );
  }

  await ensureCoursesLoaded();
  const o = await semesterOverview(userId);
  const f = fmt(locale);
  const meta = [
    o.semester_week != null ? t("week", { n: o.semester_week }) : null,
    o.weekly_hours != null ? t("weeklyHours", { n: o.weekly_hours }) : null,
    o.rhythm ? t("rhythm", { rhythm: o.rhythm }) : null,
  ].filter(Boolean);

  if (!o.courses.length) {
    return (
      <div className={styles.page}>
        {header}
        <section className="d2-card flex flex-col items-start gap-3 p-6 sm:p-8">
          <CalendarRange className="size-6 text-ink-3" strokeWidth={2} aria-hidden="true" />
          <h2 className="text-lg font-semibold text-ink-1">{t("emptyTitle")}</h2>
          <p className="max-w-xl text-[0.92rem] text-ink-2">{t("emptyBody")}</p>
          <div className="flex flex-wrap gap-3">
            <Button variant="primary" href="/cours/nouveau"><Plus className="size-4" strokeWidth={2.25} aria-hidden="true" />{t("addCourse")}</Button>
            <Button variant="secondary" href="/compte/assistants"><Plug className="size-4" strokeWidth={2.25} aria-hidden="true" />{t("connect")}</Button>
          </div>
        </section>
      </div>
    );
  }

  const today = o.courses.slice(0, 3);
  const exam = (c: CourseOverview) => (c.exam.date
    ? <>{f.date(c.exam.date)}<span className="block text-[0.8rem] text-ink-3">{t("inDays", { n: c.exam.days_left ?? 0 })}</span></>
    : <span className="text-ink-3">{t("noDate")}</span>);
  const sheetsText = (c: CourseOverview) => (!c.sheets ? t("notOnCortex") : !c.sheets.total ? t("noSheets")
    : `${t("sheetsWorked", { worked: c.sheets.worked, total: c.sheets.total })}${c.sheets.missed_exercises ? ` · ${t("missed", { n: c.sheets.missed_exercises })}` : ""}`);
  const sheets = (c: CourseOverview) => {
    const href = sheetHref(c);
    return href
      ? <Link href={href} className="underline-offset-4 hover:underline" aria-label={t("sheetsOf", { name: nameOf(c) })}>{sheetsText(c)}</Link>
      : sheetsText(c);
  };
  const last = (c: CourseOverview) => (c.last_exercise ? t("daysAgo", { n: c.last_exercise.days_ago }) : t("none"));
  const behind = (c: CourseOverview) => (c.weeks.behind != null ? t("weeksBehind", { n: c.weeks.behind }) : t("none"));
  const hours = (c: CourseOverview) => (c.hours_needed != null ? t("hoursValue", { n: c.hours_needed }) : t("none"));
  const yieldOf = (c: CourseOverview) => (c.points_per_hour != null ? f.number(c.points_per_hour) : t("none"));
  const CourseName = ({ c }: { c: CourseOverview }) => {
    const href = folderHref(c);
    return href
      ? <Link href={href} className="font-medium text-ink-1 underline-offset-4 hover:underline" aria-label={t("openFolder", { name: nameOf(c) })}>{nameOf(c)}</Link>
      : <span className="font-medium text-ink-1">{nameOf(c)}</span>;
  };

  return (
    <div className={styles.page}>
      <div>
        {header}
        {meta.length > 0 && <p className="mt-3 text-[0.85rem] text-ink-3">{meta.join(" · ")}</p>}
      </div>

      {/* Dossier de l'ordinateur connecté (local-first) : plan du jour et avancement, lus dans le navigateur. */}
      {localFolderEnabled() && <LocalSemester />}

      <section className="d2-card p-5 sm:p-6" aria-labelledby="today-title">
        <h2 id="today-title" className="text-xl font-semibold text-ink-1">{t("todayTitle")}</h2>
        {/* Sans aucune date d'examen : rien à ordonner, l'onboarding d'abord (même règle que get_semester_overview). */}
        {needsOnboarding(o.courses) ? <p className="mt-4 max-w-2xl text-[0.95rem] leading-relaxed text-ink-2">{t("onboarding")}</p> : (
        <ol className="mt-4 flex flex-col gap-3">
          {today.map((c, i) => {
            const href = actionSheetHref(c);
            return (
              <li key={rowKey(c, i)} className="grid grid-cols-[1.75rem_minmax(0,1fr)] gap-x-2 text-[0.95rem] leading-relaxed">
                <span className="pt-px font-mono text-[0.85rem] text-ink-4" aria-hidden="true">{i + 1}.</span>
                <p className="min-w-0 text-ink-2">
                  <CourseName c={c} />{t("sep")}{actionText(c, t)}
                  {href && <>{" "}<Link href={href} className="whitespace-nowrap text-ink-1 underline underline-offset-4">{t("openSheet")}</Link></>}
                </p>
              </li>
            );
          })}
        </ol>
        )}
      </section>

      <section aria-labelledby="courses-title" className="flex flex-col gap-3">
        <h2 id="courses-title" className="text-xl font-semibold text-ink-1">{t("coursesTitle")}</h2>

        {/* Écran large : un tableau ; mobile : une ligne par matière, mêmes données. */}
        <div className="d2-card hidden overflow-x-auto md:block">
          <table className="w-full border-collapse text-left text-[0.88rem]">
            <thead className="text-[0.8rem] text-ink-3">
              <tr>
                {[t("course"), t("exam"), t("sheets"), t("lastExercise"), t("behind"), t("hours"), t("pointsPerHour"), t("risk")].map((h) => <th key={h} scope="col" className="px-4 py-3 font-medium">{h}</th>)}
              </tr>
            </thead>
            <tbody className="text-ink-2">
              {o.courses.map((c, i) => (
                <tr key={rowKey(c, i)} className="border-t border-line align-top">
                  <th scope="row" className="px-4 py-3 font-normal"><CourseName c={c} /></th>
                  <td className="whitespace-nowrap px-4 py-3">{exam(c)}</td>
                  <td className="px-4 py-3 tabular-nums">{sheets(c)}</td>
                  <td className="px-4 py-3">{last(c)}</td>
                  <td className="whitespace-nowrap px-4 py-3">{behind(c)}</td>
                  <td className="whitespace-nowrap px-4 py-3 tabular-nums">{hours(c)}</td>
                  <td className="whitespace-nowrap px-4 py-3 tabular-nums">{yieldOf(c)}</td>
                  <td className="px-4 py-3"><Badge size="xs" tone={RISK_TONE[c.risk]}>{t(`riskLabel.${c.risk}`)}</Badge></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <ul className="d2-card divide-y divide-line md:hidden">
          {o.courses.map((c, i) => (
            <li key={rowKey(c, i)} className="flex flex-col gap-2 p-4">
              <div className="flex items-start justify-between gap-3">
                <CourseName c={c} />
                <Badge size="xs" tone={RISK_TONE[c.risk]}>{t(`riskLabel.${c.risk}`)}</Badge>
              </div>
              <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-[0.85rem]">
                <dt className="text-ink-3">{t("exam")}</dt><dd className="text-ink-2">{exam(c)}</dd>
                <dt className="text-ink-3">{t("sheets")}</dt><dd className="text-ink-2">{sheets(c)}</dd>
                <dt className="text-ink-3">{t("lastExercise")}</dt><dd className="text-ink-2">{last(c)}</dd>
                <dt className="text-ink-3">{t("behind")}</dt><dd className="text-ink-2">{behind(c)}</dd>
                <dt className="text-ink-3">{t("hours")}</dt><dd className="text-ink-2">{hours(c)}</dd>
                <dt className="text-ink-3">{t("pointsPerHour")}</dt><dd className="text-ink-2">{yieldOf(c)}</dd>
              </dl>
            </li>
          ))}
        </ul>
        <p className="max-w-3xl text-[0.8rem] leading-relaxed text-ink-3">{t("rules", { h: o.rules.hours_per_sheet })}</p>
      </section>
    </div>
  );
}
