import { NextResponse } from "next/server";
import { adminGate } from "@/lib/admin/guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Fil d'activité du cockpit (propriétaire seulement) ; `?after=<ms>` ne rend que le plus récent, pour le direct. */
export async function GET(req: Request) {
  const gate = await adminGate(req);
  if ("denied" in gate) return gate.denied;
  const after = Number(new URL(req.url).searchParams.get("after"));
  const [{ readAdminFacts }, { buildActivity }] = await Promise.all([import("@/lib/admin/facts"), import("@/lib/admin/activity")]);
  const facts = await readAdminFacts();
  const events = buildActivity(facts, { limit: 60, ...(Number.isFinite(after) && after > 0 ? { after } : {}) });
  return NextResponse.json({ events, generatedAt: facts.generatedAt }, { headers: { "cache-control": "no-store" } });
}
