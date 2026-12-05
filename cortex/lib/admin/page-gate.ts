import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { adminViewer } from "./access";

/**
 * Porte des pages /admin/* : 404 pour tout autre compte. Appelée par le layout ET par chaque page :
 * une navigation côté client peut ne rendre que la page, sans repasser par le layout.
 */
export async function requireAdminPage(): Promise<string> {
  // Utilisateur posé par proxy.ts (en-tête interne, retiré des requêtes entrantes) ; sans auth : « owner ».
  const user = (await headers()).get("x-cortex-user") ?? "owner";
  const owner = await adminViewer(user);
  if (!owner) notFound();
  return owner;
}

type Params = Record<string, string | string[] | undefined>;

/** Lien de la console qui garde l'état de l'URL (période, comparaison, métrique) en changeant une partie. */
export function adminHref(path: string, params: Params, patch: Record<string, string | null> = {}): string {
  const q = new URLSearchParams();
  for (const k of ["p", "cmp", "m"]) {
    const v = params[k];
    const s = Array.isArray(v) ? v[0] : v;
    if (s) q.set(k, s);
  }
  for (const [k, v] of Object.entries(patch)) {
    if (v === null) q.delete(k);
    else q.set(k, v);
  }
  const s = q.toString();
  return s ? `${path}?${s}` : path;
}
