import { apiError } from "@/lib/i18n/api-error";
import { useUser } from "@/lib/req";
import { adminViewer } from "./access";
import { isSameOrigin } from "@/lib/request-origin";

/**
 * Porte commune des routes /api/admin/* : rend l'id du propriétaire, ou la réponse 404 à renvoyer
 * telle quelle (jamais 403 : rien ne révèle qu'il y a une console à trouver, cf. lib/admin/access).
 */
export async function adminGate(req: Request): Promise<{ owner: string } | { denied: Response }> {
  const owner = await adminViewer(useUser(req));
  return owner ? { owner } : { denied: apiError(req, "not_found", 404) };
}

/**
 * Porte des routes qui ÉCRIVENT (crédits offerts) : propriétaire, puis même origine exigée
 * (Origin présent et égal à l'hôte public ; un navigateur l'envoie toujours sur un POST fetch)
 * et corps JSON (un formulaire d'un autre site ne peut pas en envoyer sans pré-requête CORS).
 * Le refus d'origine n'est montré qu'au propriétaire : 403 n'apprend rien aux autres.
 */
export async function adminWriteGate(req: Request): Promise<{ owner: string } | { denied: Response }> {
  const gate = await adminGate(req);
  if ("denied" in gate) return gate;
  if (!isSameOrigin(req, req.headers.get("origin"))) return { denied: apiError(req, "origin_forbidden", 403) };
  if (!(req.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json")) return { denied: apiError(req, "json_body_expected", 415) };
  return gate;
}

/**
 * Méthode qu'une route de la console n'a pas : 404, comme une adresse qui n'existe pas, pour tout
 * compte. Sans ces exports, Next répondrait 405 (et OPTIONS listerait les méthodes), ce qui dirait
 * à un compte quelconque que la route existe.
 */
export function adminNoSuchMethod(req: Request): Response {
  return apiError(req, "not_found", 404);
}
