import { apiError } from "@/lib/i18n/api-error";
import { useUser } from "@/lib/req";
import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Signalements de tous les comptes : réservé au propriétaire de l'instance (404 sinon, rien à deviner). */
export async function GET(req: Request) {
  useUser(req); // sans lui, isOwner() juge « owner » et non le compte connecté
  const { isOwner } = await import("@/lib/billing/owner");
  if (!(await isOwner())) return apiError(req, "not_found", 404);
  const { listReports, REASON_LABELS } = await import("@/lib/question-reports");
  const reports = await listReports(200);
  return NextResponse.json({ reports: reports.map((r) => ({ ...r, reasonLabel: REASON_LABELS[r.reason] ?? r.reason })) });
}
