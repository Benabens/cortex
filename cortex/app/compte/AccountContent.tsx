import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { PageHeader } from "@/components/ui/PageHeader";
import { getT } from "@/lib/i18n/server";
import { REDESIGN_REPLAY_PARAM } from "@/lib/onboarding/redesign-notice-config";
import { AccountSignOut } from "./AccountSignOut";
import { BillingPanel } from "./BillingPanel";
import { UsagePanel } from "./UsagePanel";
import { WithdrawalForm } from "./WithdrawalForm";
import { DeleteAccount } from "./DeleteAccount";
import { ExportData } from "./ExportData";
import { ConnectedApps } from "./ConnectedApps";
import { PushTokens } from "./PushTokens";
import { AppearanceSetting } from "./AppearanceSetting";
import { LocaleSetting } from "./LocaleSetting";
import { RelancesSetting } from "./RelancesSetting";
import type { StudentPrefsView } from "@/lib/relances/student-prefs";
import { figure, note, section, sectionTitle } from "./section";

// Gabarit M2 (cf. components/dashboard/DashboardView) : le contenu à gauche, une colonne de
// 20,5 rem à droite derrière un filet. Au téléphone, une seule colonne dans l'ordre du code :
// l'identité, le sommaire et les réglages d'abord, puis les sections.
const frame = "grid gap-y-7 border-t border-line py-5 lg:grid-cols-[minmax(0,1fr)_20.5rem] lg:gap-y-0 lg:py-0";
const mainCol = "grid min-w-0 content-start gap-7 border-t border-line pt-5 lg:col-start-1 lg:row-start-1 lg:border-t-0 lg:py-5 lg:pr-6";
const sideCol = "min-w-0 lg:col-start-2 lg:row-start-1 lg:border-l lg:border-line lg:py-5 lg:pl-5";
// La colonne suit le défilement quand l'écran est assez haut pour la montrer entière : la page
// est longue, le sommaire et la déconnexion restent sous la main.
const rail = "grid content-start gap-7 lg:[@media(min-height:46rem)]:sticky lg:[@media(min-height:46rem)]:top-[calc(var(--shell-bar)+1.25rem)]";

export async function AccountContent({ email, enabled, connectedAppsEnabled, push, relances = null }: {
  email: string | null;
  enabled: boolean;
  connectedAppsEnabled: boolean;
  push: { install: string | null } | null;
  relances?: StudentPrefsView | null;
}) {
  const t = await getT("account");
  // Le sommaire ne cite que les sections présentes sur la page (mêmes conditions que plus bas).
  const toc: Array<[string, string]> = [
    ["#credits", t("billing.title")],
    ["#usage", t("usage.title")],
  ];
  if (connectedAppsEnabled) toc.push(["#apps-title", t("connectedApps.title")]);
  if (push) toc.push(["#push-title", t("push.title")]);
  if (relances) toc.push(["#relances", t("relances.title")]);
  if (enabled) toc.push(["#export-title", t("export.title")]);

  return (
    <div className="grid min-w-0 gap-5">
      <PageHeader title={t("title")} description={t("description")} />

      <div className={frame}>
        <aside className={sideCol}>
          <div className={rail}>
            {email && (
              <div className={section}>
                <div className="grid gap-1">
                  <p className="text-[0.8125rem] leading-[1.4] text-ink-3">{t("signedInAs")}</p>
                  <p className={`break-all text-ink-1 ${figure}`}>{email}</p>
                </div>
                <AccountSignOut />
              </div>
            )}

            <nav className={section} aria-labelledby="account-toc">
              <h2 id="account-toc" className={sectionTitle}>{t("onThisPage")}</h2>
              <ul className="grid grid-cols-2 gap-x-4 lg:grid-cols-1">
                {toc.map(([href, label]) => (
                  <li key={href} className="border-t border-line">
                    <a
                      href={href}
                      className="flex min-h-9 items-center text-[0.8125rem] leading-[1.3] text-ink-2 transition-colors duration-quick hover:text-accent-hi pointer-coarse:min-h-11"
                    >
                      {label}
                    </a>
                  </li>
                ))}
              </ul>
            </nav>

            {connectedAppsEnabled && (
              <div className={section}>
                <Link href="/compte/assistants" className="group grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1">
                  <span className={sectionTitle}>{t("connectAssistant")}</span>
                  <ChevronRight
                    className="row-span-2 size-4 text-ink-3 transition-colors duration-quick group-hover:text-accent-hi"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                  <span className={note}>{t("connectAssistantHint")}</span>
                </Link>
              </div>
            )}

            {/* Rejoue la visite du nouveau design sur la page Méthode, sans rien changer à l'état du compte. */}
            <div className={section}>
              <Link href={`/?${REDESIGN_REPLAY_PARAM}=1`} className="group grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1">
                <span className={sectionTitle}>{t("whatsNew")}</span>
                <ChevronRight
                  className="row-span-2 size-4 text-ink-3 transition-colors duration-quick group-hover:text-accent-hi"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
                <span className={note}>{t("whatsNewHint")}</span>
              </Link>
            </div>

            <LocaleSetting persist={enabled} />
            <AppearanceSetting />
          </div>
        </aside>

        <div className={mainCol}>
          <BillingPanel />
          <UsagePanel />
          <WithdrawalForm />

          {connectedAppsEnabled && <ConnectedApps />}
          {push && <PushTokens install={push.install} />}
          {relances && <RelancesSetting initial={relances} />}

          {enabled ? (
            <>
              <ExportData />
              <DeleteAccount />
            </>
          ) : (
            <p className="border-t border-line pt-5 text-[0.8125rem] leading-[1.5] text-ink-3">
              {t("managementDisabled")}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
