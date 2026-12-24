"use client";

import { FileText } from "lucide-react";
import { PageHeader } from "@/components/ui/PageHeader";
import { Segmented } from "@/components/ui/Segmented";
import { examOutputOptions, useExamOutput } from "@/lib/ux/exam-output";
import { cn } from "@/lib/ux/cn";
import { DOC_LINK, DOC_LINK_PLAIN } from "./doc-link";
import styles from "./exam.module.css";
import { useTranslations } from "use-intl/react";

const PDF_LINK = cn(DOC_LINK, DOC_LINK_PLAIN);

/**
 * Cadre de la copie d'examen : l'en-tête et les questions dans une colonne de lecture. Avec un
 * PDF, la sortie se choisit ici : les questions sur le site, ou le PDF à la mise en page de
 * l'annale (le même examen, déjà compilé : rien à payer de plus).
 */
export function ExamFrame({
  id,
  description,
  pdf,
  solutions,
  qs,
  children,
}: {
  id: number;
  description: string;
  pdf: string | null;
  solutions?: string | null;
  qs: string;
  children: React.ReactNode;
}) {
  const t = useTranslations("examFrame");
  const to = useTranslations("examOutput");
  const hasPdf = pdf?.endsWith(".pdf") ?? false;
  const [output, choose] = useExamOutput(true);
  const showPdf = hasPdf && output === "pdf";

  return (
    <div className={styles.exam}>
      <div className={styles.column}>
        <PageHeader title={t("title", { id })} description={description} />
        {hasPdf && (
          <div className={styles.documents}>
            <Segmented label={to("label")} options={examOutputOptions({ site: to("site"), pdf: to("pdf") })} value={output} onChange={choose} />
            <a href={`/exam/${pdf}${qs}`} target="_blank" rel="noopener" className={PDF_LINK}>
              <FileText className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
              {t("questionPdf")}
            </a>
            {solutions && (
              <a href={`/exam/${solutions}${qs}`} target="_blank" rel="noopener" className={PDF_LINK}>
                <FileText className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                {t("solutionPdf")}
              </a>
            )}
          </div>
        )}
      </div>
      {showPdf ? (
        <div className={styles.pdfView}>
          <iframe src={`/exam/${pdf}${qs}`} title={to("frameTitle", { id })} className={styles.pdfFrame} />
          <p className={styles.pdfNote}>
            {to("pdfNote")}
          </p>
        </div>
      ) : (
        <div className={cn(styles.column, styles.content)}>{children}</div>
      )}
    </div>
  );
}
