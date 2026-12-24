import { e2eTestLoginConfigured, emailLoginConfigured, googleLoginConfigured, reviewLoginConfigured } from "@/lib/auth";
import { contactEmail } from "@/lib/contact";
import { DEFAULT_LANDING_URL, LANDING_ENGLISH_PATH, landingOrigin, legalLinks } from "@/lib/legal";
import { LoginCard } from "./LoginCard";

// Funnel Sans pour l’interface, Funnel Display pour le logo et le titre de la page.
export const dynamic = "force-dynamic";

/**
 * Page de connexion, hors coquille : le cadre d'arrivée (components/arrivee), le titre posé sur
 * la page et le panneau des méthodes de connexion à droite. Sert AUSSI de page d'erreur
 * (NextAuth y renvoie via ?error=CODE) : plus jamais la page NextAuth par défaut hors DA.
 */
export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = await searchParams;
  const pick = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  const error = pick(sp.error) ?? null;
  const callbackUrl = pick(sp.callbackUrl) ?? "/";

  return (
    <LoginCard
      error={error}
      callbackUrl={callbackUrl}
      google={googleLoginConfigured()}
      email={emailLoginConfigured()}
      e2eTest={e2eTestLoginConfigured()}
      review={reviewLoginConfigured()}
      legal={legalLinks()}
      landing={landingOrigin() ?? DEFAULT_LANDING_URL}
      english={`${landingOrigin() ?? DEFAULT_LANDING_URL}${LANDING_ENGLISH_PATH}`}
      contact={contactEmail()}
    />
  );
}
