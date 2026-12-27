import { authGet } from "@/db/auth-store";
import { readPrefsOf, type PrefsPatch } from "./store";

/**
 * Lot D : ce que l'étudiant règle lui-même. Une liste blanche : la suspension (`paused`) est à l'admin,
 * les rebonds et plaintes viennent du transport. L'identité d'écriture est celle de la session, jamais
 * celle du corps. Les règles de relance restent dans `engine.ts` : ici on n'écrit que des préférences.
 */
export const STUDENT_PREF_KEYS = ["remindersOff", "tipsOff", "offersOptIn", "offersOff", "timezone"] as const;
type BooleanKey = "remindersOff" | "tipsOff" | "offersOptIn" | "offersOff";
const BOOLEANS: readonly BooleanKey[] = ["remindersOff", "tipsOff", "offersOptIn", "offersOff"];
const isBooleanKey = (k: string): k is BooleanKey => (BOOLEANS as readonly string[]).includes(k);

/** Ce que la page Compte et l'accueil affichent : cases à l'état enregistré (offres : non cochées sans choix). */
export type StudentPrefsView = {
  remindersOff: boolean;
  tipsOff: boolean;
  offersOptIn: boolean;
  offersOff: boolean;
  timezone: string | null;
  /** Client (achat ou abonnement) : le moteur lui envoie les offres même sans case cochée, sauf refus. */
  paid: boolean;
};

/** Fuseau IANA connu d'Intl (même base que le moteur) ; une valeur vide ou trop longue est refusée. */
export function isKnownTimeZone(tz: unknown): tz is string {
  if (typeof tz !== "string" || tz.length === 0 || tz.length > 64 || !/^[A-Za-z][A-Za-z0-9_+\-/]*$/.test(tz)) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** Corps de POST → modifications permises, ou `null` si quelque chose cloche (clé inconnue, mauvais type, fuseau inconnu). */
export function parseStudentPatch(body: unknown): PrefsPatch | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const entries = Object.entries(body as Record<string, unknown>);
  if (entries.length === 0) return null;
  const patch: PrefsPatch = {};
  for (const [k, v] of entries) {
    if (!(STUDENT_PREF_KEYS as readonly string[]).includes(k)) return null;
    if (isBooleanKey(k)) {
      if (typeof v !== "boolean") return null;
      patch[k] = v;
    } else {
      if (!isKnownTimeZone(v)) return null;
      patch.timezone = v;
    }
  }
  // « J'accepte les offres » et « je les refuse » dans le même corps : contradictoire.
  if (patch.offersOptIn === true && patch.offersOff === true) return null;
  return patch;
}

/** Même définition de « client » que `facts.ts` : un achat, un paiement, ou un abonnement (même résilié). */
export async function isClient(userId: string): Promise<boolean> {
  const [purchase, payment, sub] = await Promise.all([
    authGet(`SELECT 1 AS x FROM stripe_purchases WHERE user_id = ? LIMIT 1`, userId),
    authGet(`SELECT 1 AS x FROM stripe_payments WHERE user_id = ? LIMIT 1`, userId),
    authGet(`SELECT 1 AS x FROM subscriptions WHERE user_id = ? AND status IN ('active', 'trialing', 'past_due', 'canceled') LIMIT 1`, userId),
  ]);
  return !!(purchase || payment || sub);
}

export async function readStudentPrefs(userId: string): Promise<StudentPrefsView> {
  const p = await readPrefsOf(userId);
  return {
    remindersOff: !!p?.remindersOffAt,
    tipsOff: !!p?.tipsOffAt,
    offersOptIn: p?.offersOptIn ?? false,
    offersOff: !!p?.offersOffAt,
    timezone: p?.timezone ?? null,
    paid: await isClient(userId),
  };
}
