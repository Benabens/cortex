"use client";

import { Flag, Lock } from "lucide-react";
import { useTranslations } from "use-intl/react";
import { LoadError } from "@/components/ui/LoadError";
import { EmptyState, Skeleton } from "@/components/ui/primitives";
import { useFmt } from "@/lib/i18n/use-fmt";

export type Report = { id: number; userId: string; course: string; examId: number; kind: string; reasonLabel: string; comment: string | null; stem: string; status: string; refundedCenti: number; createdAt: string };

/** Ce qui empêche d'afficher la liste : page réservée au propriétaire (404), ou chargement en échec. */
export type ReportsFailure = "owner" | "load";

const STATUS: Record<string, "statusOpen" | "statusConfirmed" | "statusNotConfirmed"> = {
  open: "statusOpen",
  confirmed: "statusConfirmed",
  not_confirmed: "statusNotConfirmed",
};

const TEXT = "max-w-[75ch] [overflow-wrap:anywhere]";

/** Un signalement : qui, quand, sur quoi et pourquoi sur une ligne, puis l'énoncé visé et la remarque. */
function ReportRow({ r }: { r: Report }) {
  const t = useTranslations("reportsPage");
  const f = useFmt();
  return (
    <li className="border-b border-line px-2 py-3.5">
      <p className="text-[0.8125rem] leading-normal text-ink-3 [overflow-wrap:anywhere]">
        {t.rich("meta", {
          id: r.id,
          date: f.dateTime(r.createdAt),
          course: r.course,
          examId: r.examId,
          kind: r.kind,
          account: r.userId.slice(0, 10),
          reason: r.reasonLabel,
          status: STATUS[r.status] ? t(STATUS[r.status]) : r.status,
          refund: r.refundedCenti ? t("refund", { credits: r.refundedCenti / 100 }) : "none",
          strong: (chunks) => <strong className="font-semibold text-ink-1">{chunks}</strong>,
          // Ce qui reste à relire se lit à l'encre pleine ; ce qui est tranché reste en retrait.
          state: (chunks) => <span className={r.status === "open" ? "text-ink-1" : undefined}>{chunks}</span>,
        })}
      </p>
      {/* Signalements de tous les comptes : langue de l’énoncé inconnue ici, donc pas de lang. */}
      <p className={`mt-1.5 whitespace-pre-wrap text-[0.875rem] leading-[1.55] text-ink-1 ${TEXT}`}>{r.stem.slice(0, 600)}</p>
      {r.comment && <p className={`mt-1.5 text-[0.8125rem] leading-normal text-ink-2 ${TEXT}`}>{t("comment", { comment: r.comment })}</p>}
    </li>
  );
}

/** Le corps de la page dans chacun de ses états : chargement, refus, échec, vide, liste. */
export function ReportsBody({ reports, failure, onRetry }: { reports: Report[] | null; failure: ReportsFailure | null; onRetry: () => void }) {
  const t = useTranslations("reportsPage");
  if (failure === "owner") {
    return (
      <div role="alert">
        <EmptyState Icon={Lock} title={t("ownerOnly")} />
      </div>
    );
  }
  if (failure) return <LoadError title={t("loadFailed")} onRetry={onRetry} />;
  if (!reports) {
    return (
      <div role="status" aria-label={t("loading")} className="border-t border-line">
        {[0, 1, 2].map((i) => (
          <div key={i} className="flex flex-col gap-2.5 border-b border-line px-2 py-4">
            <Skeleton className="h-3 w-2/3 max-w-xl" />
            <Skeleton className="h-4 w-4/5 max-w-2xl" />
          </div>
        ))}
      </div>
    );
  }
  if (!reports.length) return <EmptyState Icon={Flag} title={t("empty")} />;
  return (
    <ul className="border-t border-line">
      {reports.map((r) => <ReportRow key={r.id} r={r} />)}
    </ul>
  );
}
