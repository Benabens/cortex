import { NextResponse } from "next/server";
import { adminNoSuchMethod, adminWriteGate } from "@/lib/admin/guard";
import { apiError } from "@/lib/i18n/api-error";
import { applyAction, parseAction } from "@/lib/relances/console-server";
import { readJson, withBodyLimit } from "@/lib/upload-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Gestes de la console des relances (propriétaire seulement, même origine, JSON borné) : valider,
 * retirer, remettre, tout valider, régler, suspendre un étudiant. Chaque geste est tracé dans
 * admin_audit. Refusé en nommant le champ fautif ; rien ne part d'ici (l'envoi est une tâche à part).
 */
export const POST = withBodyLimit(async function POST(req: Request) {
  const gate = await adminWriteGate(req);
  if ("denied" in gate) return gate.denied;
  const body: unknown = await readJson(req, null);
  // Un réglage refusé garde le message des réglages ; tout autre geste dit qu'il est refusé.
  const code = (body as { action?: unknown } | null)?.action === "settings" ? "admin_alerts_field" : "admin_relances_action";
  const refuse = (field: string) => apiError(req, { code, params: { field } }, 400, { field });
  const action = parseAction(body);
  if ("field" in action) return refuse(action.field);
  const done = await applyAction(action, gate.owner);
  if ("field" in done) return refuse(done.field);
  return NextResponse.json({ ok: true }, { headers: { "cache-control": "no-store" } });
});

// Toute autre méthode : 404 comme une adresse inconnue (lib/admin/guard).
export const GET = adminNoSuchMethod;
export const PUT = adminNoSuchMethod;
export const PATCH = adminNoSuchMethod;
export const DELETE = adminNoSuchMethod;
export const OPTIONS = adminNoSuchMethod;
