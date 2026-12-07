import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { DashboardView } from "@/components/dashboard/DashboardView";
import { introRedirectTarget } from "@/lib/onboarding/intro";

/**
 * ACCUEIL. Un compte neuf dont l'intro attend (lib/onboarding/intro) part d'abord sur
 * /bienvenue, une seule fois ; `?intro=1` y renvoie à volonté (test, « Revoir l'intro »).
 */
export default async function HomePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const forced = (await searchParams).intro === "1";
  const userId = (await headers()).get("x-cortex-user");
  if (userId || forced) {
    const target = await introRedirectTarget(userId ?? "", { forced }).catch(() => null);
    if (target) redirect(target);
  }
  return <DashboardView />;
}
