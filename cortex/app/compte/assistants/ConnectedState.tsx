"use client";

import { useEffect, useState } from "react";
import { StatusLine } from "@/components/ui/Notice";
import { Skeleton } from "@/components/ui/primitives";
import { cn } from "@/lib/ux/cn";
import { useTranslations } from "use-intl/react";
import { figure } from "../section";

type App = { id: string; name: string | null; host: string | null };

/** Le carré devant la ligne : plein quand un assistant est branché, creux quand il n'y en a aucun. */
function Mark({ className }: { className: string }) {
  return <span aria-hidden="true" className={cn("size-[0.4375rem] shrink-0 -translate-y-px rounded-[2px]", className)} />;
}

/**
 * ÉTAT DE LA CONNEXION, à côté du pas-à-pas : les assistants déjà branchés sur le compte, lus
 * là où /compte les lit (GET /api/account/connected-apps). Lecture seule : le détail (accès,
 * dates) et « Révoquer » restent dans « Mon compte ». Une marque pleine et bleue par assistant
 * branché, creuse tant qu'il n'y en a pas.
 */
export function ConnectedState() {
  const t = useTranslations("account.connectedApps");
  const [apps, setApps] = useState<App[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    fetch("/api/account/connected-apps", { cache: "no-store" })
      .then((res) => (res.ok ? (res.json() as Promise<{ apps: App[] }>) : Promise.reject(new Error(String(res.status)))))
      .then((d) => { if (alive) setApps(d.apps); })
      .catch(() => { if (alive) setFailed(true); });
    return () => { alive = false; };
  }, []);

  if (failed) return <StatusLine tone="error">{t("loadFailed")}</StatusLine>;
  if (!apps) {
    return (
      <div className="grid gap-2" role="status" aria-label={t("loading")} aria-busy="true">
        <Skeleton className="h-4 w-40" />
        <Skeleton className="h-4 w-32" />
      </div>
    );
  }
  if (apps.length === 0) {
    return (
      <p data-status="none" className="flex items-baseline gap-2 text-[0.8125rem] leading-[1.5] text-ink-3">
        <Mark className="border border-ink-3" />
        {t("empty")}
      </p>
    );
  }
  return (
    <ul data-status="connected">
      {apps.map((a) => (
        <li key={a.id} className="flex items-baseline gap-2 border-t border-line py-2 first:border-t-0 first:pt-0 last:pb-0">
          <Mark className="bg-accent-hi" />
          <span className="min-w-0 text-[0.8125rem] font-medium leading-[1.4] text-ink-1">
            {a.name ?? a.host ?? t("application")}
            {a.host && a.name && <span className={`${figure} ml-2 font-normal text-ink-3`}>{a.host}</span>}
          </span>
        </li>
      ))}
    </ul>
  );
}
