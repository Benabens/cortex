/**
 * RELAIS POSTHOG (app/api/ph) — le navigateur poste ses événements à sa propre origine ;
 * le serveur les relaie au projet configuré, depuis SON adresse : l'IP du visiteur
 * n'atteint jamais PostHog, ni ses cookies, ni son navigateur (en-têtes non transmis).
 *
 * Le corps est relu et réécrit, pas transmis tel quel : JSON (posthog-js sans compression,
 * cf. components/ProductAnalytics) ou base64 (envoi « beacon » à la fermeture d'onglet).
 * Chaque événement doit porter la clé du projet configuré — comme le tunnel Sentry, une
 * XSS ne peut rien envoyer vers un projet à elle — et reçoit $geoip_disable (l'IP vue par
 * PostHog est celle du serveur : la géolocaliser serait faux). Gzip refusé (illisible ici).
 */

export const RELAY_PATHS = new Set(["e", "i/v0/e", "batch", "capture"]);
export const RELAY_MAX_BYTES = 256 * 1024;

type Event = { properties?: Record<string, unknown>; token?: unknown; api_key?: unknown; [k: string]: unknown };
export type RelayResult = { ok: true; body: string; events: number } | { ok: false; reason: "unreadable" | "foreign_project" | "empty" };

function decode(raw: string, contentType: string): unknown {
  const text = raw.trim();
  if (contentType.includes("application/json") || text.startsWith("{") || text.startsWith("[")) return JSON.parse(text);
  // Formulaire « data=<base64> » ou base64 nu (beacon, text/plain).
  const b64 = text.startsWith("data=") ? decodeURIComponent(text.slice(5)) : text;
  if (!/^[A-Za-z0-9+/=_-]+$/.test(b64)) throw new Error("not base64");
  return JSON.parse(Buffer.from(b64, "base64").toString("utf8"));
}

const EMAIL = /[A-Za-z0-9._%+-]+(?:@|%40)[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

/**
 * Propriétés nettoyées, à toute profondeur : une URL perd ses paramètres et son ancre (une page
 * comme /verify-request?email=… ou un retour OAuth ?code=… les porte), et toute adresse
 * e-mail restante est masquée. Jamais d'e-mail chez PostHog, même par l'adresse d'une page.
 */
function scrub(v: unknown, depth = 0): unknown {
  if (typeof v === "string") {
    let out = v;
    if (/^https?:\/\//i.test(out)) {
      try {
        const u = new URL(out);
        out = `${u.origin}${u.pathname}`;
      } catch {
        out = out.split(/[?#]/)[0];
      }
    }
    return out.replace(EMAIL, "[e-mail]");
  }
  if (depth > 4 || v === null || typeof v !== "object") return v;
  if (Array.isArray(v)) return v.map((x) => scrub(x, depth + 1));
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, scrub(x, depth + 1)]));
}

export function relayPayload(raw: string, contentType: string, key: string): RelayResult {
  let data: unknown;
  try {
    data = decode(raw, contentType.toLowerCase());
  } catch {
    return { ok: false, reason: "unreadable" };
  }
  if (!data || typeof data !== "object") return { ok: false, reason: "unreadable" };
  const top = data as { batch?: unknown; api_key?: unknown; sent_at?: unknown };
  const events: Event[] = Array.isArray(data) ? data : Array.isArray(top.batch) ? top.batch : [data as Event];
  if (!events.length) return { ok: false, reason: "empty" };
  for (const e of events) {
    if (!e || typeof e !== "object") return { ok: false, reason: "unreadable" };
    const token = e.properties?.token ?? e.token ?? e.api_key ?? top.api_key;
    if (token !== key) return { ok: false, reason: "foreign_project" };
  }
  const clean = events.map((e) => ({ ...e, properties: { ...(scrub(e.properties ?? {}) as Record<string, unknown>), $geoip_disable: true, $ip: null } }));
  const body = JSON.stringify({ api_key: key, batch: clean, ...(typeof top.sent_at === "string" ? { sent_at: top.sent_at } : {}) });
  return { ok: true, body, events: clean.length };
}
