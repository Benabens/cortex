import fs from "node:fs";
import path from "node:path";
import { pushOrigin } from "@/lib/push/command";
import { pushEnabled } from "@/lib/push/config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const FILE = path.join(process.cwd(), "cli", "cortex.js");
const DEFAULT = /^const DEFAULT_ORIGIN = "[^"]*";$/m;

/**
 * La commande `cortex` (cli/cortex.js), servie sans session à une adresse fixe que la ligne d'installation de la
 * page Compte télécharge (docs/PUSH.md). Elle ne contient aucun secret. Son adresse par défaut est celle de cette
 * instance ; l'en-tête Host n'y entre pas en déploiement gardé : il enverrait le jeton ailleurs.
 */
export async function GET(req: Request): Promise<Response> {
  if (!pushEnabled()) return new Response("Not found\n", { status: 404 });
  const origin = pushOrigin(new URL(req.url).origin);
  const text = fs.readFileSync(FILE, "utf8");
  return new Response(origin ? text.replace(DEFAULT, () => `const DEFAULT_ORIGIN = ${JSON.stringify(origin)};`) : text, {
    headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": "public, max-age=300" },
  });
}
