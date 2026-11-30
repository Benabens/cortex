"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Check, ChevronRight, X } from "lucide-react";
import { useTranslations } from "use-intl/react";
import { cn } from "@/lib/ux/cn";

type Steps = { connected: boolean; course: boolean; annales: boolean; mockExam: boolean };
type StepKey = keyof Steps;

const ROWS: Array<{ key: StepKey; href: string }> = [
  { key: "connected", href: "/compte/assistants" },
  { key: "course", href: "/cours/nouveau" },
  { key: "annales", href: "/sources" },
  { key: "mockExam", href: "/examens" },
];

/**
 * PREMIERS PAS — liste de l'Accueil d'un compte neuf (lib/onboarding/first-steps), cochée
 * depuis la base : ce qui est fait par Claude ou ChatGPT compte aussi. Pas de bulle, pas de
 * tour guidé. La croix la masque pour toujours ; elle disparaît seule quand tout est fait.
 */
export function FirstSteps({ className }: { className?: string }) {
  const t = useTranslations("firstSteps");
  const [data, setData] = useState<{ show: boolean; steps: Steps } | null>(null);

  useEffect(() => {
    let alive = true;
    fetch("/api/account/first-steps", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (alive) setData(d); })
      .catch(() => {});
    return () => { alive = false; };
  }, []);

  if (!data?.show) return null;
  const done = ROWS.filter((r) => data.steps[r.key]).length;

  const hide = () => {
    setData({ ...data, show: false });
    void fetch("/api/account/first-steps", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ hidden: true }),
    }).catch(() => {});
  };

  return (
    <section className={cn("d2-card max-w-[46rem] p-4 sm:p-5", className)} aria-labelledby="first-steps-title">
      <div className="flex items-center gap-3">
        <h2 id="first-steps-title" className="text-[1rem] font-semibold text-ink-1">{t("title")}</h2>
        <span className="text-[0.82rem] tabular-nums text-ink-3">{t("progress", { done, total: ROWS.length })}</span>
        <button
          type="button"
          onClick={hide}
          aria-label={t("hide")}
          className="-my-2 -mr-2 ml-auto grid size-11 place-items-center rounded-lg text-ink-3 transition-colors duration-150 hover:bg-surface-2 hover:text-ink-1 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          <X className="size-4" strokeWidth={2.25} aria-hidden="true" />
        </button>
      </div>
      <ul className="mt-2 flex flex-col">
        {ROWS.map((row) => {
          const ok = data.steps[row.key];
          const mark = (
            <span
              className={cn(
                "grid size-6 shrink-0 place-items-center rounded-full border",
                ok ? "border-accent bg-accent text-white" : "border-line-strong",
              )}
              aria-hidden="true"
            >
              {ok && <Check className="size-3.5" strokeWidth={3} />}
            </span>
          );
          const label = (
            <span className="min-w-0 flex-1">
              {t(row.key)}
              <span className="sr-only">{`, ${ok ? t("doneLabel") : t("todoLabel")}`}</span>
            </span>
          );
          return (
            <li key={row.key} className="border-t border-line first:border-t-0">
              {ok ? (
                <div className="flex min-h-11 items-center gap-3 py-2 text-[0.92rem] text-ink-3">{mark}{label}</div>
              ) : (
                <Link
                  href={row.href}
                  className="group flex min-h-11 items-center gap-3 rounded-md py-2 text-[0.92rem] text-ink-1 transition-colors duration-150 hover:text-accent-hi focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                >
                  {mark}{label}
                  <ChevronRight className="size-4 shrink-0 text-ink-3 group-hover:text-accent-hi" strokeWidth={2.25} aria-hidden="true" />
                </Link>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
