/**
 * CONSOLE ADMIN — lecture PostHog (API HogQL), côté serveur seulement.
 *
 * Piloté par l'env : POSTHOG_PERSONAL_API_KEY (clé personnelle, droit query:read, jamais
 * exposée au navigateur), POSTHOG_PROJECT_ID, POSTHOG_API_HOST (défaut : l'hôte UE). Sans clé,
 * la console dit ce qui manque et garde ses chiffres de la base ; une panne PostHog n'arrête
 * jamais une page. Le message d'erreur ne reprend ni la clé ni la réponse brute.
 */
import { POSTHOG_UI_HOST } from "@/lib/analytics/posthog";

type Env = { POSTHOG_PERSONAL_API_KEY?: string; POSTHOG_PROJECT_ID?: string; POSTHOG_API_HOST?: string };
export type PosthogQueryConfig = { ok: true; key: string; projectId: string; host: string } | { ok: false; missing: string[] };
export type HogqlResult = { ok: true; rows: Array<Record<string, unknown>> } | { ok: false; error: string };

const processEnv = (): Env => ({
  POSTHOG_PERSONAL_API_KEY: process.env.POSTHOG_PERSONAL_API_KEY,
  POSTHOG_PROJECT_ID: process.env.POSTHOG_PROJECT_ID,
  POSTHOG_API_HOST: process.env.POSTHOG_API_HOST,
});

export function posthogQueryConfig(env: Env = processEnv()): PosthogQueryConfig {
  const key = env.POSTHOG_PERSONAL_API_KEY?.trim() ?? "";
  const projectId = env.POSTHOG_PROJECT_ID?.trim() ?? "";
  const missing = [...(key ? [] : ["POSTHOG_PERSONAL_API_KEY"]), ...(/^\d+$/.test(projectId) ? [] : ["POSTHOG_PROJECT_ID"])];
  if (missing.length) return { ok: false, missing };
  const host = env.POSTHOG_API_HOST?.trim().replace(/\/+$/, "");
  return { ok: true, key, projectId, host: host && /^https:\/\/[^/]+$/.test(host) ? host : POSTHOG_UI_HOST };
}

export async function runHogql(
  cfg: Extract<PosthogQueryConfig, { ok: true }>,
  query: string,
  opts: { fetch?: typeof globalThis.fetch; timeoutMs?: number } = {},
): Promise<HogqlResult> {
  const doFetch = opts.fetch ?? globalThis.fetch;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), opts.timeoutMs ?? 8000);
  try {
    const res = await doFetch(`${cfg.host}/api/projects/${cfg.projectId}/query/`, {
      method: "POST",
      headers: { authorization: `Bearer ${cfg.key}`, "content-type": "application/json" },
      body: JSON.stringify({ query: { kind: "HogQLQuery", query } }),
      signal: ctl.signal,
      cache: "no-store",
    });
    if (!res.ok) return { ok: false, error: `PostHog a répondu HTTP ${res.status}` };
    const body = (await res.json().catch(() => null)) as { columns?: unknown; results?: unknown } | null;
    if (!body || !Array.isArray(body.columns) || !Array.isArray(body.results)) return { ok: false, error: "réponse PostHog illisible" };
    const cols = body.columns.map(String);
    const rows = body.results.filter(Array.isArray).map((r) => Object.fromEntries(cols.map((c, i) => [c, (r as unknown[])[i]])));
    return { ok: true, rows };
  } catch (e) {
    const aborted = ctl.signal.aborted || (e instanceof Error && e.name === "AbortError");
    return { ok: false, error: aborted ? "PostHog : délai dépassé" : "PostHog injoignable" };
  } finally {
    clearTimeout(timer);
  }
}
