import { NextResponse } from "next/server";
import { adminGate, adminNoSuchMethod } from "@/lib/admin/guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Fil d'activité du cockpit (propriétaire seulement) : les 60 plus récents, relus en entier par le direct. */
export async function GET(req: Request) {
  const gate = await adminGate(req);
  if ("denied" in gate) return gate.denied;
  const [{ readAdminFacts }, { buildActivity }] = await Promise.all([import("@/lib/admin/facts"), import("@/lib/admin/activity")]);
  const facts = await readAdminFacts();
  const events = buildActivity(facts, { limit: 60 });
  return NextResponse.json({ events, generatedAt: facts.generatedAt }, { headers: { "cache-control": "no-store" } });
}

// Toute autre méthode : 404 comme une adresse inconnue (lib/admin/guard).
export const POST = adminNoSuchMethod;
export const PUT = adminNoSuchMethod;
export const PATCH = adminNoSuchMethod;
export const DELETE = adminNoSuchMethod;
export const OPTIONS = adminNoSuchMethod;
