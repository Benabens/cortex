"use client";

import { Suspense, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ArrowLeft, ListChecks } from "lucide-react";
import { useTranslations } from "use-intl/react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { LoadError } from "@/components/ui/LoadError";
import { MathText } from "@/components/ui/MathText";
import { PageHeader } from "@/components/ui/PageHeader";
import { Panel } from "@/components/ui/primitives";
import { apiPost, useApi, useCourse, type ApiError } from "@/lib/ux/api";
import { cn } from "@/lib/ux/cn";
import type { Tone } from "@/lib/ux/labels";

type Status = "todo" | "attempted" | "skipped";
type SheetData = {
  method: { allowed: boolean };
  sheets: Array<{ id: number; title: string; finished: boolean }>;
  sheet: { id: number; title: string } | null;
  exercises: Array<{ n: number; label: string; status: Status }>;
};

const TONE: Record<Status, Tone> = { todo: "neutral", attempted: "success", skipped: "warning" };

/**
 * UNE SÉRIE ET SES EXERCICES (décision de Ben du 16/12) : l'état de chacun (à faire, tenté, sauté) et le geste
 * « sauter » — un bonus ou un faux titre « Exercice N » ne bloque plus la série, sans jamais compter comme fait.
 * Même règle que l'outil MCP skip_exercise et le plan du jour (lib/method/exercises).
 */
export default function SeriePage() {
  return (
    <Suspense fallback={null}>
      <Serie />
    </Suspense>
  );
}

