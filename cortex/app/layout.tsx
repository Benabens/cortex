import type { Metadata, Viewport } from "next";
import { headers } from "next/headers";
import "./globals.css";
// Formules (components/ui/MathText) : polices servies par l'app, chargées seulement quand une formule s'affiche
import "katex/dist/katex.min.css";
import "@/components/ui/math.css";
import { AppShell } from "@/components/shell/AppShell";
import { ErrorTracking } from "@/components/ErrorTracking";
import { ProductAnalytics } from "@/components/ProductAnalytics";
import { IntlProvider } from "@/components/i18n/IntlProvider";
import { MESSAGES } from "@/lib/i18n/messages";
import { getRequestLocale, getT } from "@/lib/i18n/server";
import { contactEmail } from "@/lib/contact";
import { legalEnglishUrl, legalLinks } from "@/lib/legal";
import { NOINDEX } from "@/lib/seo";
import { redesignNoticeDue } from "@/lib/onboarding/redesign-notice";
import { THEME_COLORS, THEME_INIT_SCRIPT } from "@/lib/ux/theme";

// Polices locales (app/typography.css, fichiers de public/brand/fonts). On ne précharge que les
// deux visibles dès le premier écran : le texte de l'interface et le logo. Le mono des chiffres
// arrive en « swap ».
const PRELOADED_FONTS = ["/brand/fonts/funnel-sans-v3-latin.woff2", "/brand/fonts/funnel-display-v3-latin.woff2"];

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT("meta");
  // Surface privée : aucune page authentifiée ne doit être indexée (cf. lib/seo).
  return { ...NOINDEX, title: t("title"), description: t("description") };
}

export const viewport: Viewport = {
  // Couleur de la barre du navigateur selon le système ; un choix explicite (Compte, barre du
  // haut) la réécrit côté client (lib/ux/use-theme).
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: THEME_COLORS.light },
    { media: "(prefers-color-scheme: dark)", color: THEME_COLORS.dark },
  ],
  width: "device-width",
  initialScale: 1,
  // Plein écran sur iPhone : la coquille gère elle-même les marges de l'encoche et de la barre
  // d'accueil (env(safe-area-inset-*), components/shell).
  viewportFit: "cover",
};

export default async function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  // Langue du compte, sinon du sélecteur, sinon du navigateur (lib/i18n/locale) : `lang` fait
  // lire l'interface avec la bonne voix ; le contenu d'un cours porte la sienne (WCAG 3.1.2).
  const { locale, fromAccount } = await getRequestLocale();
  // Annonce du nouveau design : lue ici, une fois par chargement complet, pour toutes les pages de la coquille.
  const signedIn = (await headers()).get("x-cortex-user");
  const redesignNotice = signedIn && await redesignNoticeDue(signedIn) ? signedIn : null;
  return (
    <html
      lang={locale}
      className="h-full antialiased"
      // data-theme est posé par le script ci-dessous avant l'hydratation : React ne doit pas s'en offusquer.
      suppressHydrationWarning
    >
      <head>
        {/* Thème (sombre / clair / système) posé avant le premier rendu : aucun flash. */}
        <script>{THEME_INIT_SCRIPT}</script>
        {PRELOADED_FONTS.map((href) => (
          <link key={href} rel="preload" as="font" type="font/woff2" href={href} crossOrigin="anonymous" />
        ))}
      </head>
      <body className="min-h-full">
        {/* Suivi d'erreurs du navigateur : sans SENTRY_DSN, rien n'est téléchargé. */}
        <ErrorTracking />
        <ProductAnalytics />
        <IntlProvider locale={locale} messages={MESSAGES[locale]} syncCookie={fromAccount}>
          <AppShell legal={legalLinks()} legalEnglish={legalEnglishUrl()} contact={contactEmail()} redesignNotice={redesignNotice}>{children}</AppShell>
        </IntlProvider>
      </body>
    </html>
  );
}
