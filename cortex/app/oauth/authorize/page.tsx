import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";
import { BadgeCheck, Check } from "lucide-react";
import { ArrivalFrame, ArrivalNotice, ArrivalPanel, ArrivalSplit, ArrivalTitle } from "@/components/arrivee/ArrivalFrame";
import { Button } from "@/components/ui/Button";
import { Alert } from "@/components/ui/Notice";
import { OWNER_USER } from "@/db/context";
import { auth, authEnabled } from "@/lib/auth";
import { SCOPE_GENERATE, SCOPE_WRITE } from "@/lib/oauth/config";
import { prepareConsent } from "@/lib/oauth/routes";
import { NOINDEX } from "@/lib/seo";
import { getT } from "@/lib/i18n/server";

export const dynamic = "force-dynamic";
export async function generateMetadata(): Promise<Metadata> {
  const t = await getT("oauthAuthorize");
  return { ...NOINDEX, title: t("metadata") };
}

/**
 * ÉCRAN DE CONSENTEMENT du connecteur MCP (docs/MCP.md, § Flux OAuth). Derrière
 * la session de l'app : un visiteur sans session est passé par /login (proxy)
 * et revient ici. Aucun JavaScript : un formulaire classique, qui ne porte qu'un
 * ticket opaque lié au compte connecté. Même cadre que /login (components/arrivee) :
 * à gauche qui demande (nom, adresse de retour, compte, mises en garde), à droite ce que
 * l'application pourra faire et les deux boutons. Sur téléphone, dans cet ordre.
 */

/** Une ligne « libellé : valeur » de l'identité de l'application. */
function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-3">
      <dt className="shrink-0 text-ink-3">{label}</dt>
      <dd className="min-w-0 text-right font-medium text-ink-1 [overflow-wrap:anywhere]">{children}</dd>
    </div>
  );
}

