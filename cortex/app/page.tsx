import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { Lock } from "lucide-react";
import styles from "@/app/secondary.module.css";
import { OWNER_USER } from "@/db/context";
import { FolderTree } from "@/components/method/FolderTree";
import { InstallBox } from "@/components/method/InstallBox";
import { LifetimeAccessNote, MethodPaywall } from "@/components/method/MethodPaywall";
import { Button } from "@/components/ui/Button";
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

function Explanation({ t }: { t: Tr }) {
  const sub = (k: string): Tr => (key, values) => t(`${k}.${key}`, values);
  return (
    <div className="flex min-w-0 flex-col gap-10">
      <section aria-labelledby="folder-title" className="flex min-w-0 flex-col gap-4">
        <div>
          <h2 id="folder-title" className="text-xl font-semibold text-ink-1">{t("folder.title")}</h2>
          <p className="mt-1.5 max-w-[65ch] text-[0.92rem] leading-relaxed text-ink-2">{t("folder.body")}</p>
        </div>
        <FolderTree t={sub("folder")} />
      </section>

      <section aria-labelledby="session-title">
        <h2 id="session-title" className="text-xl font-semibold text-ink-1">{t("session.title")}</h2>
        <ol className="mt-4 flex max-w-[65ch] flex-col gap-3">
          {(["read", "work", "write"] as const).map((k, i) => (
            <li key={k} className="grid grid-cols-[1.75rem_minmax(0,1fr)] gap-x-2 text-[0.92rem] leading-relaxed">
              <span className="pt-px font-mono text-[0.85rem] text-ink-4" aria-hidden="true">{i + 1}.</span>
              <p className="min-w-0 text-ink-2">{t(`session.${k}`)}</p>
            </li>
          ))}
        </ol>
        <p className="mt-3 max-w-[65ch] text-[0.92rem] leading-relaxed text-ink-1">{t("session.after")}</p>
      </section>

      <section aria-labelledby="storage-title">
        <h2 id="storage-title" className="text-xl font-semibold text-ink-1">{t("storage.title")}</h2>
        <p className="mt-1.5 max-w-[65ch] text-[0.92rem] leading-relaxed text-ink-2">{t("storage.body")}</p>
        <p className="mt-3 max-w-[65ch] text-[0.85rem] leading-relaxed text-ink-3">{t("storage.export")}</p>
      </section>
    </div>
  );
}

/**
 * ACCUEIL = LA MÉTHODE. Ce qu'est la méthode (des fichiers Markdown, un dossier par matière, lus et écrits à
 * chaque séance) et où en est son installation (lib/method/install-state). Ne dépend pas du cours courant.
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

  const body = (
    <div className="grid gap-10 lg:grid-cols-[minmax(0,1fr)_minmax(19rem,23rem)] lg:items-start lg:gap-12">
      {/* Écran étroit : l'installation d'abord (l'action), l'explication ensuite ; écran large : à droite, fixée. */}
      <aside className="min-w-0 lg:sticky lg:top-24 lg:col-start-2 lg:row-start-1">
        <InstallBox state={state} mcpAddress={mcpAddress} t={install} f={f} />
      </aside>
      <div className="min-w-0 lg:col-start-1 lg:row-start-1">
        <Explanation t={t} />
      </div>
    </div>
  );

  return (
    <div className={styles.page}>
      <div>
        <h1 className="text-3xl font-semibold leading-tight tracking-tight [text-wrap:balance] sm:text-4xl">{t("title")}</h1>
        <p className="mt-3 max-w-[65ch] text-[1rem] leading-relaxed text-ink-2 [text-wrap:pretty]">{t("lead")}</p>
        <p className="mt-3 max-w-[65ch] text-[0.95rem] leading-relaxed text-ink-2 [text-wrap:pretty]">{t("idea.notTool")}</p>
        <p className="mt-3 max-w-[65ch] text-[0.95rem] leading-relaxed text-ink-1 [text-wrap:pretty]">{t("idea.noExtra")}</p>
        {access.reason === "purchase" && <LifetimeAccessNote t={paywall} />}
      </div>
      {access.allowed ? body : (
        <div className="relative">
          <div aria-hidden="true" inert className="pointer-events-none max-h-[40rem] select-none overflow-hidden blur-[6px] [mask-image:linear-gradient(to_bottom,black_55%,transparent)]">
            {body}
          </div>
          <section aria-labelledby="lock-title" className="d2-card absolute inset-x-0 top-6 mx-auto flex w-[min(100%,28rem)] flex-col items-start gap-3 p-6">
            <Lock className="size-5 text-ink-3" strokeWidth={2} aria-hidden="true" />
            <h2 id="lock-title" className="text-lg font-semibold text-ink-1">{t(lifetimePrice ? "lock.titleOffer" : "lock.title")}</h2>
            <p className="text-[0.9rem] leading-relaxed text-ink-2">{t(lifetimePrice ? "lock.bodyOffer" : "lock.body")}</p>
            {lifetimePrice ? <MethodPaywall t={paywall} price={lifetimePrice} /> : <Button variant="primary" href="/compte">{t("lock.cta")}</Button>}
          </section>
        </div>
      )}
    </div>
  );
}
