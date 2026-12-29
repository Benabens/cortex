import { assertReservationCap, assertSpendCap, closeUsage, discardUsage, isPaidProvider, openUsage } from "@/lib/billing/usage";
import { callerSite, currentJob } from "@/lib/billing/usage-context";
import { inc, log, observe } from "@/lib/metrics";
import { cacheGet, cacheKey, cachePut, cacheable } from "./cache";
import { defaultProviderName, mapModel, maxRetries, retryBaseMs, type ProviderName } from "./config";
import { globalLimiter } from "./limiter";
import { anthropicProvider } from "./providers/anthropic-api";
import { claudeCodeProvider } from "./providers/claude-code";
import { codexCliProvider } from "./providers/codex-cli";
import { openaiCompatibleProvider } from "./providers/openai-compatible";
import { withRetry } from "./retry";
import { nextRank, recordCall, replayCall, tapeMode } from "./tape";
import { extractJson, JsonOutputError } from "./json";
import { LlmError, type CompleteRequest, type CompleteResult, type LlmProvider } from "./types";
import { assertLlmAuthorized, currentLlmProof } from "./authorization";
import { OWN_LLM_CODES } from "./errors";
import { reportFailure } from "@/lib/failure-report";
import { genLightEnabled } from "@/lib/verif-switches";

/**
 * Point d'entrée UNIQUE des appels LLM de l'app.
 *
 *   const { text } = await complete({ prompt, model: "opus", timeoutMs: 480_000 });
 *   const out = await completeText({ prompt });               // raccourci texte
 *   const spec = extractJson<MonType>(out);                    // parsing tolérant
 *
 * Provider choisi par LLM_PROVIDER (défaut claude-code = CLI local `claude -p`, sans clé API).
 * Enveloppe chaque appel : limiteur de concurrence global (LLM_MAX_CONCURRENCY)
 * + retries backoff/jitter des erreurs retryable (LLM_MAX_RETRIES).
 *
 * `completeVia("anthropic", req)` force un provider précis — pour les chemins
 * explicitement « API payante » historiques (bouton analyse API, generateExam API).
 */

/** Erreurs où le fournisseur n'a rien traité (donc rien facturé) : la ligne provisoire est retirée. */
const DISCARD_CODES = new Set(["RATE_LIMIT", "OVERLOADED", "AUTH", "UNSUPPORTED", "UNAVAILABLE", "SPEND_CAP", "UPSTREAM", "NETWORK"]);

const REGISTRY: Record<ProviderName, LlmProvider> = {
  "claude-code": claudeCodeProvider,
  "codex-cli": codexCliProvider,
  anthropic: anthropicProvider,
  "openai-compatible": openaiCompatibleProvider,
};

/** Provider par défaut (env) ou nommé. */
export function getProvider(name?: ProviderName): LlmProvider {
  return REGISTRY[name ?? defaultProviderName()];
}

/** Le moteur par défaut peut-il servir un appel ? (remplace les gardes claudeBinPath()). */
export function llmAvailable(name?: ProviderName): boolean {
  // Banc en rejeu : la bande répond à la place du fournisseur (CI sans CLI ni clé).
  if (tapeMode()?.mode === "replay") return true;
  return getProvider(name).available();
}

/** Raison humaine si le moteur est indisponible (messages UI/CLI). */
export function llmUnavailableReason(name?: ProviderName): string | null {
  if (tapeMode()?.mode === "replay") return null;
  return getProvider(name).unavailableReason();
}

/**
 * Lignes d'usage des appels EN COURS dans ce processus : le plafond de la réservation
 * ne les compte pas à leur maximum (des appels parallèles d'un même job feraient sinon
 * tomber le plafond avant la dépense réelle). Une ligne refermée, timeout compris,
 * compte de nouveau : le dépassement reste borné par les appels simultanés.
 */
const IN_FLIGHT_USAGE = new Set<number>();

/** Taille de réponse d'une aide (correction, analyses) qui ne fixe pas la sienne, sur un fournisseur payant. */
function assistMaxTokens(): number {
  const n = Number(process.env.ASSIST_MAX_TOKENS);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 6000;
}

/**
 * Plafond d'une aide qui fixe sa propre taille (le drill et la correction : 12 000 demandés,
 * réflexion comprise). 12 k tokens d'Opus 5.5 ≈ 0,24 $ ; le plafond par réservation (prix de l'aide
 * × JOB_SPEND_CAP_USD_PER_CREDIT) borne de toute façon la somme des essais d'une même aide.
 */
