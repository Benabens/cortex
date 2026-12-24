import { getUsageHistory } from "@/lib/billing/usage-history";
import { useUser } from "@/lib/req";
import { NextRequest, NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Mouvements de crédits du compte connecté, page suivante (« Voir plus » de la page Usage) :
 * `?cursor=<id>` rendu par la page précédente. Lecture seule, toujours le compte de la session.
 */
export async function GET(req: NextRequest) {
  const userId = useUser(req);
  const raw = req.nextUrl.searchParams.get("cursor");
  const cursor = raw && /^\d{1,12}$/.test(raw) ? Number(raw) : null;
  return NextResponse.json(await getUsageHistory(userId, { cursor }));
}
