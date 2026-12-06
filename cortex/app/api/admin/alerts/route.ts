import { NextResponse } from "next/server";
import { validateInput } from "@/lib/admin/alert-settings";
import { readAlertSettings, saveAlertSettings } from "@/lib/admin/alert-store";
import { adminWriteGate } from "@/lib/admin/guard";
import { apiError } from "@/lib/i18n/api-error";
import { readJson, withBodyLimit } from "@/lib/upload-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Réglages des alertes (propriétaire seulement, même origine, JSON borné) : le corps remplace tout
 * ce que la console gardait ; `{}` rend tout aux variables. Refusé en nommant le champ fautif.
 */
export const POST = withBodyLimit(async function POST(req: Request) {
  const gate = await adminWriteGate(req);
  if ("denied" in gate) return gate.denied;
  const check = validateInput(await readJson(req, null));
  if (!check.ok) return apiError(req, { code: "admin_alerts_field", params: { field: check.field } }, 400, { field: check.field });
  await saveAlertSettings(gate.owner, check.stored);
  (await import("@/lib/admin/cache")).clearAdminCache();
  return NextResponse.json({ ok: true, settings: await readAlertSettings() }, { headers: { "cache-control": "no-store" } });
});