export const ASSIST_MAX_TOKENS_CAP = 12_000;

async function completeWith(provider: LlmProvider, req: CompleteRequest): Promise<CompleteResult> {
  // Attribution (llm_usage) : site d'appel capturé AVANT tout await (pile sync),
  // job courant s'il y en a un (jobs = 1 par process).
  const callSite = callerSite();
  const job = currentJob();
  const proof = currentLlmProof();
  // Aide sur un fournisseur payant : Opus seulement si le site le demande (drill, correction) ET
  // que LLM_ALLOW_OPUS l'autorise (lib/llm/config opusAllowed), sinon Sonnet ; réponse bornée — son
  // plafond par réservation est petit et un remboursement ne la rejoue pas (audit fuites I5).
  // La taille vient du site d'appel quand il la connaît (un drill ne tient pas dans le défaut
  // d'une correction : coupé 3 fois à 6000 tokens, CS-250 du 21/11) ; sinon ASSIST_MAX_TOKENS.
  req = { ...req, assist: proof?.kind === "assist" };
  if (req.assist && isPaidProvider(provider.name)) {
    req = { ...req, model: req.model === "opus" || req.model === "haiku" ? req.model : "sonnet", maxTokens: Math.min(req.maxTokens ?? assistMaxTokens(), ASSIST_MAX_TOKENS_CAP) };
  }
  // Génération seule (lib/verif-switches) : un appel mécanique (Sonnet) sans effort demandé part à
  // l'effort bas, pas au défaut du modèle (« high » sur Sonnet 5.5, épinglé sur Sonnet 5.6).
  if (genLightEnabled() && req.model === "sonnet" && !req.effort) req = { ...req, effort: "low" };
  const model = req.model ?? "opus";
  const labels = { provider: provider.name, model };
  await assertLlmAuthorized();
  // Banc (scripts/bench) : bande enregistrée ou rejouée ; rejeu = aucun appel, aucun compteur.
  const tape = tapeMode();
  const tapeSite = callSite ?? "?";
  const tapeRank = tape ? nextRank(tape.file, tapeSite) : 0;
  if (tape?.mode === "replay") return replayCall(tape, req, tapeSite, tapeRank);

  // Cache par hash de contenu (opt-in CACHE_ENABLED) — hit = zéro appel modèle.
  const key = cacheable(req) ? cacheKey(provider.name, req) : null;
  if (key) {
    const hit = await cacheGet(key);
    if (hit) {
      inc("cortex_llm_cache_total", { ...labels, result: "hit" });
      log("debug", "llm.cache_hit", labels);
      return hit;
    }
    inc("cortex_llm_cache_total", { ...labels, result: "miss" });
  }

  // KILL-SWITCH plafond de dépense (providers payants seulement ; un hit cache
  // au-dessus reste servi gratuitement même plafond atteint).
  await assertSpendCap(provider.name);

  const retries = maxRetries(provider.name as ProviderName);
  const t0 = Date.now();
  const siteLabel = job ? `${job.type}:${callSite ?? "?"}` : callSite;
  // COMPTAGE EN VOL (cf. lib/billing/usage openUsage) : chaque tentative est
  // écrite comme ligne estimée AVANT l'envoi, finalisée avec les compteurs
  // réels au retour, gardée telle quelle si le fournisseur a facturé sans
  // répondre (timeout, annulation en vol), retirée s'il a refusé avant de
  // traiter (429, 5xx, auth). Un worker tué en plein appel laisse une trace.
  const tokensInEstimate = Math.ceil((req.prompt.length + (req.system?.length ?? 0)) / 4);
  const modelId = mapModel(model, provider.name as ProviderName, req.assist);
  try {
    const res = await globalLimiter().run(() =>
      withRetry(async (a) => {
        // Plafond de la réservation, avant CHAQUE tentative (réessais du fournisseur compris).
        await assertReservationCap(proof?.ref, provider.name, IN_FLIGHT_USAGE);
        const pending = await openUsage({
          provider: provider.name, model: modelId,
          tokensIn: tokensInEstimate, tokensOut: req.maxTokens ?? 16_000,
          callSite: siteLabel, jobId: job?.id ?? null, attempt: a, creditRef: proof?.ref ?? null,
        });
        if (pending !== null) IN_FLIGHT_USAGE.add(pending);
        const tCall = Date.now();
        try {
          const r = await provider.complete(req);
          if (tape) recordCall(tape, req, tapeSite, tapeRank, Date.now() - tCall, { result: r });
          await closeUsage(pending, {
            provider: r.provider ?? provider.name, model: r.model ?? modelId,
            tokensIn: r.usage?.inputTokens, tokensOut: r.usage?.outputTokens,
            cacheRead: r.usage?.cacheReadTokens, cacheWrite: r.usage?.cacheWriteTokens,
            latencyMs: Date.now() - t0,
          });
          return r;
        } catch (e) {
          if (tape) recordCall(tape, req, tapeSite, tapeRank, Date.now() - tCall, { error: e });
          // Retirée seulement sur un refus IDENTIFIÉ avant traitement ; toute
          // autre erreur (timeout, annulation, coupure en cours de flux, réponse
          // tronquée, inconnue) garde l'estimation : mieux vaut surcompter.
          const code = e instanceof LlmError ? e.code : undefined;
          if (code && DISCARD_CODES.has(code)) await discardUsage(pending);
          // Réponse facturée mais inutilisable (coupée, refusée) : compteurs réels.
          else if (e instanceof LlmError && e.usage) {
            await closeUsage(pending, {
              provider: provider.name, model: modelId,
              tokensIn: e.usage.inputTokens, tokensOut: e.usage.outputTokens,
              cacheRead: e.usage.cacheReadTokens, cacheWrite: e.usage.cacheWriteTokens,
              latencyMs: Date.now() - t0,
            });
          }
          throw e;
        } finally {
          if (pending !== null) IN_FLIGHT_USAGE.delete(pending);
        }
      }, {
        retries,
        baseMs: retryBaseMs(),
        signal: req.signal,
        label: `${provider.name}/${model}`,
      })
    );
    const ms = Date.now() - t0;
    inc("cortex_llm_calls_total", { ...labels, result: "ok" });
    observe("cortex_llm_duration_ms", ms, labels);
    if (res.usage?.inputTokens) inc("cortex_llm_input_tokens_total", labels, res.usage.inputTokens);
    if (res.usage?.outputTokens) inc("cortex_llm_output_tokens_total", labels, res.usage.outputTokens);
    log("info", "llm.call", { ...labels, ms, in: res.usage?.inputTokens, out: res.usage?.outputTokens });
    if (key) await cachePut(key, res);
    return res;
  } catch (e) {
    const code = e instanceof LlmError ? e.code ?? "error" : "error";
    inc("cortex_llm_calls_total", { ...labels, result: code });
    observe("cortex_llm_duration_ms", Date.now() - t0, labels);
    log("warn", "llm.error", { ...labels, code, message: e instanceof Error ? e.message.slice(0, 200) : String(e) });
    // Panne du fournisseur après les relances. Dans un job, la fin du job la signale avec son code
    // (lib/jobs) ; un refus voulu (plafond, quota, crédits) ou une annulation n'est pas une panne.
    // Seule une LlmError : un bogue de code (TypeError) garde sa propre trace, relevée par la route.
    if (!job && e instanceof LlmError && !OWN_LLM_CODES.has(code) && code !== "ABORTED") {
      reportFailure({ failure: "llm_failed", level: "warning", code, extra: { provider: provider.name }, exception: e });
    }
    throw e;
  }
}

