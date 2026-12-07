import { NextResponse } from "next/server";
import { adminGate, adminNoSuchMethod } from "@/lib/admin/guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Bouton « actualiser » de la console : oublie le cache court des faits (propriétaire seulement). */
export async function POST(req: Request) {
  const gate = await adminGate(req);
  if ("denied" in gate) return gate.denied;
  (await import("@/lib/admin/cache")).clearAdminCache();
  return NextResponse.json({ ok: true }, { headers: { "cache-control": "no-store" } });
}

// Toute autre méthode : 404 comme une adresse inconnue (lib/admin/guard).
export const GET = adminNoSuchMethod;
export const PUT = adminNoSuchMethod;
export const PATCH = adminNoSuchMethod;
export const DELETE = adminNoSuchMethod;
export const OPTIONS = adminNoSuchMethod;
