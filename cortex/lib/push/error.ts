import { NextResponse } from "next/server";
import { requestLocale } from "@/lib/i18n/api-error";
import { errorText, userError, type UserError } from "@/lib/i18n/user-error";

/**
 * RÉPONSES DE /api/push/ (docs/PUSH.md) — une seule forme d'erreur, `{ error, message, params? }` :
 * `error` est un code stable, `message` la phrase dans la langue de la requête. Sans base de données :
 * le proxy répond ses refus de débit avec la même forme.
 */
export function pushJson(body: unknown, status = 200): NextResponse {
  return NextResponse.json(body, { status, headers: { "cache-control": "no-store" } });
}

export function pushError(req: Request, e: UserError, status: number): NextResponse {
  const err = userError(e.code, e.params);
  const res = pushJson({ error: err.code, message: errorText(requestLocale(req), err), ...(err.params ? { params: err.params } : {}) }, status);
  if (status === 401) res.headers.set("www-authenticate", 'Bearer realm="cortex push"');
  if (status === 429) res.headers.set("retry-after", "60");
  return res;
}
