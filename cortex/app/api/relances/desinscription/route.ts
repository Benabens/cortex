import { unsubscribeEndpoint } from "@/lib/relances/routes";
import { withBodyLimit } from "@/lib/upload-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Désinscription des relances (List-Unsubscribe) : GET → page de confirmation, sans effet ;
 * POST (formulaire de la page, ou un clic de la messagerie, RFC 8058) → effet immédiat. Public (proxy.ts).
 */
export const GET = (req: Request) => unsubscribeEndpoint(req);
export const POST = withBodyLimit((req: Request) => unsubscribeEndpoint(req));
