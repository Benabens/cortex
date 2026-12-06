import { NextResponse } from "next/server";
import { accountIdParam } from "@/lib/admin/accounts";
import { grantCredits } from "@/lib/admin/grant";
import { adminWriteGate, adminNoSuchMethod } from "@/lib/admin/guard";
import { apiError } from "@/lib/i18n/api-error";
import { readJson, withBodyLimit } from "@/lib/upload-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Offrir des crédits à un compte depuis sa fiche (propriétaire seulement, même origine, JSON borné). */
export const POST = withBodyLimit(async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const gate = await adminWriteGate(req);
  if ("denied" in gate) return gate.denied;
  const id = accountIdParam((await ctx.params).id);
  const body = (await readJson(req, null)) as { credits?: unknown; reason?: unknown; nonce?: unknown } | null;
  if (!body || typeof body !== "object") return apiError(req, "json_body_expected", 400);
  const r = await grantCredits(gate.owner, {
    userId: id, credits: Number(body.credits), reason: String(body.reason ?? ""), nonce: String(body.nonce ?? ""),
  });
  if (!r.ok) return apiError(req, r, r.status);
  (await import("@/lib/admin/cache")).clearAdminCache();
  return NextResponse.json(r, { headers: { "cache-control": "no-store" } });
});

// Toute autre méthode : 404 comme une adresse inconnue (lib/admin/guard).
export const GET = adminNoSuchMethod;
export const PUT = adminNoSuchMethod;
export const PATCH = adminNoSuchMethod;
export const DELETE = adminNoSuchMethod;
export const OPTIONS = adminNoSuchMethod;