/** Appel LLM via le provider par défaut (env LLM_PROVIDER). */
export function complete(req: CompleteRequest): Promise<CompleteResult> {
  return completeWith(getProvider(), req);
}

/** Appel LLM via un provider explicite (chemins « API payante » historiques). */
export function completeVia(name: ProviderName, req: CompleteRequest): Promise<CompleteResult> {
  return completeWith(getProvider(name), req);
}

/** Raccourci : texte final seul (l'écrasante majorité des call sites). */
export async function completeText(req: CompleteRequest): Promise<string> {
  return (await complete(req)).text;
}

/** Nombre d'essais par défaut de completeJson (le premier compris). */
export const JSON_ATTEMPTS = 3;
/** Essais d'un appel JSON en génération seule (CORTEX_GEN_MODE=light) : le premier et UNE nouvelle tentative. */
export const LIGHT_JSON_ATTEMPTS = 2;

/** Motif de rejet d'une réponse, ou null si elle n'est pas en cause (erreur du fournisseur). */
function rejection(e: unknown): { reason: string; truncated: boolean } | null {
  if (e instanceof JsonOutputError) return { reason: e.message, truncated: e.truncated };
  if (e instanceof LlmError && e.code === "TRUNCATED") return { reason: e.message, truncated: true };
  return null;
}

