import { isGuardedDeployment } from "@/lib/boot-guards";
import { currentCourse } from "@/db/client";
import { currentUser } from "@/db/context";
import { authAll, authGet, authInsert, authRun } from "@/db/auth-store";
import { nowStr } from "@/db/q";
import { log } from "@/lib/metrics";
import { LlmError } from "@/lib/llm/types";
import { defaultProviderName } from "@/lib/llm/config";
import { guardsActive, floatLimit } from "./env";
import type { GateIssue } from "./guards";
import { isOwner } from "./owner";
import { ownerAlertBlocker } from "./owner-alert";
import { currentJob } from "./usage-context";
import { alertSpendThresholds, resetSpendAlerts } from "./spend-alerts";
import { alertAccountHourSpend, resetAccountSpendAlerts } from "./account-spend-alerts";
import { DELTA_CENTI, GENERATION_DEBIT_SQL, INCLUDED_AID_PROOF_SQL, creditCost, nothingDebited } from "./credits";
import { userError } from "@/lib/i18n/user-error";
import { FREE_TOOL_USER, freeToolLimits } from "@/lib/exam-topics/config";

/**
 * COMPTAGE DE COÛT + KILL-SWITCH.
 *
 * Chaque appel LLM d'un provider PAYANT (anthropic / openai-compatible) est
 * loggé dans la table GLOBALE `llm_usage` (store auth : data/auth.db en
 * sqlite, schéma public en Postgres — cross-tenant, survit aux redémarrages)
 * avec son coût estimé (tokens × tarif du modèle).
 *
 * SPEND_CAP_USD : plafond de dépense GLOBAL du MOIS CALENDAIRE en cours (UTC),
 * remis à zéro le 1er — le FUSIBLE ultime, propriétaire compris, à régler au
 * plafond de la console Anthropic (la dépense non couverte par un paiement est
 * en outre bornée au lancement : lib/billing/budget). Atteint → tout nouvel appel payant est refusé par une
 * LlmError code "SPEND_CAP" (message clair, jamais un 502 générique) ; le
 * providers CLI locaux (claude-code et codex-cli) ne sont JAMAIS bloqués ni comptés
 * (comportement historique intact).
 */

/** Tarifs USD par MTok {in, out, lecture cache, écriture cache} — id de modèle → tarif.
 *  Source : platform.claude.com/docs/en/about-claude/pricing et les pages des modèles, vérifiée le
 *  28/12/2026 (Opus 5.6 et Sonnet 5.6 au prix des 5.5). Un id ne prend une ligne que s'il est l'id
 *  EXACT, ou son instantané daté (« claude-haiku-4-5-20251001 ») : un modèle qui n'a pas sa ligne
 *  (futur « claude-opus-7 », faute de frappe) prend le tarif le plus cher de la grille, Opus 4 / 4.1
 *  (15 / 75) (on SURestime,
 *  signalé une fois) au lieu de la ligne générique de sa famille, qui le sous-compterait. Les lignes
 *  des modèles retirés de Cortex restent pour l'historique de llm_usage.
 *  Fable et Mythos restent comptés au tarif de Fable 5 (10 / 50) : Fable 5.2 (8 / 40) y est
 *  surestimé, jamais sous-compté.
 *  Écriture du cache 5 min = 1,25× l'entrée ; lecture = 0,1× l'entrée, sauf Opus et Sonnet 5.5 / 5.6
 *  (0,05×). Haiku 5.5 a deux paliers : un appel dont le prompt (entrée + lectures + écritures de
 *  cache) dépasse 100 000 tokens paie TOUT l'appel au palier haut (`long`). */
