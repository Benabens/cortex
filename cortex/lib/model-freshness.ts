/**
 * MODÈLE DÉPASSÉ (décision de Ben du 07/12/2026) : Cortex dit quand un modèle qu'il utilise a un
 * successeur, ou quand l'id utilisé a disparu de l'API. Une fois par jour au plus, la liste des
 * modèles (GET /v1/models, clé LLM_API_KEY) est lue et gardée dans app_meta (`model_catalog`) ;
 * pour chaque alias (opus, sonnet, haiku), l'id réellement envoyé (LLM_MODEL_* ou défaut, voir
 * lib/llm/config mapModel) est comparé au plus récent de sa famille (created_at).
 *
 * Résultat : la règle « model » du bilan (lib/ops-digest), en tête du mail, et un mail immédiat la
 * première fois qu'un nouvel id apparaît (clé `model_announced:<…>`, jamais rejouée), pas tous les
 * jours. Une liste illisible (réseau, clé refusée) ne fait aucune alerte : elle est journalisée et
 * la règle reste « non mesurée ». Hors fournisseur anthropic (dev sur claude-code), rien n'est lu.
 */
import { authGet, authRun } from "@/db/auth-store";
import { apiKey, baseUrl, defaultProviderName, LLM_MODELS, mapModel, opusAllowed } from "@/lib/llm/config";
import { log } from "@/lib/metrics";

export type ApiModel = { id: string; created_at: string };

/** Un id utilisé et ce que la liste de l'API en dit. */
export type ModelFinding = {
  /** Alias qui envoient cet id (« opus », « sonnet », « opus (aides) »…). */
  aliases: string[];
  used: string;
  /** Plus récent de la même famille, s'il est plus récent que l'id utilisé. */
  newer: ApiModel | null;
  /** L'id utilisé n'apparaît plus dans la liste. */
  gone: boolean;
};

export type Freshness =
  | { state: "off"; why: string }
  | { state: "unknown"; why: string }
  | { state: "ok"; findings: ModelFinding[]; checkedAt: string };

export const CATALOG_KEY = "model_catalog";
const ANNOUNCED_PREFIX = "model_announced:";
const DAY_MS = 86_400_000;
/** Au-delà, une liste jamais relue (échecs répétés) ne sert plus : la règle est « non mesurée ». */
const STALE_MS = 7 * DAY_MS;

const familyOf = (id: string): string | null => /^claude-([a-z]+)-/.exec(id)?.[1] ?? null;
/** L'id lui-même, ou un instantané daté (« claude-haiku-4-5 » → « claude-haiku-4-5-20251001 »). */
const isSame = (listed: string, used: string) => listed === used || (listed.startsWith(`${used}-`) && /^\d{8}$/.test(listed.slice(used.length + 1)));
const time = (m: ApiModel) => Date.parse(m.created_at) || 0;

/** Ids envoyés par alias en ce moment (fournisseur anthropic) ; un id partagé est groupé. */
export function usedModels(): Map<string, string[]> {
  const used = new Map<string, string[]>();
  const add = (alias: string, id: string) => used.set(id, [...(used.get(id) ?? []), alias]);
  for (const alias of LLM_MODELS) add(alias, mapModel(alias, "anthropic"));
  // LLM_ALLOW_OPUS=assist : les aides (drill, correction) envoient Opus, les jobs Sonnet.
  if (opusAllowed(true) && !opusAllowed(false)) add("opus (aides)", mapModel("opus", "anthropic", true));
  return used;
}

/** Comparaison pure : un constat par id utilisé qui a un successeur ou qui a disparu. */
export function modelFindings(models: ApiModel[], used: Map<string, string[]>): ModelFinding[] {
  const out: ModelFinding[] = [];
  for (const [id, aliases] of used) {
    const family = familyOf(id);
    if (!family) continue;
    const mine = models.filter((m) => isSame(m.id, id));
    const newest = models.filter((m) => familyOf(m.id) === family).reduce<ApiModel | null>((a, m) => (!a || time(m) > time(a) ? m : a), null);
    const since = mine.length ? Math.max(...mine.map(time)) : 0;
    const newer = newest && !isSame(newest.id, id) && time(newest) > since ? newest : null;
    const gone = mine.length === 0;
    if (newer || gone) out.push({ aliases, used: id, newer, gone });
  }
  return out;
}

/** « JJ/MM » à l'heure de Zurich. */
export const dayMonth = (iso: string) =>
  new Intl.DateTimeFormat("fr-FR", { timeZone: "Europe/Zurich", day: "2-digit", month: "2-digit" }).format(new Date(iso));

