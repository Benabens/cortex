import { NextResponse } from "next/server";
import { apiError } from "@/lib/i18n/api-error";
import { useUser } from "@/lib/req";
import { adminNoSuchMethod } from "@/lib/admin/guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Tableau de bord de la console admin : propriétaire seulement (404 sinon, cf. lib/admin/access). */
export async function GET(req: Request) {
  const user = useUser(req);
  const { adminViewer } = await import("@/lib/admin/access");
  if (!(await adminViewer(user))) return apiError(req, "not_found", 404);
  const { readAdminDashboard } = await import("@/lib/admin/snapshot");
  return NextResponse.json(await readAdminDashboard(), { headers: { "cache-control": "no-store" } });
}

// Toute autre méthode : 404 comme une adresse inconnue (lib/admin/guard).
export const POST = adminNoSuchMethod;
export const PUT = adminNoSuchMethod;
export const PATCH = adminNoSuchMethod;
export const DELETE = adminNoSuchMethod;
export const OPTIONS = adminNoSuchMethod;