type Rate = { inPerM: number; outPerM: number; cacheReadPerM: number; cacheWritePerM: number };
type PriceLine = Rate & { ids: string[]; family?: string; long?: { overTokens: number } & Rate };
const PRICING_DATE = "2026-12-28";
const OPUS_55: Rate = { inPerM: 4, outPerM: 20, cacheReadPerM: 0.2, cacheWritePerM: 5 };
const SONNET_55: Rate = { inPerM: 2, outPerM: 10, cacheReadPerM: 0.1, cacheWritePerM: 2.5 };
const PRICING: PriceLine[] = [
  // Familles entières au tarif le plus haut : tout id de la famille (même futur) y est surestimé.
  { ids: [], family: "claude-fable", inPerM: 10, outPerM: 50, cacheReadPerM: 1, cacheWritePerM: 12.5 },
  { ids: [], family: "claude-mythos", inPerM: 10, outPerM: 50, cacheReadPerM: 1, cacheWritePerM: 12.5 },
  { ids: ["claude-opus-5-6", "claude-opus-5-5"], ...OPUS_55 },
  // Opus 4 et 4.1 : lignes historiques possibles, et le tarif le plus cher de la doc (donc celui d'un id inconnu).
  { ids: ["claude-opus-4-1", "claude-opus-4"], inPerM: 15, outPerM: 75, cacheReadPerM: 1.5, cacheWritePerM: 18.75 },
  { ids: ["claude-opus-5", "claude-opus-4-8", "claude-opus-4-7", "claude-opus-4-6", "claude-opus-4-5"], inPerM: 5, outPerM: 25, cacheReadPerM: 0.5, cacheWritePerM: 6.25 },
  { ids: ["claude-sonnet-5-6", "claude-sonnet-5-5"], ...SONNET_55 },
  { ids: ["claude-sonnet-5"], inPerM: 2, outPerM: 10, cacheReadPerM: 0.2, cacheWritePerM: 2.5 },
  { ids: ["claude-sonnet-4-6", "claude-sonnet-4-5", "claude-sonnet-4"], inPerM: 3, outPerM: 15, cacheReadPerM: 0.3, cacheWritePerM: 3.75 },
  {
    ids: ["claude-haiku-5-5"], inPerM: 0.1, outPerM: 0.5, cacheReadPerM: 0.01, cacheWritePerM: 0.125,
    long: { overTokens: 100_000, inPerM: 0.5, outPerM: 2.5, cacheReadPerM: 0.05, cacheWritePerM: 0.625 },
  },
  { ids: ["claude-haiku-4-5"], inPerM: 1, outPerM: 5, cacheReadPerM: 0.1, cacheWritePerM: 1.25 },
];
/** L'id exact ou son instantané daté (id + « -AAAAMMJJ »). */
const sameModel = (model: string, id: string) => model === id || (model.startsWith(`${id}-`) && /^\d{8}$/.test(model.slice(id.length + 1)));
// Inconnu → le tarif LE PLUS CHER de la grille (jamais sous-compté), signalé une fois par modèle.
const FALLBACK_RATE = PRICING.reduce((a, b) => (b.outPerM > a.outPerM ? b : a));
const unknownRateWarned = new Set<string>();

const rateOnly = (r: Rate): Rate => ({ inPerM: r.inPerM, outPerM: r.outPerM, cacheReadPerM: r.cacheReadPerM, cacheWritePerM: r.cacheWritePerM });

/** Tarif d'un modèle ; `promptTokens` (entrée + cache) choisit le palier quand le modèle en a deux. */
export function rateFor(model: string, promptTokens = 0): Rate {
  const hit = PRICING.find((p) => (p.family ? model.startsWith(p.family) : p.ids.some((id) => sameModel(model, id))));
  if (hit) return hit.long && promptTokens > hit.long.overTokens ? hit.long : rateOnly(hit);
  if (!unknownRateWarned.has(model)) {
    unknownRateWarned.add(model);
    log("warn", "usage.unknown_model_rate", { model, appliedRate: FALLBACK_RATE.family ?? FALLBACK_RATE.ids[0], pricingDate: PRICING_DATE });
  }
  return rateOnly(FALLBACK_RATE);
}

/** Coût USD d'un appel, cache compris. Entrées « pleines » facturées au tarif
 *  d'entrée, lectures/écritures de cache à leur tarif dédié. */
export function estimateCostUsd(
  model: string,
  tokensIn?: number,
  tokensOut?: number,
  cacheRead?: number,
  cacheWrite?: number,
): number {
  const r = rateFor(model, (tokensIn ?? 0) + (cacheRead ?? 0) + (cacheWrite ?? 0));
  return (
    ((tokensIn ?? 0) / 1_000_000) * r.inPerM +
    ((tokensOut ?? 0) / 1_000_000) * r.outPerM +
    ((cacheRead ?? 0) / 1_000_000) * r.cacheReadPerM +
    ((cacheWrite ?? 0) / 1_000_000) * r.cacheWritePerM
  );
}