/**
 * Appel dont la réponse doit être du JSON : lit la réponse (extractJson) et la
 * valide (`check` → motif de rejet, ou null). Une réponse illisible, coupée ou
 * de mauvaise forme est REDEMANDÉE avec le motif précis ajouté au prompt — un
 * rejeu à l'identique redonne la même erreur (et la même réponse en cache).
 * Les erreurs du fournisseur (429, 5xx, réseau) sont réessayées plus bas
 * (completeWith) et remontent telles quelles. Après `attempts` essais :
 * LlmError BAD_OUTPUT. Passer `json` à la requête active en plus la sortie
 * structurée des fournisseurs API, qui supprime l'essentiel de ces rejets.
 * `retryTruncated: false` : une réponse COUPÉE remonte tout de suite en LlmError
 * TRUNCATED, pour l'appelant qui sait découper sa demande (un lot d'exercices
 * redemandé à l'identique ressort coupé : job 2 de test-e2e-calcul-matriciel, 13/11).
 * `onTruncated` : l'appelant CHANGE sa demande après une coupure (consigne plus courte,
 * autre budget) ; elle est envoyée telle quelle, sans note. null, ou une seconde coupure
 * de la demande changée : LlmError TRUNCATED, sans refaire l'appel qui vient d'échouer.
 */
export async function completeJson<T = unknown>(
  req: CompleteRequest,
  opts: {
    attempts?: number;
    check?: (value: T) => string | null | Promise<string | null>;
    retryTruncated?: boolean;
    onTruncated?: (req: CompleteRequest) => CompleteRequest | null;
  } = {},
): Promise<T> {
  // Génération seule : une sortie illisible n'est redemandée qu'une fois (deux essais en tout).
  const attempts = Math.max(1, Math.min(opts.attempts ?? JSON_ATTEMPTS, genLightEnabled() ? LIGHT_JSON_ATTEMPTS : Infinity));
  let cur = req;
  let shrunk = false;
  let last = "";
  for (let n = 1; n <= attempts; n++) {
    const prompt = last ? `${cur.prompt}\n\n${retryNote(last, n, attempts)}` : cur.prompt;
    try {
      const value = extractJson<T>((await complete({ ...cur, prompt })).text);
      const issue = (await opts.check?.(value)) ?? null;
      if (!issue) return value;
      last = `réponse JSON lisible mais incomplète : ${issue}`;
    } catch (e) {
      const r = rejection(e);
      if (!r) throw e;
      const stop = () => e instanceof LlmError ? e : new LlmError(r.reason, "TRUNCATED");
      if (r.truncated && opts.retryTruncated === false) throw stop();
      if (r.truncated && opts.onTruncated) {
        const next = shrunk ? null : opts.onTruncated(cur);
        if (!next) throw stop();
        cur = next;
        shrunk = true;
        last = "";
        console.error(`[llm] réponse JSON coupée (essai ${n}/${attempts}) : demande raccourcie`);
        continue;
      }
      last = r.truncated ? `${r.reason} Sois plus concis (explications plus courtes) pour que la réponse tienne en entier.` : r.reason;
    }
    console.error(`[llm] réponse JSON rejetée (essai ${n}/${attempts}) : ${last.slice(0, 200)}`);
  }
  throw new LlmError(`Le modèle a renvoyé une réponse illisible ${attempts} fois de suite (${last.slice(0, 200)}).`, "BAD_OUTPUT");
}

function retryNote(reason: string, n: number, attempts: number): string {
  return [
    `ATTENTION (essai ${n}/${attempts}) : ta réponse précédente n'était pas un JSON valide utilisable — ${reason}`,
    `Renvoie UNIQUEMENT la valeur JSON demandée, complète : aucun texte autour, pas de bloc markdown. Dans les chaînes, échappe les guillemets (\\"), les antislashs (\\\\) et les retours à la ligne (\\n), y compris dans le code et le LaTeX.`,
  ].join("\n");
}

export { extractJson, JsonOutputError } from "./json";
export { BAD_OUTPUT_CODES, HARD_STOP_CODES, OWN_LLM_CODES, PROVIDER_DOWN_CODES, llmErrorCode, llmFailureReason, llmUserError, llmUserMessage } from "./errors";
export { PROVIDER_NAMES, type ProviderName } from "./config";
export { EXAM_OUTPUT_MAX_TOKENS, hardTaskEffort, LONG_OUTPUT_MAX_TOKENS, LlmError } from "./types";
export type { CompleteRequest, CompleteResult, LlmImage, LlmModel, LlmProvider, LlmUsage } from "./types";
