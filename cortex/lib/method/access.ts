import { standingOf } from "@/lib/billing/subscription-windows";

/**
 * QUI A LA MÉTHODE — décision D9 de la spec (par défaut, à confirmer par Ben) : tout dans Pro.
 *
 * Le plan gratuit n'embarque pas la méthode : séances (start_session), synchro et écriture des
 * notes, mise à jour de la fiche. LIRE ses propres données reste toujours permis (fiche, copie
 * des notes, export) : « tes notes t'appartiennent », même après la fin d'un abonnement.
 * Pro = le propriétaire de l'instance (lib/billing/owner) ou un abonnement en règle (`live` ou
 * `renewing`, comme lib/originals/policy). Un achat de crédits seul ne donne pas la méthode.
 *
 * La règle ne vaut qu'avec la facturation (BILLING_ENABLED=1) : sans elle (dev local, instance
 * perso) tout le monde l'a. METHOD_FOR_ALL=1 l'ouvre au gratuit sans toucher au code. Base
 * illisible : accès (on ne coupe pas un abonné sur une panne).
 */

export type MethodAccess = { allowed: boolean; reason: "rule_off" | "owner" | "subscription" | "free" | "unknown" };

export class MethodAccessError extends Error {
  constructor() {
    super("The Cortex method (work sessions, notes copy, profile updates) comes with the Pro plan; this account is on the free plan. Reading the profile and the notes already copied stays available.");
    this.name = "MethodAccessError";
  }
}

export function methodRuleActive(env: Partial<NodeJS.ProcessEnv> = process.env): boolean {
  return env.BILLING_ENABLED === "1" && env.METHOD_FOR_ALL !== "1";
}

export async function methodAccess(userId: string, now: string = new Date().toISOString().slice(0, 19).replace("T", " ")): Promise<MethodAccess> {
  if (!methodRuleActive()) return { allowed: true, reason: "rule_off" };
  try {
    const { isOwner } = await import("@/lib/billing/owner");
    if (await isOwner(userId)) return { allowed: true, reason: "owner" };
    const { getSubscription } = await import("@/lib/billing/credits");
    const standing = standingOf(await getSubscription(userId), now);
    if (standing === "live" || standing === "renewing") return { allowed: true, reason: "subscription" };
    return { allowed: false, reason: "free" };
  } catch {
    return { allowed: true, reason: "unknown" };
  }
}

/** Lève MethodAccessError quand le compte n'a pas la méthode. */
export async function requireMethod(userId: string): Promise<void> {
  if (!(await methodAccess(userId)).allowed) throw new MethodAccessError();
}
