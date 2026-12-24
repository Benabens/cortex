"use client";

import { useId, useState } from "react";
import { useTranslations } from "use-intl/react";
import { Button } from "@/components/ui/Button";
import { StatusLine } from "@/components/ui/Notice";
import { Textarea } from "@/components/ui/primitives";

const REASONS = [
  { id: "wrong_answer", labelKey: "reasonWrong" },
  {
    id: "off_course",
    labelKey: "reasonOffCourse",
  },
  { id: "duplicate", labelKey: "reasonDuplicate" },
  { id: "ambiguous", labelKey: "reasonAmbiguous" },
] as const;

/**
 * « Signaler » sous une question (boucle de relecture, lib/question-reports) :
 * discret tant qu'il est fermé ; un motif, un commentaire libre, et le verdict
 * (re-vérification d'une « réponse fausse », remboursement éventuel) en retour.
 */
export function ReportButton({
  courseId,
  examId,
  kind,
  itemId,
}: {
  courseId: string;
  examId: number;
  kind: "qcm" | "open" | "part";
  itemId: number;
}) {
  const t = useTranslations("reportButton");
  const commentId = useId();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState<string>("");
  const [comment, setComment] = useState("");
  const [sending, setSending] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Habillage en utilitaires seulement (pas de module CSS) : ce composant est aussi rendu par les tests node.
  if (done)
    return (
      <p role="status" className="mt-3 text-[0.8125rem] leading-[1.5] text-ink-3">
        {done}
      </p>
    );
  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="mt-2 inline-flex min-h-11 min-w-11 cursor-pointer items-center rounded-xs text-[0.8125rem] text-ink-3 underline decoration-line-strong underline-offset-4 transition-colors duration-quick hover:text-ink-1 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-hi"
      >
        {t("report")}
      </button>
    );
  }
  const send = async () => {
    if (!reason || sending) return;
    setSending(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/questions/report?course=${encodeURIComponent(courseId)}`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ examId, kind, itemId, reason, comment }),
        },
      );
      const d = await res.json();
      if (!res.ok) {
        setError(d.error ?? t("failed"));
        return;
      }
      const refund =
        d.refundedCenti > 0
          ? t("refund", { credits: d.refundedCenti / 100 })
          : "";
      const verdict =
        d.status === "confirmed"
          ? t("confirmed")
          : d.status === "not_confirmed"
            ? t("notConfirmed")
            : "";
      setDone(
        [t("thanks"), verdict, refund].filter(Boolean).join(" "),
      );
    } catch {
      setError(t("failedRetry"));
    } finally {
      setSending(false);
    }
  };
  return (
    <div className="rise-in mt-3 rounded-sm border border-line bg-wash p-3">
      <fieldset className="grid">
        <legend className="sr-only">{t("report")}</legend>
        {REASONS.map((r) => (
          <label key={r.id} className="flex min-h-11 cursor-pointer items-center gap-2.5 text-[0.875rem] text-ink-2">
            <input
              type="radio"
              name={`report-${kind}-${itemId}`}
              value={r.id}
              checked={reason === r.id}
              onChange={() => setReason(r.id)}
              className="size-4 shrink-0 accent-accent"
            />
            {t(r.labelKey)}
          </label>
        ))}
      </fieldset>
      <label htmlFor={commentId} className="mt-2 block text-[0.8125rem] font-medium text-ink-2">
        {t("details")}
      </label>
      <Textarea
        id={commentId}
        value={comment}
        onChange={(e) => setComment(e.target.value)}
        maxLength={1000}
        rows={2}
        placeholder={t("placeholder")}
        className="mt-1.5 pointer-coarse:text-[1rem]"
      />
      {error && <StatusLine tone="error" className="mt-2">{error}</StatusLine>}
      <div className="mt-3 flex flex-wrap gap-2">
        <Button type="button" variant="secondary" size="sm" onClick={send} disabled={!reason || sending} loading={sending}>
          {sending ? t("sending") : t("send")}
        </Button>
        <Button type="button" variant="ghost" size="sm" onClick={() => setOpen(false)}>
          {t("cancel")}
        </Button>
      </div>
    </div>
  );
}
