import type { DashExam } from "@/lib/ux/types";
import { SectionHeader } from "@/components/ui/primitives";
import { useTranslations } from "use-intl/react";
import { useFmt } from "@/lib/i18n/use-fmt";

const fileLink =
  "inline-flex min-h-11 min-w-10 items-center justify-center rounded-xs text-[0.8125rem] text-ink-2 underline decoration-line-strong underline-offset-[3px] " +
  "transition-colors duration-quick hover:text-accent-hi hover:decoration-accent-hi";

/**
 * Dernières générations : le suivi de la génération en cours (`children`), puis les examens les
 * plus récents. Le titre de chaque ligne ouvre l'examen en ligne ; l'énoncé et le corrigé
 * s'ouvrent dans un nouvel onglet (liens simples : pas de préchargement d'un PDF). Rien de
 * généré et rien en cours : la ligne le dit, le lien de l'en-tête mène à l'écran pour commencer.
 */
export function LatestGenerations({ exams, running = false, children }: { exams: DashExam[]; running?: boolean; children?: React.ReactNode }) {
  const t = useTranslations("dashboard");
  const examT = useTranslations("examsPage");
  const f = useFmt();
  return (
    <section aria-label={t("latest")}>
      <SectionHeader title={t("latest")} action={{ label: examT("title"), href: "/examens" }} />
      {children}
      {exams.length === 0 ? (
        !running && <p className="border-y border-line py-3 text-[0.8125rem] leading-[1.4] text-ink-3">{examT("emptyTitle")}</p>
      ) : (
        <ul className="divide-y divide-line border-y border-line">
          {exams.map((e) => {
            const href = e.onlineUrl ?? e.url;
            const title = examT("exam", { id: e.id });
            const state =
              e.status === "ready" ? null
                : e.status === "generating" ? examT(e.kind === "blocks" ? "pdfRunning" : "openRunning")
                  : examT("incomplete");
            const meta = [e.questionCount > 0 ? examT("questions", { count: e.questionCount }) : null, f.date(e.createdAt, "short")]
              .filter(Boolean)
              .join(" · ");
            return (
              <li key={e.id} className="flex flex-wrap items-center gap-x-4">
                <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3">
                  {href ? (
                    <a href={href} className="lnk inline-flex min-h-11 items-center rounded-xs text-[0.875rem] font-medium">{title}</a>
                  ) : (
                    <span className="inline-flex min-h-11 items-center text-[0.875rem] font-medium text-ink-1">{title}</span>
                  )}
                  <span className="text-[0.8125rem] tabular text-ink-3">{meta}</span>
                  {state && <span className="text-[0.8125rem] text-ink-2">{state}</span>}
                </div>
                {(e.url || e.solutionsUrl) && (
                  <div className="flex shrink-0 items-center gap-x-4">
                    {e.url && <a href={e.url} target="_blank" rel="noopener noreferrer" className={fileLink}>{examT("statement")}</a>}
                    {e.solutionsUrl && <a href={e.solutionsUrl} target="_blank" rel="noopener noreferrer" className={fileLink}>{examT("solution")}</a>}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
