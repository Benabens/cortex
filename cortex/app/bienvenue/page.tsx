import type { Metadata } from "next";
import { headers } from "next/headers";
import { authGet } from "@/db/auth-store";
import { getT } from "@/lib/i18n/server";
import { mcpUrl } from "@/lib/mcp/identity";
import { firstNameOf } from "@/lib/onboarding/first-name";
import { CHATGPT_PLUGINS_URL, CLAUDE_CONNECTORS_URL } from "@/lib/mcp/install-guide";
import { issuerFor } from "@/lib/oauth/config";
import { requestOrigin } from "@/lib/request-origin";
import { IntroFlow } from "./IntroFlow";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT("intro");
  return { title: t("metadata") };
}

/** Prénom : premier mot du nom donné par Google, capitalisé ; rien sans nom (lien magique). */
async function firstName(userId: string | null): Promise<string | null> {
  if (!userId) return null;
  const row = await authGet<{ name: string | null }>(`SELECT name FROM users WHERE id = ?`, userId).catch(() => undefined);
  return firstNameOf(row?.name);
}

/**
 * INTRO DU PREMIER LOGIN — route nue (hors coquille, cf. AppShell), toujours ouvrable par
 * un compte connecté : l'accueil y renvoie un compte neuf une fois (lib/onboarding/intro),
 * « Revoir l'intro » et `?intro=1` y mènent à volonté.
 */
export default async function BienvenuePage() {
  const userId = (await headers()).get("x-cortex-user");
  const issuer = issuerFor(new Request(await requestOrigin()));
  return (
    <IntroFlow
      name={await firstName(userId)}
      mcpUrl={issuer ? mcpUrl(issuer) : null}
      links={{ claude: CLAUDE_CONNECTORS_URL, chatgpt: CHATGPT_PLUGINS_URL }}
    />
  );
}
