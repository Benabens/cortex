import { clickEndpoint } from "@/lib/relances/routes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Clic d'un bouton de relance : jeton signé → chemin interne seulement (lib/relances/routes). Public (proxy.ts). */
export const GET = (req: Request) => clickEndpoint(req);
export const HEAD = (req: Request) => clickEndpoint(req);