function Serie() {
  const t = useTranslations("sheet");
  const params = useSearchParams();
  const { courseId, ready, setCourseId } = useCourse();
  // Le lien de la page Semestre porte son cours : il le choisit une fois, le sélecteur de cours garde la main ensuite.
  const wantedCourse = params.get("course");
  const applied = useRef(false);
  useEffect(() => {
    if (!ready || applied.current) return;
    applied.current = true;
    if (wantedCourse && wantedCourse !== courseId) setCourseId(wantedCourse);
  }, [ready, wantedCourse, courseId, setCourseId]);

  const fromUrl = params.get("sheet");
  const [picked, setPicked] = useState<number | null>(null);
  const sheetId = picked ?? (fromUrl && /^\d+$/.test(fromUrl) ? Number(fromUrl) : null);
  const { data, loading, error, refetch } = useApi<SheetData>(`/api/exercises/sheet${sheetId ? `?sheet=${sheetId}` : ""}`);
  const [pending, setPending] = useState<number | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  async function toggle(n: number, skip: boolean) {
    if (!data?.sheet || !courseId) return;
    setPending(n);
    setFailure(null);
    try {
      await apiPost("/api/exercises/skip", courseId, { sheet: data.sheet.id, exercise: n, skip }, (status) => t("httpError", { status }));
      refetch();
    } catch (e) {
      setFailure((e as ApiError).message || t("skipFailed"));
    } finally {
      setPending(null);
    }
  }

  const header = (
    <PageHeader title={data?.sheet?.title ?? t("title")} description={t("description")}>
      <Button size="sm" variant="ghost" href="/semestre">
        <ArrowLeft className="size-3.5" strokeWidth={2.25} aria-hidden="true" />
        {t("back")}
      </Button>
    </PageHeader>
  );

  if (ready && !courseId) {
    return (
      <div className="flex flex-col gap-8">
        {header}
        <Panel className="flex flex-col items-start gap-3 p-6 sm:p-8">
          <p className="max-w-xl text-[0.92rem] text-ink-2">{t("noCourse")}</p>
          <Button variant="primary" href="/cours/nouveau">{t("addCourse")}</Button>
        </Panel>
      </div>
    );
  }

  const count = (s: Status) => data?.exercises.filter((e) => e.status === s).length ?? 0;

  return (
    <div className="flex flex-col gap-8">
      {header}
      {loading && !data ? (
        <div className="grid gap-5 md:grid-cols-[14rem_minmax(0,1fr)]" aria-busy="true" aria-label={t("loading")}>
          <div className="hidden flex-col gap-2 md:flex">{[0, 1, 2, 3].map((i) => <div key={i} className="skeleton h-9 rounded-lg" />)}</div>
          <div className="d2-card flex flex-col gap-3 p-6">{[0, 1, 2].map((i) => <div key={i} className="skeleton h-10 w-full" />)}</div>
        </div>
      ) : error || !data ? (
        <LoadError title={t("loadFailed")} hint={t("loadHint")} onRetry={refetch} />
      ) : !data.sheets.length || !data.sheet ? (
        <Panel className="flex flex-col items-start gap-3 p-6 sm:p-8">
          <ListChecks className="size-6 text-ink-3" strokeWidth={2} aria-hidden="true" />
          <h2 className="text-lg font-semibold text-ink-1">{t("emptyTitle")}</h2>
          <p className="max-w-xl text-[0.92rem] leading-relaxed text-ink-2">{t("emptyBody")}</p>
        </Panel>
      ) : (
        <div className="grid items-start gap-5 md:grid-cols-[14rem_minmax(0,1fr)]">
          <label className="md:hidden">
            <span className="sr-only">{t("pick")}</span>
            <select
              value={data.sheet.id}
              onChange={(e) => setPicked(Number(e.target.value))}
              className="h-11 w-full rounded-lg border border-line-strong bg-surface-2 px-3 text-[0.92rem] text-ink-1"
            >
              {data.sheets.map((s) => <option key={s.id} value={s.id}>{s.finished ? t("optionFinished", { title: s.title }) : s.title}</option>)}
            </select>
          </label>
          <nav aria-label={t("listLabel")} className="hidden flex-col gap-1 md:flex">
            {data.sheets.map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => setPicked(s.id)}
                aria-current={s.id === data.sheet?.id ? "page" : undefined}
                className={cn(
                  "flex min-h-9 items-center justify-between gap-2 rounded-lg px-3 py-1.5 text-left text-[0.88rem] transition-colors",
                  s.id === data.sheet?.id ? "bg-surface-2 text-ink-1" : "text-ink-2 hover:bg-surface-2/60 hover:text-ink-1",
                )}
              >
                <span className="min-w-0 truncate">{s.title}</span>
                {s.finished && <Badge size="xs" tone="success">{t("finished")}</Badge>}
              </button>
            ))}
          </nav>

          <section className="d2-card min-w-0 p-5 sm:p-6" aria-labelledby="sheet-title" aria-busy={loading}>
            <header className="flex flex-col gap-1 border-b border-line pb-4">
              <h2 id="sheet-title" className="text-lg font-semibold text-ink-1">{data.sheet.title}</h2>
              <p className="text-[0.85rem] text-ink-3">
                {t("summary", { attempted: count("attempted"), skipped: count("skipped"), todo: count("todo") })}
              </p>
              <p className="max-w-2xl text-[0.8rem] leading-relaxed text-ink-3">{data.method.allowed ? t("skipHint") : t("proHint")}</p>
            </header>
            {failure && <p role="alert" className="mt-4 text-[0.85rem] text-danger-hi">{failure}</p>}
            <ul className="mt-2 divide-y divide-line">
              {data.exercises.map((e) => (
                <li key={e.n} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3">
                  <div className="flex min-w-0 items-baseline gap-3">
                    <span className="font-mono text-[0.8rem] tabular-nums text-ink-4" aria-hidden="true">{e.n}</span>
                    <span className={cn("min-w-0 text-[0.92rem]", e.status === "skipped" ? "text-ink-3" : "text-ink-1")}><MathText text={e.label} /></span>
                  </div>
                  <div className="flex items-center gap-3">
                    <Badge size="xs" tone={TONE[e.status]}>{t(`status.${e.status}`)}</Badge>
                    {data.method.allowed && e.status !== "attempted" && (
                      <Button
                        size="sm"
                        variant={e.status === "skipped" ? "secondary" : "ghost"}
                        loading={pending === e.n}
                        disabled={pending !== null}
                        onClick={() => toggle(e.n, e.status !== "skipped")}
                        aria-label={t(e.status === "skipped" ? "unskipAria" : "skipAria", { n: e.n })}
                      >
                        {t(e.status === "skipped" ? "unskip" : "skip")}
                      </Button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
            {!data.method.allowed && (
              <div className="mt-4"><Button size="sm" variant="secondary" href="/compte">{t("proCta")}</Button></div>
            )}
          </section>
        </div>
      )}
      <p className="text-[0.8rem] text-ink-3">
        <Link href="/semestre" className="underline-offset-4 hover:underline">{t("backLong")}</Link>
      </p>
    </div>
  );
}
