/**
 * PAYS D'UN VISITEUR, sans adresse IP : on lit d'abord le code que pose une plateforme
 * devant l'app (Cloudflare, Vercel, CloudFront, ou un en-tête x-country posé par un proxy),
 * sinon la région de la langue préférée du navigateur (fr-CH → CH). Rien n'est déduit de
 * l'IP et l'IP n'est pas gardée : le résultat est une indication, pas une localisation.
 * Codes spéciaux de Cloudflare (XX inconnu, T1 Tor) et valeurs malformées : null.
 */
const PLATFORM_HEADERS = ["cf-ipcountry", "x-vercel-ip-country", "cloudfront-viewer-country", "x-country"];

export type CountryGuess = { country: string; source: "platform" | "language" };

export function countryFromHeaders(h: Pick<Headers, "get">): CountryGuess | null {
  for (const name of PLATFORM_HEADERS) {
    const v = h.get(name)?.trim().toUpperCase();
    if (v && /^[A-Z]{2}$/.test(v) && v !== "XX" && v !== "T1") return { country: v, source: "platform" };
  }
  // Première langue qui porte une région : « fr-CH,fr;q=0.9 » → CH. Les régions numériques (es-419) ne sont pas des pays.
  for (const part of (h.get("accept-language") ?? "").split(",")) {
    const tag = part.split(";")[0]?.trim() ?? "";
    const region = tag.split(/[-_]/).slice(1).find((s) => /^[A-Za-z]{2}$/.test(s));
    if (region) return { country: region.toUpperCase(), source: "language" };
  }
  return null;
}
