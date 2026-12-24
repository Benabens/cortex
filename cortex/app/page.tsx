import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { Lock } from "lucide-react";
import { OWNER_USER } from "@/db/context";
import { InstallBox } from "@/components/method/InstallBox";
import { MethodGuide } from "@/components/method/MethodGuide";
import { LifetimeAccessNote, MethodPaywall } from "@/components/method/MethodPaywall";
import { Button } from "@/components/ui/Button";
import { PageHeader } from "@/components/ui/PageHeader";
import { ensureCoursesLoaded } from "@/lib/courses";
import { fmt } from "@/lib/i18n/format";
import { getLocale, getT } from "@/lib/i18n/server";
import { methodAccess } from "@/lib/method/access";
import { lifetimeOfferPriceNow } from "@/lib/method/offer";
import { loadInstallState, type InstallState } from "@/lib/method/install-state";
import { mcpUrl } from "@/lib/mcp/identity";
import { issuerFor } from "@/lib/oauth/config";
import { introRedirectTarget } from "@/lib/onboarding/intro";
import { requestOrigin } from "@/lib/request-origin";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT("method");
  return { title: t("metaTitle") };
}

type Tr = (key: string, values?: Record<string, string | number>) => string;

/** Exemple affiché sous le flou d'un compte gratuit : rien de son compte n'est lu. */
const LOCKED_EXAMPLE: InstallState = { status: "none", localFolder: null, courses: [] };

/**
 * ACCUEIL = LA MÉTHODE. Où en est son installation sur l'ordinateur de l'étudiant (lib/method/install-state),
 * en tête, puis ce qu'est la méthode, dite sans nom de fichier ni d'outil. Ne dépend pas du cours courant.
 * Un compte neuf dont l'intro attend (lib/onboarding/intro) part d'abord sur /bienvenue, une seule fois ;
 * `?intro=1` y renvoie à volonté. Gratuit (lib/method/access, D9) : la page reste lisible en titre, le reste
 * est flouté, retiré de l'arbre d'accessibilité, sous un appel vers /compte. L'ancien accueil : /tableau-de-bord.
 */
export default async function HomePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const forced = (await searchParams).intro === "1";
  const signedIn = (await headers()).get("x-cortex-user");
  if (signedIn || forced) {
    const target = await introRedirectTarget(signedIn ?? "", { forced }).catch(() => null);
    if (target) redirect(target);
  }
  const userId = signedIn || OWNER_USER;
  const t = (await getT("method")) as unknown as Tr;
  const f = fmt(await getLocale());
  const access = await methodAccess(userId);
  const issuer = issuerFor(new Request(await requestOrigin()));
  const mcpAddress = issuer ? mcpUrl(issuer) : null;
  let state = LOCKED_EXAMPLE;
  if (access.allowed) {
    await ensureCoursesLoaded();
    state = await loadInstallState(userId);
  }
  const install: Tr = (key, values) => t(`install.${key}`, values);
  const paywall: Tr = (key, values) => t(`paywall.${key}`, values);
  // Le prix de l'achat unique vient de l'offre (Stripe), jamais d'un texte : absent → seul le choix Pro.
  const lifetime = access.allowed ? null : await lifetimeOfferPriceNow();
  const lifetimePrice = lifetime ? f.price(lifetime.amount, lifetime.currency) : null;

  // L'installation d'abord (l'état et l'action), l'explication ensuite, sur une colonne de lecture.
  const body = (
    <div className="grid min-w-0 gap-10">
      <InstallBox state={state} mcpAddress={mcpAddress} t={install} f={f} />
      <MethodGuide t={t} />
    </div>
  );

  return (
    <div className="grid min-w-0 max-w-[64rem] gap-7">
      <div className="grid gap-3">
        <PageHeader title={t("title")} description={t("lead")} />
        {access.reason === "purchase" && <LifetimeAccessNote t={paywall} />}
      </div>
      {access.allowed ? body : (
        <div className="relative">
          <div aria-hidden="true" inert className="pointer-events-none max-h-[44rem] select-none overflow-hidden blur-[6px] [mask-image:linear-gradient(rgb(0_0_0/0.75)_30%,transparent_92%)]">
            {body}
          </div>
          <div className="absolute inset-0 grid content-start justify-items-center px-4 pt-[clamp(2.5rem,9vh,6rem)]">
            <section aria-labelledby="lock-title" className="grid w-[min(27rem,100%)] justify-items-start gap-3 rounded-sm border border-line-strong bg-surface-1 p-7 shadow-pop">
              <span className="grid size-9 place-items-center rounded-xs bg-card-active text-ink-1">
                <Lock className="size-4" strokeWidth={1.75} aria-hidden="true" />
              </span>
              <h2 id="lock-title" className="font-display text-[1.375rem] font-medium leading-[1.2] text-ink-1">{t(lifetimePrice ? "lock.titleOffer" : "lock.title")}</h2>
              <p className="text-[0.875rem] leading-[1.55] text-ink-2">{t(lifetimePrice ? "lock.bodyOffer" : "lock.body")}</p>
              {lifetimePrice
                ? <MethodPaywall t={paywall} price={lifetimePrice} />
                : <Button variant="primary" href="/compte" className="mt-1">{t("lock.cta")}</Button>}
            </section>
          </div>
        </div>
      )}
    </div>
  );
}
