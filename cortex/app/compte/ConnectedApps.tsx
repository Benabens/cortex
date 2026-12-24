"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/Button";
import { StatusLine } from "@/components/ui/Notice";
import { Skeleton } from "@/components/ui/primitives";
import { useTranslations } from "use-intl/react";
import { useFmt } from "@/lib/i18n/use-fmt";
import { figure, note, section, sectionHint, sectionTitle } from "./section";

type App = { id: string; name: string | null; host: string | null; scopes: string[]; connectedAt: string; lastUsedAt: string | null };

/** Ce que l'application peut faire, en clair (portées cortex.read / .generate / .write). */
/**
 * Applications connectées au compte par le connecteur MCP (tout assistant) : ce
 * qu'elles peuvent faire, depuis quand, dernière utilisation, et « Révoquer »
 * qui coupe immédiatement tous leurs jetons. Affiché seulement si le
 * connecteur est activé sur l'instance (MCP_ENABLED=1).
 */
export function ConnectedApps() {
  const t = useTranslations("account.connectedApps");
  const f = useFmt();
  const accessLabel = (scopes: string[]) => {
    const generate = scopes.includes("cortex.generate");
    const write = scopes.includes("cortex.write");
    return t(generate && write ? "accessAll" : generate ? "accessGenerate" : write ? "accessWrite" : "accessRead");
  };
  const formatDate = (s: string | null) => s ? f.date(s) : t("never");
  const [apps, setApps] = useState<App[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    fetch("/api/account/connected-apps", { cache: "no-store" })
      .then((res) => (res.ok ? (res.json() as Promise<{ apps: App[] }>) : Promise.reject(new Error(String(res.status)))))
      .then((d) => { if (alive) setApps(d.apps); })
      .catch(() => { if (alive) setError(t("loadFailed")); });
    return () => { alive = false; };
  }, []);

  const revoke = async (app: App) => {
    setBusy(app.id);
    setError(null);
    try {
      const res = await fetch(`/api/account/connected-apps?id=${encodeURIComponent(app.id)}`, { method: "DELETE" });
      if (!res.ok) throw new Error();
      setApps((list) => (list ?? []).filter((a) => a.id !== app.id));
    } catch {
      setError(t("revokeFailed"));
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className={section} aria-labelledby="apps-title">
      <div className="grid gap-1">
        <h2 id="apps-title" className={sectionTitle}>{t("title")}</h2>
        <p className={sectionHint}>
          {t("description")} {" "}
          <Link href="/compte/assistants" className="lnk">{t("connect")}</Link>
        </p>
      </div>
      {error && <StatusLine tone="error">{error}</StatusLine>}
      {!apps && !error && (
        <div className="grid gap-2" role="status" aria-label={t("loading")} aria-busy="true">
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
        </div>
      )}
      {apps && apps.length === 0 && <p className="text-[0.8125rem] leading-[1.5] text-ink-3">{t("empty")}</p>}
      {apps && apps.length > 0 && (
        <ul>
          {apps.map((a) => (
            <li key={a.id} className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 border-t border-line py-3">
              <div className="grid min-w-0 gap-0.5">
                <p className="text-[0.8125rem] font-medium leading-[1.4] text-ink-1">
                  {a.name ?? a.host ?? t("application")}
                  {a.host && a.name && <span className={`${figure} ml-2 font-normal text-ink-3`}>{a.host}</span>}
                </p>
                <p className={note}>
                  {t("meta", { access: accessLabel(a.scopes), connected: formatDate(a.connectedAt), used: a.lastUsedAt ? t("onDate", { date: formatDate(a.lastUsedAt) }) : t("never") })}
                </p>
              </div>
              <Button size="sm" variant="danger" loading={busy === a.id} onClick={() => void revoke(a)} aria-label={t("revokeNamed", { name: a.name ?? a.host ?? t("theApplication") })}>
                {t("revoke")}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
