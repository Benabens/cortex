import { NextResponse } from "next/server";
import { SourceError } from "@/lib/course-source";
import { UserFacingError, errorText } from "@/lib/i18n/user-error";
import { log } from "@/lib/metrics";
import { UploadError, receiptMessage, receiveUpload } from "@/lib/method/upload";
import { UPLOAD_LIMITS, readBodyBounded, readFormData } from "@/lib/upload-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * RÉCEPTION D'UN FICHIER PAR TICKET (lib/method/upload, outil MCP request_upload) — sans
 * session : le secret à usage unique du chemin est la seule autorisation, et la route ne
 * sert qu'à déposer, jamais à lire. CORS ouvert (« * », sans cookie ni identifiant) : un
 * assistant qui pilote le navigateur de l'étudiant envoie depuis la page de la plateforme
 * de cours, d'une autre origine. Réponses en anglais (textes dans lib/method/upload et
 * errorText("en")) : c'est l'assistant qui les lit, comme les sorties des outils MCP.
 * Pas de `withBodyLimit` : il rendrait le 413 dans la langue du navigateur et SANS les en-têtes
 * CORS (illisible depuis une autre origine) ; PayloadTooLarge est un UserFacingError, traité ici.
 */

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "PUT, POST, OPTIONS",
  "access-control-allow-headers": "content-type",
  "access-control-max-age": "600",
};

function reply(status: number, body: Record<string, unknown>): NextResponse {
  return NextResponse.json(body, { status, headers: { ...CORS, "cache-control": "no-store" } });
}

async function handle(req: Request, token: string): Promise<NextResponse> {
  const multipart = (req.headers.get("content-type") ?? "").toLowerCase().startsWith("multipart/form-data");
  try {
    const r = await receiveUpload(token, async (max) => {
      if (multipart) {
        const form = await readFormData(req, UPLOAD_LIMITS.source);
        const f = form.get("file");
        return f instanceof File && f.size > 0 ? { data: Buffer.from(await f.arrayBuffer()), contentType: f.type || "application/octet-stream" } : null;
      }
      const bytes = await readBodyBounded(req, max);
      return { data: Buffer.from(bytes), contentType: req.headers.get("content-type") || "application/octet-stream" };
    });
    log("info", "upload.received", { folder: r.folder, bytes: r.bytes, indexing: r.indexing });
    return reply(201, { ok: true, file: r.name, folder: r.folder, bytes: r.bytes, indexing: r.indexing, message: receiptMessage(r) });
  } catch (e) {
    if (e instanceof UploadError) return reply(e.status, { ok: false, error: e.code, message: e.message });
    if (e instanceof SourceError) return reply(e.status, { ok: false, error: e.code, message: errorText("en", e) });
    if (e instanceof UserFacingError) return reply(e.status, { ok: false, error: e.code, message: errorText("en", e) });
    throw e;
  }
}

export async function PUT(req: Request, ctx: { params: Promise<{ token: string }> }) {
  return handle(req, (await ctx.params).token);
}

export async function POST(req: Request, ctx: { params: Promise<{ token: string }> }) {
  return handle(req, (await ctx.params).token);
}

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS });
}
