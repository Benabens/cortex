import { NextResponse } from "next/server";
import { auditAlertTest, readAlertSettings } from "@/lib/admin/alert-store";
import { adminWriteGate, adminNoSuchMethod } from "@/lib/admin/guard";
import { apiError } from "@/lib/i18n/api-error";
import { runOpsDigest } from "@/lib/ops-digest";
import { withBodyLimit } from "@/lib/upload-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const WAIT_MS = 60_000;
let lastTestAt = 0;

/**
 * « Envoyer un test » : le bilan complet part tout de suite au destinataire réglé, même e-mails
 * coupés, sans clore le passage du jour. Un par minute, noté au journal d'audit.
 */
export const POST = withBodyLimit(async function POST(req: Request) {
  const gate = await adminWriteGate(req);
  if ("denied" in gate) return gate.denied;
  if (Date.now() - lastTestAt < WAIT_MS) return apiError(req, "admin_alerts_test_wait", 429);
  lastTestAt = Date.now();
  const settings = await readAlertSettings();
  const r = await runOpsDigest({ test: true, settings });
  await auditAlertTest(gate.owner, { status: r.status, reason: r.reason });
  // Rien n'est parti : le bouton peut resservir tout de suite.
  if (r.status !== "sent") lastTestAt = 0;
  return NextResponse.json({ status: r.status, subject: r.subject ?? null, reason: r.status === "sent" ? null : r.reason ?? null }, { headers: { "cache-control": "no-store" } });
});

// Toute autre méthode : 404 comme une adresse inconnue (lib/admin/guard).
export const GET = adminNoSuchMethod;
export const PUT = adminNoSuchMethod;
export const PATCH = adminNoSuchMethod;
export const DELETE = adminNoSuchMethod;
export const OPTIONS = adminNoSuchMethod;
