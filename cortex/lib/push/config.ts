/**
 * RÉGLAGES DE `cortex push`, sans base de données (lus aussi par le proxy et la page Compte).
 * OPT-IN : rien n'est servi sans PUSH_ENABLED=1 (invariant n° 6 : une fonctionnalité s'active par
 * configuration). Coupé : /api/push/, la commande (/cli/cortex) et la création de jetons répondent 404, la carte de
 * la page Compte n'est pas montrée et le connecteur MCP ne parle pas de `cortex push`.
 */
export function pushEnabled(env: Partial<NodeJS.ProcessEnv> = process.env): boolean {
  return env.PUSH_ENABLED === "1";
}

/** Longueur maximale du nom d'un jeton. */
export const PUSH_TOKEN_NAME_MAX = 60;

/** Adresse publique où la commande est servie (app/cli/cortex). */
export const PUSH_CLI_PATH = "/cli/cortex";
