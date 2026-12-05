import { apiError } from "@/lib/i18n/api-error";
import { useUser } from "@/lib/req";
import { adminViewer } from "./access";

/**
 * Porte commune des routes /api/admin/* : rend l'id du propriétaire, ou la réponse 404 à renvoyer
 * telle quelle (jamais 403 : rien ne révèle qu'il y a une console à trouver, cf. lib/admin/access).
 */
export async function adminGate(req: Request): Promise<{ owner: string } | { denied: Response }> {
  const owner = await adminViewer(useUser(req));
  return owner ? { owner } : { denied: apiError(req, "not_found", 404) };
}
