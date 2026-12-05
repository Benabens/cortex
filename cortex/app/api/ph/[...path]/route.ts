import { NextResponse } from "next/server";
import { posthogConfig } from "@/lib/analytics/posthog";
import { RELAY_MAX_BYTES, RELAY_PATHS, relayPayload } from "@/lib/analytics/posthog-relay";
import { readBodyBounded, withBodyLimit } from "@/lib/upload-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Relais des événements du navigateur vers PostHog (lib/analytics/posthog-relay) : chemins
 * d'envoi seulement (pas de drapeaux, pas de scripts distants, pas d'enregistrement de
 * session), clé du projet vérifiée, aucun en-tête du visiteur transmis. 404 sans clé.
 * Public, soumis au rate-limit du proxy.
 */
export const POST = withBodyLimit(async function POST(req: Request, ctx: { params: Promise<{ path: string[] }> }) {
  const config = posthogConfig();
  const path = (await ctx.params).path.join("/").replace(/\/+$/, "");
  if (!config || !RELAY_PATHS.has(path)) return new NextResponse(null, { status: 404 });
  if ((req.headers.get("content-encoding") ?? "").trim() || new URL(req.url).searchParams.get("compression") === "gzip-js") {
    return new NextResponse(null, { status: 415 });
  }
  const raw = new TextDecoder().decode(await readBodyBounded(req, RELAY_MAX_BYTES));
  const out = relayPayload(raw, req.headers.get("content-type") ?? "", config.key);
  if (!out.ok) return new NextResponse(null, { status: out.reason === "foreign_project" ? 403 : 400 });
  try {
    const upstream = await fetch(`${config.host}/batch/`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: out.body,
      signal: AbortSignal.timeout(5_000),
    });
    return new NextResponse(null, { status: upstream.ok ? 200 : 502 });
  } catch {
    return new NextResponse(null, { status: 502 });
  }
});