/** Les providers dont les appels coûtent de l'argent réel. */
export function isPaidProvider(provider: string): boolean {
  return provider !== "claude-code" && provider !== "codex-cli";
}

/**
 * Le comptage d'usage est-il actif ? On écrit `llm_usage` dans toute vraie
 * déploiement (AUTH ou BILLING) — pour MESURER, y compris le provider gratuit
 * claude-code — mais JAMAIS en dev €0 nu (aucune variable → aucun fichier créé,
 * invariant n°1). Opt-in local possible via CORTEX_TRACK_USAGE=1.
 */
export function usageTrackingActive(): boolean {
  return guardsActive() || process.env.CORTEX_TRACK_USAGE === "1";
}

/** Enregistre un appel (best-effort : ne casse JAMAIS l'appel LLM). */
export async function recordUsage(u: {
  provider: string;
  model: string;
  tokensIn?: number;
  tokensOut?: number;
  cacheRead?: number;
  cacheWrite?: number;
  latencyMs?: number;
  callSite?: string | null;
  jobId?: string | null;
  attempt?: number;
  /** Appel échoué après envoi : tokens ESTIMÉS (le fournisseur a facturé, pas de compteur retourné). */
  estimated?: boolean;
}): Promise<void> {
  const paid = isPaidProvider(u.provider);
  // Un appel PAYANT coûte de l'argent réel → toujours loggé (même en dev, si
  // quelqu'un configure explicitement un provider API). Le provider GRATUIT
  // (claude-code) n'est loggé qu'en déploiement gardé ou opt-in — sinon le dev
  // €0 nu créerait un store (invariant n°1).
  if (!paid && !usageTrackingActive()) return;
  try {
    // Provider gratuit (claude-code, CLI local) : coût marginal 0, mais on garde
    // les tokens rapportés par le CLI et on marque la ligne estimated=1 (le
    // compte inclut le prompt système de la CLI, non attribuable à l'unité).
    const rate = paid ? rateFor(u.model, (u.tokensIn ?? 0) + (u.cacheRead ?? 0) + (u.cacheWrite ?? 0)) : { inPerM: 0, outPerM: 0, cacheReadPerM: 0, cacheWritePerM: 0 };
    const cost = paid ? estimateCostUsd(u.model, u.tokensIn, u.tokensOut, u.cacheRead, u.cacheWrite) : 0;
    await authRun(
      `INSERT INTO llm_usage
         (user_id, course, provider, model, tokens_in, tokens_out, cache_read, cache_write,
          cost_usd, rate_in_per_m, rate_out_per_m, estimated, job_id, call_site, attempt, latency_ms, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      currentUser(), currentCourse(), u.provider, u.model,
      u.tokensIn ?? null, u.tokensOut ?? null, u.cacheRead ?? null, u.cacheWrite ?? null,
      cost, rate.inPerM, rate.outPerM, paid && !u.estimated ? 0 : 1,
      u.jobId ?? null, u.callSite ?? null, u.attempt ?? null, u.latencyMs ?? null, nowStr(),
    );
    _spendCache = null; // la dépense a bougé → invalide le cache du kill-switch
  } catch (e) {
    log("warn", "usage.record_failed", { message: e instanceof Error ? e.message.slice(0, 200) : String(e) });
    return;
  }
  if (paid) await alertAccountHourSpend(currentUser());
}

export type UsageEstimate = {
  provider: string;
  model: string;
  tokensIn: number;
  tokensOut: number;
  callSite?: string | null;
  jobId?: string | null;
  attempt?: number;
  /** Réservation débitée que l'appel consomme (plafond par réservation, crédits rendus après dépense). */
  creditRef?: string | null;
};

/**
 * COMPTAGE EN VOL. Un appel payant est écrit DÈS SON DÉPART comme ligne
 * estimée (entrée ≈ taille du prompt, sortie = max_tokens), puis finalisée en
 * place au retour (`closeUsage`) ou retirée si le fournisseur n'a rien traité
 * (`discardUsage`, refus 4xx/5xx avant exécution). Un worker tué en plein
 * appel — annulation, crash — laisse donc une trace de coût : le remboursement
 * conditionné au coût réel ne se contourne pas en annulant pendant le premier
 * appel, et le plafond voit les appels en cours. Renvoie null quand rien
 * n'est compté (provider gratuit hors suivi, store indisponible).
 */
export async function openUsage(u: UsageEstimate): Promise<number | null> {
  const paid = isPaidProvider(u.provider);
  if (!paid && !usageTrackingActive()) return null;
  try {
    const rate = paid ? rateFor(u.model, u.tokensIn ?? 0) : { inPerM: 0, outPerM: 0, cacheReadPerM: 0, cacheWritePerM: 0 };
    const cost = paid ? estimateCostUsd(u.model, u.tokensIn, u.tokensOut) : 0;
    const id = await authInsert(
      `INSERT INTO llm_usage
         (user_id, course, provider, model, tokens_in, tokens_out, cost_usd, rate_in_per_m, rate_out_per_m, estimated, job_id, call_site, attempt, credit_ref, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      currentUser(), currentCourse(), u.provider, u.model, u.tokensIn, u.tokensOut,
      cost, rate.inPerM, rate.outPerM, 1, u.jobId ?? null, u.callSite ?? null, u.attempt ?? null, u.creditRef ?? null, nowStr(),
    );
    _spendCache = null;
    return id || null;
  } catch (e) {
    const message = e instanceof Error ? e.message.slice(0, 200) : String(e);
    // FAIL-CLOSED en déploiement gardé : sans trace écrite AVANT l'envoi, la
    // dépense échapperait au plafond et au compte de l'utilisateur → l'appel
    // payant ne part pas (503 côté route). En dev, on laisse passer.
    if (paid && isGuardedDeployment()) {
      log("error", "usage.open_failed_closed", { message });
      throw new LlmError("Comptage des coûts indisponible : appel au modèle refusé. Réessaie dans un instant.", "UNAVAILABLE", false, undefined, userError("llm_cost_accounting_unavailable"));
    }
    log("warn", "usage.open_failed", { message });
    return null;
  }
}

/** Finalise la ligne provisoire avec les compteurs réels (provider payant → estimated=0). */
export async function closeUsage(id: number | null, u: {
  provider: string; model: string; tokensIn?: number; tokensOut?: number; cacheRead?: number; cacheWrite?: number; latencyMs?: number;
}): Promise<void> {
  if (id === null) return;
  const paid = isPaidProvider(u.provider);
  try {
    const rate = paid ? rateFor(u.model, (u.tokensIn ?? 0) + (u.cacheRead ?? 0) + (u.cacheWrite ?? 0)) : { inPerM: 0, outPerM: 0, cacheReadPerM: 0, cacheWritePerM: 0 };
    const cost = paid ? estimateCostUsd(u.model, u.tokensIn, u.tokensOut, u.cacheRead, u.cacheWrite) : 0;
    await authRun(
      `UPDATE llm_usage SET provider = ?, model = ?, tokens_in = ?, tokens_out = ?, cache_read = ?, cache_write = ?,
         cost_usd = ?, rate_in_per_m = ?, rate_out_per_m = ?, estimated = ?, latency_ms = ? WHERE id = ?`,
      u.provider, u.model, u.tokensIn ?? null, u.tokensOut ?? null, u.cacheRead ?? null, u.cacheWrite ?? null,
      cost, rate.inPerM, rate.outPerM, paid ? 0 : 1, u.latencyMs ?? null, id,
    );
    _spendCache = null;
  } catch (e) {
    log("warn", "usage.close_failed", { message: e instanceof Error ? e.message.slice(0, 200) : String(e) });
  }
  // La dépense vient de bouger : c'est ici qu'un seuil se franchit.
  if (paid) {
    await alertOnSpend();
    await alertAccountHourSpend(currentUser());
  }
}

/** Retire la ligne provisoire : le fournisseur a refusé avant de traiter (rien facturé). */
export async function discardUsage(id: number | null): Promise<void> {
  if (id === null) return;
  try {
    await authRun(`DELETE FROM llm_usage WHERE id = ? AND estimated = 1`, id);
    _spendCache = null;
  } catch (e) {
    log("warn", "usage.discard_failed", { message: e instanceof Error ? e.message.slice(0, 200) : String(e) });
  }
}

/** Mois calendaire UTC en cours, « AAAA-MM » (`created_at` est écrit en UTC par nowStr). */
export function spendMonth(): string {
  return nowStr().slice(0, 7);
}

/** Une dépense et le mois qu'elle couvre voyagent ensemble : à minuit le 1er,
 *  une somme demandée la veille ne doit pas être annoncée comme celle du mois neuf. */
type MonthSpend = { month: string; total: number };

/** Dépense globale du mois en cours (USD), lue en DB, sans cache. */
async function readMonthSpend(): Promise<MonthSpend> {
  const month = spendMonth();
  const rows = await authAll<{ total: number | string | null }>(
    `SELECT coalesce(sum(cost_usd), 0) AS total FROM llm_usage WHERE substr(created_at, 1, 7) = ?`, month,
  );
  return { month, total: Number(rows[0]?.total ?? 0) };
}

/** La même, avec un cache in-process de 30 s. Le cache porte son mois : au
 *  passage du 1er, il ne sert pas le total de la veille. */
let _spendCache: ({ at: number } & MonthSpend) | null = null;
async function cachedMonthSpend(): Promise<MonthSpend> {
  if (_spendCache && _spendCache.month === spendMonth() && Date.now() - _spendCache.at < 30_000) return _spendCache;
  const fresh = await readMonthSpend();
  _spendCache = { at: Date.now(), ...fresh };
  return fresh;
}
export async function monthSpendUsd(): Promise<number> {
  return (await cachedMonthSpend()).total;
}

/** (tests) vide le cache du plafond et la mémoire des alertes : l'état d'un process neuf. */
export function resetSpendCache(): void {
  _spendCache = null;
  resetSpendAlerts();
  resetAccountSpendAlerts();
}

/**
 * Alertes de seuil sur la dépense du mois (lib/billing/spend-alerts). Ne lève
 * JAMAIS : une alerte ratée ne doit ni refuser ni casser un appel au modèle.
 * Sans plafond (dev, « unlimited ») il n'y a pas de seuil ; `0` est un
 * kill-switch posé à la main, pas un franchissement.
 */
async function alertOnSpend(known?: MonthSpend): Promise<void> {
  try {
    const cap = spendCapUsd();
    if (cap === null || cap <= 0) return;
    // Lecture SANS cache : le total relu ici, en fin d'appel, ne doit pas servir
    // de réponse au plafond pendant 30 s alors qu'un autre process dépense.
    const spend = known ?? (await readMonthSpend());
    await alertSpendThresholds(spend.total, cap, spend.month);
  } catch (e) {
    log("warn", "spend_alert.failed", { message: e instanceof Error ? e.message.slice(0, 200) : String(e) });
  }
}

/**
 * Au démarrage du serveur : un plafond actif dont les alertes ne peuvent pas
 * partir se dit une fois, là où les logs sont lus (la sortie des workers de
 * jobs n'est pas conservée).
 */
export function warnIfSpendAlertsBlocked(): void {
  const cap = spendCapUsd();
  if (cap === null || cap <= 0) return;
  const reason = ownerAlertBlocker();
  if (reason) log("warn", "spend_alert.disabled", { cap, reason, message: `Alertes de dépense à 80 % et 100 % inactives (${reason}).` });
}

/**
 * Plafond de dépense GLOBAL par mois calendaire (USD). FAIL-CLOSED : dans un
 * déploiement gardé (auth ou facturation), 50 $ par défaut si la variable est
 * oubliée — un plafond global absent transformait un oubli de config en dépense
 * sans borne. `unlimited` lève explicitement ; `0` reste le kill-switch
 * d'urgence total.
 */
export function spendCapUsd(): number | null {
  return floatLimit("SPEND_CAP_USD", 50);
}

/**
 * Plafond de dépense PAR UTILISATEUR et PAR JOUR (USD). FAIL-CLOSED : dans un
 * déploiement gardé, un défaut s'applique même sans variable — un plafond
 * GLOBAL seul transformerait un abuseur en déni de service pour tous les autres
 * (l'audit). Défaut 50 $/user/jour (15 $ jusqu'au 23/11/2026) : les 3 générations du jour
 * (DAILY_GEN_QUOTA) au p95 d'un examen Opus 5.5 (12,5 $) tiennent dessous ; backstop d'une
 * boucle emballée. Le compte
 * propriétaire en est exempté (il reste soumis au fusible global du mois).
 */
export function spendCapPerUserUsd(): number | null {
  return floatLimit("SPEND_CAP_PER_USER_USD", 50);
}

/** Dépense d'un utilisateur AUJOURD'HUI (USD) — fenêtre glissante = la journée
 *  courante, comme les quotas (`day = created_at[0:10]`). */
export async function spentTodayByUser(userId = currentUser()): Promise<number> {
  const day = nowStr().slice(0, 10);
  const rows = await authAll<{ total: number | string | null }>(
    `SELECT coalesce(sum(cost_usd), 0) AS total FROM llm_usage WHERE user_id = ? AND substr(created_at, 1, 10) = ?`,
    userId, day,
  );
  return Number(rows[0]?.total ?? 0);
}

/**
 * KILL-SWITCH : refuse l'appel payant si le plafond GLOBAL du mois ou le
 * plafond PAR UTILISATEUR/JOUR est atteint. Ne concerne que les providers payants
 * (CLI local = €0, jamais bloqué). Message clair (code SPEND_CAP), jamais 502.
 */
export async function assertSpendCap(provider: string): Promise<void> {
  if (!isPaidProvider(provider)) return;
  try {
    await assertSpendCapUnchecked();
  } catch (e) {
    if (e instanceof LlmError) throw e;
    // Base injoignable : un plafond INVÉRIFIABLE vaut plafond atteint en
    // déploiement gardé (l'appel payant ne part pas) ; en dev, on laisse passer.
    const message = e instanceof Error ? e.message.slice(0, 200) : String(e);
    if (isGuardedDeployment()) {
      log("error", "spend_cap.check_failed_closed", { message });
      throw new LlmError("Plafond de dépense invérifiable (base indisponible) : appel au modèle refusé. Réessaie dans un instant.", "UNAVAILABLE", false, undefined, userError("llm_spend_cap_unverifiable"));
    }
    log("warn", "spend_cap.check_failed", { message });
  }
}

/**
 * Plafonds de dépense en VALEUR, à appeler AVANT de créer un job : refuser tout
 * de suite plutôt que de lancer un worker voué à l'échec 2 s après (constat prod
 * du 14/11, job 21 HUM-285). Délègue au verdict unique de lib/billing/limits
 * (calcul du jour du compte et fusible du mois, coût attendu compris) ; ignore le
 * provider CLI local (toujours gratuit). `spec` : défaut, un examen standard.
 */
export async function spendCapGate(spec?: import("./limits").LaunchSpec): Promise<GateIssue | null> {
  if (!isPaidProvider(defaultProviderName())) return null;
  try {
    const { jobSpec, limitGate } = await import("./limits");
    const { creditCost } = await import("./credits");
    return await limitGate(spec ?? jobSpec("exam", creditCost("exam")), ["daily_compute", "monthly_capacity"]);
  } catch {
    // Base injoignable : laissé à assertSpendCap au moment de l'appel réel (fail-closed là, pas ici).
    return null;
  }
}

/**
 * Message étudiant du plafond GLOBAL : jamais de montant ni de nom de variable
 * (OWN_LLM_CODES le reprend mot pour mot jusqu'à l'app et au connecteur MCP,
 * cf. lib/llm/errors.ts). Le détail (montants, mois) part dans les logs serveur.
 */
const GLOBAL_SPEND_CAP_MESSAGE =
  "Limite de génération atteinte pour tout Cortex ce mois-ci. Le reste du site fonctionne normalement ; la génération rouvre le 1er du mois prochain.";

/** Même principe pour le plafond PAR COMPTE — remboursement vérifié : lib/jobs.ts `fail()` rend les crédits réservés d'un job en erreur. */
const PER_USER_SPEND_CAP_MESSAGE =
  "Plafond de génération atteint pour ce compte aujourd'hui. Réessaie demain : tes crédits n'ont pas été débités.";

async function assertSpendCapUnchecked(): Promise<void> {
  const globalCap = spendCapUsd();
  if (globalCap !== null) {
    const spend = await cachedMonthSpend();
    const spent = spend.total;
    await alertOnSpend(spend);
    if (spent >= globalCap) {
      log("warn", "spend_cap.global_hit", { spent, cap: globalCap, month: spend.month });
      throw new LlmError(GLOBAL_SPEND_CAP_MESSAGE, "SPEND_CAP", false, undefined, userError("llm_global_spend_cap"));
    }
  }

  // Outil gratuit sans compte : son plafond du jour est le sien (FREE_TOOL_DAILY_USD), jamais levé,
  // sans marge de job — la dépense déjà faite par toutes ses analyses du jour.
  if (currentUser() === FREE_TOOL_USER) {
    const cap = freeToolLimits().dailyUsd;
    const spentTool = await spentTodayByUser(FREE_TOOL_USER);
    if (spentTool >= cap) {
      log("warn", "spend_cap.free_tool_hit", { spent: spentTool, cap });
      throw new LlmError(PER_USER_SPEND_CAP_MESSAGE, "SPEND_CAP", false, undefined, userError("llm_user_spend_cap"));
    }
    return;
  }

  // Le propriétaire (lib/billing/owner) en est EXEMPTÉ (décision de Ben, 15/11) : il
  // reste borné par le fusible global du mois ci-dessus, qui protège les autres comptes.
  const perUserCap = spendCapPerUserUsd();
  if (perUserCap !== null && !(await isOwner())) {
    const spentUser = await spentTodayByUser();
    // Un job a été admis au lancement SOUS ce plafond, son coût attendu compris
    // (lib/billing/limits) : il n'est coupé que s'il dépasse nettement ce coût
    // (boucle emballée), jamais par l'écart ordinaire d'un job plus cher que la moyenne.
    const job = currentJob();
    const slack = job ? (await import("./budget")).expectedJobCostUsd(job.type) : 0;
    if (spentUser >= perUserCap + slack) {
      log("warn", "spend_cap.per_user_hit", { spentUser, cap: perUserCap, slack, userId: currentUser() });
      throw new LlmError(PER_USER_SPEND_CAP_MESSAGE, "SPEND_CAP", false, undefined, userError("llm_user_spend_cap"));
    }
  }
}

/**
 * PLAFOND PAR RÉSERVATION (audit fuites B2) : un job ou une aide ne dépense jamais
 * plus que crédits débités × valeur d'un crédit. Défaut 0,9 $ (décision de Ben, 17/11,
 * posé tel quel en prod) : 0,66 $, la valeur nette d'un crédit de l'annuel, coupait des
 * QCM réels mesurés à 2-2,9 $ pour 4 crédits (plafond 2,64 $) ; 3,6 $ les laisse finir
 * et borne toujours la boucle. Prix du 23/11 (Opus 5.5) : le prix couvre le p95 à 45 %, le
 * plafond (0,9 $ par crédit, plus du double de ce p95) laisse donc finir un job lent sans
 * changer de valeur. JOB_SPEND_CAP_USD_PER_CREDIT la règle, `unlimited` la lève.
 * La part d'un débit prise sur un pass examens est bornée plus bas, à ce que ses crédits ont
 * rapporté (lib/billing/exam-pass, passSpendCapUsd) ; achetés et abonnement gardent ce plafond.
 */
export function spendCapUsdPerCredit(): number | null {
  return floatLimit("JOB_SPEND_CAP_USD_PER_CREDIT", 0.9);
}

/** Plafond d'une réservation en $ : crédits débités × valeur d'un crédit. null : rien de débité (propriétaire, facturation coupée) ou plafond levé. */
export async function reservationCapUsd(ref: string): Promise<number | null> {
  // Une analyse de l'outil gratuit n'a rien de débité : son plafond est FREE_TOOL_RUN_USD, jamais levé.
  if (ref.startsWith("exam-topics:")) return freeToolLimits().runUsd;
  const perCredit = spendCapUsdPerCredit();
  if (perCredit === null) return null;
  const debit = await authGet<{ delta: number | string; sub_amount: number | string | null; pass_amount: number | string | null }>(
    `SELECT ${DELTA_CENTI} AS delta, sub_amount, pass_amount FROM credit_transactions WHERE ref = ? AND ${GENERATION_DEBIT_SQL}`, ref,
  );
  if (!debit) return null;
  // Aide comprise (credits.ts INCLUDED_AID_PROOF_SQL) : rien de débité, mais le plafond d'une aide payante.
  if (nothingDebited(debit)) return (creditCost("assist") / 100) * perCredit;
  // Les trois poches du débit (lib/billing/reserve). Achetés (delta) et abonnement : au plafond par
  // crédit. Pass examens : à la valeur ENCAISSÉE de ses crédits (lib/billing/exam-pass), plus basse.
  const { passSpendCapUsd } = await import("./exam-pass");
  const passUsd = Number(debit.pass_amount ?? 0) > 0 ? await passSpendCapUsd(ref, perCredit) : 0;
  const centi = Math.max(0, -Number(debit.delta)) + Math.max(0, Number(debit.sub_amount ?? 0));
  return (centi / 100) * perCredit + passUsd;
}

/**
 * Dépense IA déjà engagée sur une réservation (appels en vol comptés à leur maximum) :
 * lib/llm écrit `credit_ref` sur chaque appel. `except` : lignes à ne pas compter (les
 * appels en cours du processus, pour le plafond).
 */
export async function reservationSpendUsd(ref: string, except: ReadonlySet<number> = new Set()): Promise<number> {
  const ids = [...except];
  const r = await authGet<{ total: number | string | null }>(
    `SELECT coalesce(sum(cost_usd), 0) total FROM llm_usage WHERE credit_ref = ?${ids.length ? ` AND id NOT IN (${ids.map(() => "?").join(",")})` : ""}`,
    ref, ...ids,
  );
  return Number(r?.total ?? 0);
}

const RESERVATION_CAP_MESSAGE =
  "Cette génération a atteint son plafond de calcul : ce qui est déjà prêt est livré, le reste de tes crédits t'est rendu.";

/**
 * Vérifiée AVANT CHAQUE TENTATIVE d'appel payant (lib/llm) : la dépense déjà
 * engagée sur la réservation atteint le plafond → SPEND_CAP. Les appels en cours
 * du processus (`inFlight`) ne comptent pas encore : sinon des appels parallèles
 * d'un même job, comptés à leur maximum, arrêteraient un QCM normal. Le générateur
 * s'arrête alors proprement (HARD_STOP_CODES) et livre ce qui est prêt ; le manque
 * est rendu au prorata. Le dépassement est borné par les appels simultanés.
 */
export async function assertReservationCap(ref: string | null | undefined, provider: string, inFlight: ReadonlySet<number> = new Set()): Promise<void> {
  if (!ref || !isPaidProvider(provider)) return;
  const cap = await reservationCapUsd(ref);
  if (cap === null) return;
  const spent = await reservationSpendUsd(ref, inFlight);
  if (spent >= cap) {
    log("warn", "spend_cap.reservation_hit", { ref, spent: Math.round(spent * 1e4) / 1e4, cap: Math.round(cap * 1e4) / 1e4 });
    // Aide comprise : rien n'a été débité, il n'y a rien à rendre — le message ne promet pas de crédits.
    const included = await authGet<{ id: number }>(`SELECT id FROM credit_transactions WHERE ref = ? AND ${INCLUDED_AID_PROOF_SQL}`, ref);
    throw new LlmError(RESERVATION_CAP_MESSAGE, "SPEND_CAP", false, undefined, userError(included ? "llm_reservation_spend_cap_included" : "llm_reservation_spend_cap"));
  }
}

/** Récap de dépense par user (pour /api/billing / observabilité). */
export async function spendByUser(limit = 50): Promise<Array<{ user_id: string; total: number; calls: number }>> {
  return (await authAll<{ user_id: string; total: number; calls: number }>(
    `SELECT user_id, coalesce(sum(cost_usd),0) AS total, count(*) AS calls
     FROM llm_usage GROUP BY user_id ORDER BY total DESC LIMIT ?`, limit,
  )).map((r) => ({ ...r, total: Number(r.total), calls: Number(r.calls) }));
}
