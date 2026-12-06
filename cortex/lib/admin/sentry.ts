/**
 * CONSOLE ADMIN — lecture Sentry (API REST), côté serveur seulement, facultative.
 *
 * Piloté par l'env : SENTRY_API_TOKEN (jeton personnel, droits event:read et project:read,
 * jamais exposé au navigateur), SENTRY_ORG, SENTRY_PROJECT, SENTRY_API_HOST (défaut sentry.io ;
 * https://de.sentry.io pour une organisation hébergée en UE). Sans jeton, la page santé dit ce qui
 * manque et garde le lien vers Sentry ; une panne Sentry n'arrête jamais une page. Les messages
 * d'erreur sont fixes : jamais le jeton, jamais la réponse brute.
 */

type Env = { SENTRY_API_TOKEN?: string; SENTRY_ORG?: string; SENTRY_PROJECT?: string; SENTRY_API_HOST?: string };
export type SentryConfig = { ok: true; token: string; org: string; project: string; host: string } | { ok: false; missing: string[] };
export type SentryIssue = { shortId: string; title: string; culprit: string | null; level: string; /** null : Sentry n'a pas donné les tranches 24 h. */ events24h: number | null; users: number; lastSeen: number | null; url: string | null };
export type SentryRead = { ok: true; /** null sans en-tête X-Hits : le total n'est pas connu. */ unresolved: number | null; issues: SentryIssue[] } | { ok: false; error: string };

const DEFAULT_HOST = "https://sentry.io";
const SLUG = /^[a-z0-9][a-z0-9_-]*$/;

const processEnv = (): Env => ({
  SENTRY_API_TOKEN: process.env.SENTRY_API_TOKEN,
  SENTRY_ORG: process.env.SENTRY_ORG,
  SENTRY_PROJECT: process.env.SENTRY_PROJECT,
  SENTRY_API_HOST: process.env.SENTRY_API_HOST,
});

export function sentryConfig(env: Env = processEnv()): SentryConfig {
  const token = env.SENTRY_API_TOKEN?.trim() ?? "";
  const org = env.SENTRY_ORG?.trim() ?? "";
  const project = env.SENTRY_PROJECT?.trim() ?? "";
  const missing = [...(token ? [] : ["SENTRY_API_TOKEN"]), ...(SLUG.test(org) ? [] : ["SENTRY_ORG"]), ...(SLUG.test(project) ? [] : ["SENTRY_PROJECT"])];
  if (missing.length) return { ok: false, missing };
  const host = env.SENTRY_API_HOST?.trim().replace(/\/+$/, "");
  return { ok: true, token, org, project, host: host && /^https:\/\/[^/]+$/.test(host) ? host : DEFAULT_HOST };
}

const httpsUrl = (v: unknown) => (typeof v === "string" && /^https:\/\/[^\s"<>]+$/.test(v) ? v : null);
const stamp = (v: unknown) => {
  const t = typeof v === "string" ? Date.parse(v) : NaN;
  return Number.isFinite(t) ? t : null;
};

function toIssue(raw: Record<string, unknown>): SentryIssue {
  const stats = (raw.stats as Record<string, unknown> | undefined)?.["24h"];
  const events24h = Array.isArray(stats) ? stats.reduce((s: number, p) => s + (Array.isArray(p) && Number.isFinite(Number(p[1])) ? Number(p[1]) : 0), 0) : null;
  return {
    shortId: String(raw.shortId ?? raw.id ?? "?"),
    title: String(raw.title ?? "(sans titre)").slice(0, 200),
    culprit: typeof raw.culprit === "string" && raw.culprit ? raw.culprit.slice(0, 200) : null,
    level: typeof raw.level === "string" ? raw.level : "error",
    events24h,
    users: Number.isFinite(Number(raw.userCount)) ? Number(raw.userCount) : 0,
    lastSeen: stamp(raw.lastSeen),
    url: httpsUrl(raw.permalink),
  };
}

/** Les problèmes non résolus les plus fréquents des dernières 24 h (8 au plus). */
export async function readSentryIssues(
  cfg: Extract<SentryConfig, { ok: true }>,
  opts: { fetch?: typeof globalThis.fetch; timeoutMs?: number } = {},
): Promise<SentryRead> {
  const doFetch = opts.fetch ?? globalThis.fetch;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), opts.timeoutMs ?? 8000);
  const qs = new URLSearchParams({ query: "is:unresolved", statsPeriod: "24h", sort: "freq", limit: "8" });
  try {
    const res = await doFetch(`${cfg.host}/api/0/projects/${cfg.org}/${cfg.project}/issues/?${qs}`, {
      headers: { authorization: `Bearer ${cfg.token}` },
      signal: ctl.signal,
      cache: "no-store",
    });
    if (!res.ok) return { ok: false, error: `Sentry a répondu HTTP ${res.status}` };
    const body = (await res.json().catch(() => null)) as unknown;
    if (!Array.isArray(body)) return { ok: false, error: "réponse Sentry illisible" };
    const issues = body.filter((x): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x)).map(toIssue);
    const header = res.headers.get("x-hits");
    const hits = header === null ? NaN : Number(header);
    return { ok: true, unresolved: Number.isFinite(hits) && hits >= issues.length ? hits : null, issues };
  } catch (e) {
    const aborted = ctl.signal.aborted || (e instanceof Error && e.name === "AbortError");
    return { ok: false, error: aborted ? "Sentry : délai dépassé" : "Sentry injoignable" };
  } finally {
    clearTimeout(timer);
  }
}
