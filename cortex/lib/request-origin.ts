import { headers } from "next/headers";

/** Origine de la requête, pour un poste local sans AUTH_URL (issuerFor préfère toujours AUTH_URL). */
export async function requestOrigin(): Promise<string> {
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "localhost:3000";
  const local = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host);
  return `${h.get("x-forwarded-proto") ?? (local ? "http" : "https")}://${host}`;
}

/**
 * CSRF : une Origin est-elle celle de l'app ? Derrière le proxy de Railway, l'hôte de la requête
 * est celui du conteneur : on compare aussi à l'hôte public (x-forwarded-host, Host, AUTH_URL,
 * NEXTAUTH_URL). Une Origin illisible ou absente n'est jamais « la même ».
 */
export function isSameOrigin(req: Request, origin: string | null, env: { AUTH_URL?: string; NEXTAUTH_URL?: string } = { AUTH_URL: process.env.AUTH_URL, NEXTAUTH_URL: process.env.NEXTAUTH_URL }): boolean {
  if (!origin) return false;
  const allowed = new Set([new URL(req.url).host, req.headers.get("x-forwarded-host") ?? "", req.headers.get("host") ?? ""]);
  for (const u of [env.AUTH_URL, env.NEXTAUTH_URL]) {
    if (u) try { allowed.add(new URL(u).host); } catch { /* URL invalide : ignorée */ }
  }
  allowed.delete("");
  try {
    return allowed.has(new URL(origin).host);
  } catch {
    return false;
  }
}
