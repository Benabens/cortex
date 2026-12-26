import { isGuardedDeployment } from "@/lib/boot-guards";
import { publicOrigin } from "@/lib/public-url";
import { PUSH_CLI_PATH } from "@/lib/push/config";

/** Adresse de cette instance pour la commande : AUTH_URL, sinon celle de la requête hors déploiement gardé. */
export function pushOrigin(requestOrigin: string | null, env: Partial<NodeJS.ProcessEnv> = process.env): string | null {
  return publicOrigin(env) ?? (isGuardedDeployment(env) ? null : requestOrigin);
}

/** La ligne à coller pour installer la commande, ou la mettre à jour : sans sudo, dans le dossier personnel. */
export function installCommand(origin: string): string {
  return `curl -fsS --create-dirs -o ~/.local/bin/cortex ${origin}${PUSH_CLI_PATH} && chmod +x ~/.local/bin/cortex && ~/.local/bin/cortex`;
}
