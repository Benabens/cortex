"use client";

import { useEffect, useState } from "react";
import { PageHeader } from "@/components/ui/PageHeader";
import { useTranslations } from "use-intl/react";
import { ReportsBody, type Report, type ReportsFailure } from "./ReportsParts";

/** Signalements de questions de tous les comptes : page du propriétaire (404 pour les autres). */
export default function ReportsPage() {
  const t = useTranslations("reportsPage");
  const [reports, setReports] = useState<Report[] | null>(null);
  const [failure, setFailure] = useState<ReportsFailure | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    fetch("/api/reports").then(async (r) => {
      if (!r.ok) { setFailure(r.status === 404 ? "owner" : "load"); return; }
      setReports((await r.json()).reports);
    }).catch(() => setFailure("load"));
  }, [attempt]);
  const retry = () => {
    setFailure(null);
    setAttempt((n) => n + 1);
  };
  return (
    <div className="flex flex-col gap-8">
      <PageHeader context={false} title={t("title")} description={t("description")} />
      <ReportsBody reports={reports} failure={failure} onRetry={retry} />
    </div>
  );
}
