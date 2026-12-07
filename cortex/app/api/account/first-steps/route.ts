import { NextRequest, NextResponse } from "next/server";
import { apiError } from "@/lib/i18n/api-error";
import { firstSteps, hideFirstSteps } from "@/lib/onboarding/first-steps";
import { useUser } from "@/lib/req";
import { readJson, withBodyLimit } from "@/lib/upload-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Liste « Premiers pas » de l'Accueil (lib/onboarding/first-steps) : lecture, et masquage pour toujours. */
export async function GET(req: NextRequest) {
  const userId = useUser(req);
  return NextResponse.json(await firstSteps(userId), { headers: { "cache-control": "no-store" } });
}

export const POST = withBodyLimit(async function POST(req: NextRequest) {
  const userId = useUser(req);
  const body = ((await readJson(req, {})) ?? {}) as { hidden?: unknown };
  if (body.hidden !== true) return apiError(req, "first_steps_invalid", 400);
  await hideFirstSteps(userId);
  return NextResponse.json({ ok: true });
});
