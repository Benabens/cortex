import { auth, authEnabled } from "@/lib/auth";
import { mcpEnabled } from "@/lib/oauth/config";
import { pushEnabled } from "@/lib/push/config";
import { installCommand, pushOrigin } from "@/lib/push/command";
import { headers } from "next/headers";
import { readStudentPrefs } from "@/lib/relances/student-prefs";
import { AccountContent } from "./AccountContent";

export const dynamic = "force-dynamic";

export default async function ComptePage() {
  const enabled = authEnabled();
  const session = enabled ? await auth() : null;
  const push = pushEnabled() ? { install: await installLine() } : null;
  // Préférences de relances : un compte à lire seulement s'il y a une session (instance sans auth : rien à régler).
  const userId = enabled ? (await headers()).get("x-cortex-user") : null;
  const relances = userId ? await readStudentPrefs(userId) : null;
  return <AccountContent email={session?.user?.email ?? null} enabled={enabled} connectedAppsEnabled={mcpEnabled()} push={push} relances={relances} />;
}

/** Ligne d'installation de la commande `cortex`, à l'adresse de cette instance. */
async function installLine(): Promise<string | null> {
  const h = await headers();
  const host = h.get("host");
  const origin = pushOrigin(host ? `${h.get("x-forwarded-proto") ?? "http"}://${host}` : null);
  return origin && installCommand(origin);
}