export default async function AuthorizePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const t = await getT("oauthAuthorize");
  const sp = await searchParams;
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(sp)) if (typeof v === "string") params.set(k, v);
  const h = await headers();
  const userId = h.get("x-cortex-user") ?? OWNER_USER;
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "localhost";
  const proto = h.get("x-forwarded-proto") ?? "http";
  const view = await prepareConsent(new Request(`${proto}://${host}/oauth/authorize`), params, userId);
  // Hors de tout try : redirect() lève une exception de contrôle que Next doit voir passer.
  if (view.kind === "redirect") redirect(view.url);

  if (view.kind === "error") {
    return (
      <ArrivalFrame>
        <div className="flex flex-1 flex-col justify-center py-12 lg:py-16">
          <ArrivalTitle size="title">{t("failed")}</ArrivalTitle>
          <Alert className="mt-6 max-w-[36rem]">{view.message}</Alert>
          <p className="mt-6">
            <Button href="/" variant="secondary">{t("back")}</Button>
          </p>
        </div>
      </ArrivalFrame>
    );
  }

  const email = authEnabled() ? (await auth())?.user?.email ?? null : null;
  const name = view.clientName ?? view.clientHost;
  // Reconnu (client_id CIMD ou URL de retour https connue) : on nomme d'après l'identité, pas le nom déclaré.
  // Nom qui imite un client connu : l'hôte de retour est accolé, le titre ne lui prête aucun crédit.
  const shownName = view.recognized?.label ?? (view.impersonates ? `${name} (${view.redirectHost})` : name);
  const canGenerate = view.scopes.includes(SCOPE_GENERATE);
  const canWrite = view.scopes.includes(SCOPE_WRITE);

  const scopeRow = "flex min-h-11 items-start gap-3 py-3";

  return (
    <ArrivalFrame>
      <ArrivalSplit
        intro={
          <>
            <ArrivalTitle size="title">{t("requestTitle", { name: shownName })}</ArrivalTitle>

            <dl className="mt-7 max-w-[34rem] divide-y divide-line border-y border-line text-[0.875rem] leading-normal">
              <Fact label={view.recognized ? t("recognized") : view.verifiedDomain ? t("verifiedDomain") : t("declaredName")}>
                {view.recognized ? (
                  <span className="inline-flex items-center gap-1.5">
                    <BadgeCheck className="size-4 shrink-0 text-accent-hi" strokeWidth={1.75} aria-hidden="true" />
                    {`${view.recognized.label} · ${view.recognized.domain}`}
                  </span>
                ) : view.verifiedDomain ? view.clientHost : name}
              </Fact>
              <Fact label={t("redirectTo")}>{view.localRedirect ? t("thisComputer", { host: view.redirectHost }) : view.redirectHost}</Fact>
              {email && <Fact label={t("account")}>{email}</Fact>}
            </dl>

            {view.impersonates && (
              <Alert className="mt-4 max-w-[34rem]">{t("impersonates", { name, domain: view.impersonates })}</Alert>
            )}
            {view.localRedirect ? (
              <ArrivalNotice tone="warning" className="mt-4 max-w-[34rem]">
                {t("localWarning")}
              </ArrivalNotice>
            ) : !view.verifiedDomain && !view.recognized && !view.impersonates && (
              <ArrivalNotice className="mt-4 max-w-[34rem]">
                {t("unverified", { name })}
              </ArrivalNotice>
            )}
          </>
        }
      >
        <ArrivalPanel>
          <form method="post" action="/oauth/authorize/decision">
            <input type="hidden" name="ticket" value={view.ticket} />
            <fieldset>
              <legend className="text-[0.9375rem] font-semibold text-ink-1">{t("can")}</legend>
              <ul className="mt-2 divide-y divide-line text-[0.875rem] leading-normal">
                <li className={scopeRow}>
                  {/* Toujours accordé avec la connexion : une coche, pas une case. */}
                  <Check className="mt-0.5 size-4 shrink-0 text-accent-hi" strokeWidth={2} aria-hidden="true" />
                  <span>
                    <span className="font-medium text-ink-1">{t("read")}</span>
                    <span className="text-ink-2">{t("readScope")}</span>
                  </span>
                </li>
                {canGenerate && (
                  <li>
                    <label className={`${scopeRow} cursor-pointer`}>
                      <input type="checkbox" name="generate" defaultChecked className="mt-0.5 size-4 shrink-0 accent-accent" />
                      <span>
                        <span className="font-medium text-ink-1">{t("generate")}</span>
                        <span className="text-ink-2">{t("generateScope")}</span>
                      </span>
                    </label>
                  </li>
                )}
                {canWrite && (
                  <li>
                    <label className={`${scopeRow} cursor-pointer`}>
                      <input type="checkbox" name="write" defaultChecked className="mt-0.5 size-4 shrink-0 accent-accent" />
                      <span>
                        <span className="font-medium text-ink-1">{t("write")}</span>
                        <span className="text-ink-2">{t("writeScope")}</span>
                      </span>
                    </label>
                  </li>
                )}
              </ul>
              <p className="mt-3 border-t border-line pt-3 text-[0.8125rem] leading-normal text-ink-3">
                {t(canWrite ? "neverWrite" : "neverRead")} {t("revoke")}
              </p>
              <p className="text-[0.8125rem]">
                <Link href="/compte/assistants" target="_blank" rel="noopener" className="lnk inline-flex min-h-11 items-center">{t("howTo")}</Link>
              </p>
            </fieldset>

            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              <Button type="submit" name="decision" value="approve" variant="primary" size="lg" className="w-full">
                {t("approve")}
              </Button>
              <Button type="submit" name="decision" value="deny" variant="secondary" size="lg" className="w-full">
                {t("deny")}
              </Button>
            </div>
          </form>
        </ArrivalPanel>
      </ArrivalSplit>
    </ArrivalFrame>
  );
}
