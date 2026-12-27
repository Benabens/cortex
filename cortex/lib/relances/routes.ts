import { authGet } from "@/db/auth-store";
import { publicOrigin } from "@/lib/public-url";
import { isSameOrigin } from "@/lib/request-origin";
import { readText } from "@/lib/upload-limit";
import { humanClick } from "./engine";
import { readClickToken, readUnsubToken, type UnsubCategory } from "./links";
import { noteClickPath, readSend, recordSendEvent, savePrefs, type PrefsPatch } from "./store";

/**
 * RELANCES, les deux routes publiques des mails (sans session, publiques dans proxy.ts) :
 *  - le clic : jeton signé → chemin INTERNE (jamais une autre adresse), clic daté ; un clic de
 *    robot (quelques secondes après la livraison) est gardé à part par le store et ne compte pas ;
 *  - la désinscription : un GET (scanner de lien, aperçu) mène à la page de confirmation sans rien
 *    changer ; seul un POST désinscrit (formulaire de la page, ou désinscription en un clic de la
 *    messagerie, RFC 8058 « List-Unsubscribe=One-Click »). Le jeton signé est l'autorisation.
 * Pas de suivi des ouvertures.
 */

type Env = Partial<Record<string, string | undefined>>;
type Deps = { env?: Env; now?: number };

const PATCH: Record<UnsubCategory, PrefsPatch> = { conseil: { tipsOff: true }, rappel: { remindersOff: true }, offre: { offersOff: true } };

function originOf(req: Request, env: Env): string {
  return publicOrigin(env) ?? new URL(req.url).origin;
}

function seeOther(location: string): Response {
  return new Response(null, { status: 303, headers: { location, "cache-control": "no-store", "referrer-policy": "no-referrer" } });
}

export async function clickEndpoint(req: Request, deps: Deps = {}): Promise<Response> {
  const env = deps.env ?? process.env;
  const now = deps.now ?? Date.now();
  const origin = originOf(req, env);
  const link = readClickToken(new URL(req.url).searchParams.get("t") ?? "", env);
  const target = link ? new URL(link.path, origin) : null;
  if (!link || !target || target.origin !== origin) return seeOther(`${origin}/`);
  // HEAD : aperçu de lien d'une messagerie ou d'un scanner, jamais un clic.
  if (req.method === "GET") {
    const row = await readSend(link.key);
    if (row?.status === "sent") {
      await recordSendEvent(link.key, "clicked", now);
      const human = row.sentAt !== null && humanClick({ key: row.key, rule: row.rule, sentAt: row.sentAt, deliveredAt: row.deliveredAt, clickedAt: now });
      if (human) await noteClickPath(link.key, link.path);
    }
  }
  return seeOther(target.href);
}

export async function unsubscribeEndpoint(req: Request, deps: Deps = {}): Promise<Response> {
  const env = deps.env ?? process.env;
  const now = deps.now ?? Date.now();
  const origin = originOf(req, env);
  const queryToken = new URL(req.url).searchParams.get("t") ?? "";
  if (req.method !== "POST") return seeOther(`${origin}/desinscription?t=${encodeURIComponent(queryToken)}`);

  const form = new URLSearchParams(await readText(req, 8 * 1024));
  const oneClick = form.get("List-Unsubscribe") === "One-Click";
  // Le formulaire de la page vient de l'app ; la désinscription en un clic, elle, vient des serveurs de la messagerie.
  const from = req.headers.get("origin");
  if (!oneClick && from && !isSameOrigin(req, from, { AUTH_URL: env.AUTH_URL, NEXTAUTH_URL: env.NEXTAUTH_URL })) {
    return Response.json({ error: "origin_forbidden" }, { status: 403 });
  }
  const token = queryToken || form.get("t") || "";
  const link = readUnsubToken(token, env);
  if (!link) return Response.json({ error: "link_invalid" }, { status: 400 });
  // Un compte supprimé n'a plus de lignes de relances : on n'en recrée pas.
  if (await authGet<{ id: string }>(`SELECT id FROM users WHERE id = ?`, link.userId)) {
    await savePrefs(link.userId, PATCH[link.category], now);
  }
  return oneClick ? Response.json({ ok: true }) : seeOther(`${origin}/desinscription?t=${encodeURIComponent(token)}&fait=1`);
}