/** Ligne du bilan : « Modèle à mettre à jour : haiku utilise X, Y est disponible depuis le JJ/MM. » */
export function findingText(f: ModelFinding): string {
  const who = `${f.aliases.join(" et ")} ${f.aliases.length > 1 ? "utilisent" : "utilise"} ${f.used}`;
  const parts = [
    ...(f.newer ? [`${f.newer.id} est disponible depuis le ${dayMonth(f.newer.created_at)}`] : []),
    ...(f.gone ? [`${f.used} n'est plus dans la liste des modèles de l'API (retiré ?)`] : []),
  ];
  return `Modèle à mettre à jour : ${who}, ${parts.join(" ; ")}.`;
}

/** Ce qui ne s'annonce qu'une fois : l'arrivée d'un id plus récent, ou la disparition de l'id utilisé. */
export function findingKey(f: ModelFinding): string {
  return f.newer ? `new:${f.newer.id}` : `gone:${f.used}`;
}

type Catalog = { fetchedAt: string; models: ApiModel[]; attemptedAt?: string };

async function readCatalog(): Promise<Catalog | null> {
  try {
    const row = await authGet<{ value: string }>(`SELECT value FROM app_meta WHERE key = ?`, CATALOG_KEY);
    const c = row ? (JSON.parse(row.value) as Catalog) : null;
    return c && Array.isArray(c.models) ? c : null;
  } catch {
    return null;
  }
}

async function writeCatalog(c: Catalog): Promise<void> {
  await authRun(`INSERT INTO app_meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value`, CATALOG_KEY, JSON.stringify(c));
}

/** GET /v1/models, toutes les pages (le SDK les enchaîne). La clé ne sort jamais d'ici. */
async function listFromApi(): Promise<ApiModel[]> {
  const { default: Anthropic } = await import("@anthropic-ai/sdk");
  const client = new Anthropic({ apiKey: apiKey(), maxRetries: 0, timeout: 15_000, ...(baseUrl() ? { baseURL: baseUrl() } : {}) });
  const out: ApiModel[] = [];
  for await (const m of client.models.list({ limit: 1000 })) out.push({ id: m.id, created_at: m.created_at });
  return out;
}

type Deps = { now?: Date; list?: () => Promise<ApiModel[]> };

/**
 * État des modèles : relit la liste de l'API si le dernier essai a plus d'un jour (réussi ou non :
 * au plus un appel par jour), sinon s'en tient à la liste gardée. Ne lève jamais.
 */
export async function readModelFreshness(deps: Deps = {}): Promise<Freshness> {
  if (defaultProviderName() !== "anthropic") return { state: "off", why: "fournisseur autre qu'anthropic" };
  if (!apiKey()) return { state: "off", why: "LLM_API_KEY non posée" };
  const now = deps.now ?? new Date();
  let catalog = await readCatalog();
  const last = Date.parse(catalog?.attemptedAt ?? catalog?.fetchedAt ?? "") || 0;
  if (now.getTime() - last >= DAY_MS) {
    const attemptedAt = now.toISOString();
    try {
      const models = await (deps.list ?? listFromApi)();
      if (!models.length) throw new Error("liste vide");
      catalog = { fetchedAt: attemptedAt, attemptedAt, models };
    } catch (e) {
      // Silencieux : aucune alerte sur une liste illisible, seulement le journal.
      log("warn", "model_freshness.list_failed", { message: e instanceof Error ? e.message.slice(0, 200) : String(e) });
      catalog = catalog ? { ...catalog, attemptedAt } : { fetchedAt: "", attemptedAt, models: [] };
    }
    await writeCatalog(catalog).catch((e) => log("warn", "model_freshness.store_failed", { message: e instanceof Error ? e.message.slice(0, 200) : String(e) }));
  }
  const fetched = Date.parse(catalog?.fetchedAt ?? "") || 0;
  if (!catalog?.models.length || now.getTime() - fetched > STALE_MS) return { state: "unknown", why: "liste des modèles de l'API non lue" };
  return { state: "ok", findings: modelFindings(catalog.models, usedModels()), checkedAt: catalog.fetchedAt };
}

/** Clés pas encore annoncées par un mail immédiat. */
export async function unannounced(keys: string[]): Promise<Set<string>> {
  const out = new Set<string>();
  for (const k of new Set(keys)) {
    const row = await authGet<{ value: string }>(`SELECT value FROM app_meta WHERE key = ?`, `${ANNOUNCED_PREFIX}${k}`);
    if (!row) out.add(k);
  }
  return out;
}

export async function markAnnounced(keys: string[], at: Date): Promise<void> {
  for (const k of new Set(keys)) {
    await authRun(`INSERT INTO app_meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO NOTHING`, `${ANNOUNCED_PREFIX}${k}`, at.toISOString());
  }
}
