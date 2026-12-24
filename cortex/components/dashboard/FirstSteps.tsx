"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Check, ChevronRight, X } from "lucide-react";
import { useTranslations } from "use-intl/react";
import { IconButton } from "@/components/ui/Button";
import { ProgressBar } from "@/components/ui/primitives";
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
 * PREMIERS PAS : liste d'un compte neuf (lib/onboarding/first-steps), cochée depuis la base :
 * ce qui est fait par Claude ou ChatGPT compte aussi. Pas de bulle, pas de tour guidé. La croix
 * la masque pour toujours ; elle disparaît seule quand tout est fait.
 */
export function FirstSteps({ className }: { className?: string }) {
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

  const hide = () => {
    setData({ ...data, show: false });
    void fetch("/api/account/first-steps", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ hidden: true }),
    }).catch(() => {});
  };

  return <FirstStepsList steps={data.steps} onHide={hide} className={className} />;
}

/**
 * La liste elle-même, à plat : un titre, l'avancement en chiffre et en barre (bleue, comme toute
 * progression), puis une ligne par étape. Une étape faite porte une coche bleue et n'est plus un
 * lien ; une étape à faire mène à son écran.
 */
export function FirstStepsList({ steps, onHide, className }: { steps: Steps; onHide: () => void; className?: string }) {
  const t = useTranslations("firstSteps");
  const done = ROWS.filter((r) => steps[r.key]).length;

  return (
    <section className={className} aria-labelledby="first-steps-title">
      <div className="flex items-center gap-3">
        <h2 id="first-steps-title" className="text-[0.875rem] font-semibold leading-[1.3] text-ink-1">{t("title")}</h2>
        <span className="font-data text-[0.8rem] text-ink-3">{t("progress", { done, total: ROWS.length })}</span>
        <IconButton onClick={onHide} aria-label={t("hide")} className="-my-1.5 -mr-1.5 ml-auto pointer-coarse:-my-3 pointer-coarse:-mr-3">
          <X className="size-4" strokeWidth={1.75} aria-hidden="true" />
        </IconButton>
      </div>
      <ProgressBar value={done / ROWS.length} thin className="mt-3" />
      <ul className="mt-2 divide-y divide-line border-b border-line">
        {ROWS.map((row) => {
          const ok = steps[row.key];
          const mark = (
            <span
              data-done={ok}
              aria-hidden="true"
              className={cn(
                "grid size-[1.125rem] shrink-0 place-items-center rounded-xs border",
                ok ? "border-accent bg-accent text-white" : "border-line-strong",
              )}
            >
              {ok && <Check className="size-3" strokeWidth={2.5} />}
            </span>
          );
          const label = (
            <span className="min-w-0 flex-1">
              {t(row.key)}
              <span className="sr-only">{`, ${ok ? t("doneLabel") : t("todoLabel")}`}</span>
            </span>
          );
          return (
            <li key={row.key}>
              {ok ? (
                <div className="flex min-h-11 items-center gap-3 py-2 text-[0.875rem] text-ink-3">{mark}{label}</div>
              ) : (
                <Link
                  href={row.href}
                  className="group flex min-h-11 items-center gap-3 rounded-xs py-2 text-[0.875rem] text-ink-1 transition-colors duration-quick hover:text-accent-hi focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-hi"
                >
                  {mark}{label}
                  <ChevronRight className="size-4 shrink-0 text-ink-3 transition-colors duration-quick group-hover:text-accent-hi" strokeWidth={1.75} aria-hidden="true" />
                </Link>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
