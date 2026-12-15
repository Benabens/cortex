import crypto from "node:crypto";
import {
  CLIENT_CAPABILITIES_META_KEY, CLIENT_INFO_META_KEY, createRequestStateCodec, inputRequired, inputResponse,
  type RequestStateCodec, type ServerContext,
} from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { billingEnabled, fromCenti, getBalanceCenti } from "@/lib/billing/credits";
import { dailyLimit, usedToday } from "@/lib/billing/guards";
import { LAUNCH_KINDS, kindUsage, launchVerdict, readLimitsState, type LaunchSpec } from "@/lib/billing/limits";
import { afterLine, type KindUsage } from "@/lib/billing/limits-text";
import { isOwner } from "@/lib/billing/owner";
import { llmUnavailableReason } from "@/lib/llm";
import { log } from "@/lib/metrics";
import type { Principal } from "@/lib/oauth/server";
import { accountLocale } from "@/lib/i18n/account-locale";
import type { Locale } from "@/lib/i18n/locale";
import type { MESSAGES } from "@/lib/i18n/messages";
import { translator } from "@/lib/i18n/translate";
import { errorText } from "@/lib/i18n/user-error";
import { QUOTE_TTL_S, argsHash, burnOpenQuotes, hasUnansweredQuote, issueQuote, quoteRef, redeemQuote, redeemQuoteRef } from "./quotes";
import { QUOTA_LABEL, ToolError, codeForStatus, type Confirmation, type Cost, type Era } from "./tool";

/**
 * CONFIRMATION D'UN COÛT, avant toute dépense. Ordre fixe :
 *
 *  1. pré-vérification lecture seule avec le verdict de l'app (lib/billing/limits :
 *     toutes les limites d'usage, au coût exact) puis le moteur : on ne fait pas
 *     confirmer ce qui sera refusé, et le refus porte le message de l'app ;
 *  2. compte du propriétaire (rien ne lui est facturé) → rien à confirmer ;
 *  3. jeton de devis présenté → consommé s'il correspond exactement ;
 *  4. client qui AFFICHE l'élicitation (MCP_ELICITATION_CLIENTS, défaut Claude
 *     Code) en ère 2026-07-28 → `input_required` : la personne confirme dans son
 *     client, qui relance l'appel ; un `requestState` signé lie la réponse au
 *     compte, à l'outil, aux arguments et au coût. Si une demande pour la même
 *     action est restée plus de 30 s sans réponse, repli sur le devis ;
 *  5. sinon — le cas par défaut : claude.ai, Claude Desktop et Cowork annoncent
 *     l'élicitation sans l'afficher, l'appel pendait jusqu'à expirer (27/10/2026)
 *     → devis à jeton unique : Claude demande l'accord dans la conversation, puis
 *     rappelle l'outil avec le jeton.
 *
 * La dépense elle-même reste décidée par la réservation atomique de l'app
 * (lib/billing/reserve) : une confirmation n'est jamais un passe-droit.
 */

/**
 * Contenu signé (et LISIBLE par le client) du requestState. `n` = RÉFÉRENCE d'un
 * devis en base (l'empreinte de son jeton, jamais le jeton), émis avec la question :
 * la confirmation est consommée comme un devis, une seule fois — sans lui, la même
 * réponse rejouée pendant 10 min aurait débité à chaque fois.
 */
type StatePayload = { u: string; g: string; t: string; h: string; c: number; n: string };

/**
 * Clé HMAC du requestState : dérivée d'AUTH_SECRET (déjà posée en prod, partagée
 * si un jour plusieurs instances servent), sinon aléatoire par processus (dev).
 */
function stateKey(): Uint8Array {
  const secret = process.env.AUTH_SECRET;
  if (secret) return new Uint8Array(crypto.createHmac("sha256", secret).update("cortex-mcp-request-state-v1").digest());
  return new Uint8Array(crypto.randomBytes(32));
}

let _codec: RequestStateCodec<StatePayload> | null = null;
export function requestStateCodec(): RequestStateCodec<StatePayload> {
  if (!_codec) _codec = createRequestStateCodec<StatePayload>({ key: stateKey(), ttlSeconds: QUOTE_TTL_S });
  return _codec;
}

/**
 * Marque d'un requestState refusé (expiré, signature fausse, malformé). Une valeur et
 * non `undefined` : pour le SDK, un vérificateur qui ne rend rien laisse passer l'état
 * brut, et l'outil ne saurait pas dire à la personne pourquoi on lui redemande.
 */
const STALE = { stale: true } as const;
type Stale = typeof STALE;

/**
 * Vérification du requestState, branchée sur le SDK. Un état expiré ou invalide n'est
 * PAS une erreur de protocole : le SDK la rendrait opaque (« Invalid or expired
 * requestState ») et l'appel serait perdu — c'est ce qui arrive quand la personne met
 * plus de 10 min à répondre. L'appel continue sans état valide, donc SANS confirmation :
 * l'outil redemande l'accord en disant pourquoi. Rien ne part sans un état signé, lié
 * au compte, à l'outil, aux arguments et au coût, et consommé une seule fois.
 */
export async function verifyRequestState(state: string, ctx: ServerContext): Promise<StatePayload | Stale> {
  try {
    return await requestStateCodec().verify(state, ctx);
  } catch (e) {
    log("info", "mcp.request_state_rejected", { reason: e instanceof Error ? e.message.slice(0, 40) : "unknown" });
    return STALE;
  }
}

/** Clé `_meta` des montants d'une confirmation interactive (coût, solde, ce qui reste, remise à zéro). */
export const PAYMENT_META = "com.cortexexam/payment";

/**
 * Le dialogue ne demande rien d'autre que « Accepter » : aucun champ, donc aucune case à cocher en
 * plus (test d'installation du 14/12). Ce qui lie l'accord à l'action reste le `requestState` signé, à usage unique.
 */
const confirmSchema = z.object({});

function bucketLabel(bucket: Cost["bucket"]): "generations" | "assistance" {
  return bucket === "gen" ? "generations" : "assistance";
}

/** Ce que la réservation vérifiera pour ce coût (lib/billing/limits). */
export function specOfCost(cost: Cost): LaunchSpec {
  const jobType = LAUNCH_KINDS[cost.kind].jobType;
  return jobType
    ? { bucket: "gen", kind: jobType, costCenti: cost.costCenti, jobSlot: true }
    : { bucket: "assist", kind: "assist", costCenti: cost.costCenti, jobSlot: false };
}

/**
 * Pré-vérification avec le verdict de l'app (aucune écriture) : refus → ToolError,
 * avec le message que la route et la réservation rendraient. Rend ce qu'il reste
 * pour ce type de génération (le devis annonce le restant après celle-ci).
 */
async function precheck(cost: Cost): Promise<KindUsage> {
  const state = await readLimitsState();
  const spec = specOfCost(cost);
  const refusal = launchVerdict(state, spec);
  if (refusal) throw new ToolError(codeForStatus(refusal.status), errorText("en", refusal), undefined, refusal.code);
  const engine = llmUnavailableReason();
  if (engine) throw new ToolError("unavailable", errorText("en", { code: "llm_engine_unavailable" }), undefined, "llm_engine_unavailable");
  const k = LAUNCH_KINDS[cost.kind];
  return kindUsage(state, spec, cost.kind, k.label, k.plural);
}

/** Nom du client tel qu'il se présente (ère 2026-07-28 : enveloppe de la requête), ou null. */
export function clientNameOf(envelope: unknown): string | null {
  const name = (envelope as Record<string, { name?: unknown } | undefined> | undefined)?.[CLIENT_INFO_META_KEY]?.name;
  return typeof name === "string" && name.trim() ? name.trim().slice(0, 40) : null;
}

/**
 * Clients qui affichent vraiment l'élicitation : noms clientInfo séparés par des
 * virgules dans MCP_ELICITATION_CLIENTS (défaut « claude-code » ; vide = personne).
 */
function showsElicitation(clientName: string | null): boolean {
  if (!clientName) return false;
  const allowed = (process.env.MCP_ELICITATION_CLIENTS ?? "claude-code").split(",").map((x) => x.trim().toLowerCase()).filter(Boolean);
  return allowed.includes(clientName.toLowerCase());
}

/** Au-delà, une demande restée sans réponse cède la place au devis à jeton. */
const ELICITATION_FALLBACK_S = 30;

/** Message `mcpConfirm.action.*` de l'action : la variante « Sheet » quand elle porte sur un exercice d'une feuille. */
/** Clé du texte de l'action : un type de coût sans texte dans messages/*.json casse tsc ici. */
type ActionKey = keyof (typeof MESSAGES)["en"]["mcpConfirm"]["action"];
function actionKey(cost: Cost): ActionKey {
  return (cost.kind === "check" || cost.kind === "figure") && cost.about?.sheet ? `${cost.kind}Sheet` : cost.kind;
}

/**
 * Texte du dialogue de confirmation, dans la langue du compte : le client le montre tel quel à la personne.
 * Le devis à jeton, lui, est lu par l'assistant (qui parle la langue de l'étudiant) et reste en anglais.
 */
function dialogText(
  locale: Locale,
  cost: Cost,
  d: { costCenti: number; billing: boolean; balance: number | null; used: number; limit: number | null; usage: KindUsage; stale: boolean },
): string {
  const t = translator(locale) as unknown as (key: string, values?: Record<string, string | number>) => string;
  const what = cost.about ? t(`mcpConfirm.action.${actionKey(cost)}`, { ...cost.about }) : cost.summary;
  const price = d.billing ? t("mcpConfirm.credits", { n: fromCenti(d.costCenti) }) : t("mcpConfirm.billingOff");
  const balance = d.balance === null ? "" : t("mcpConfirm.balance", { before: fromCenti(d.balance), after: fromCenti(d.balance - d.costCenti) });
  const quota = d.limit === null ? t("mcpConfirm.noQuota") : t("mcpConfirm.quota", { label: t(`mcpConfirm.${bucketLabel(cost.bucket)}`), used: d.used, limit: d.limit });
  const after = afterLine(d.usage, undefined, locale);
  return [d.stale ? t("mcpConfirm.stale") : null, what, `${t("mcpConfirm.cost", { cost: price })}${balance}; ${quota}.`, after ? `${after}.` : null, t("mcpConfirm.ask")]
    .filter(Boolean).join(" ");
}

function costPhrase(costCenti: number, billing: boolean, owner: boolean): string {
  if (!billing) return "0 credits (billing is disabled on this instance)";
  if (owner) return "0 credits (owner account)";
  return `${fromCenti(costCenti)} credit${costCenti === 100 ? "" : "s"}`;
}

export async function confirmCost(
  p: { principal: Principal; era: Era; mcpReq: ServerContext["mcpReq"]; tool: string },
  cost: Cost,
  args: Record<string, unknown>,
  token: string | undefined,
): Promise<Confirmation> {
  const usage = await precheck(cost);
  const billing = billingEnabled();
  // Compte du propriétaire : rien n'est débité ni compté (lib/billing/owner) — le devis le dit.
  const owner = await isOwner(p.principal.userId);
  const costCenti = billing && !owner ? cost.costCenti : 0;
  // Compte du propriétaire : rien ne lui est facturé, rien à confirmer — l'action part directement
  // (décision de Ben). Facturation désactivée ne suffit pas : l'action consomme quand même du quota.
  if (owner) return { kind: "confirmed" };
  const binding = { userId: p.principal.userId, grantId: p.principal.grantId, tool: p.tool, args, costCenti };

  if (token) {
    const outcome = await redeemQuote(token, binding);
    if (outcome === "ok") return { kind: "confirmed" };
    throw new ToolError("confirmation_invalid", outcome === "cost_changed"
      ? "The price has changed since the quote. Nothing was charged. Request a new quote by calling without confirmation_token."
      : "The confirmation token is invalid, expired, already used, or tied to different arguments. Nothing was charged. Request a new quote by calling without confirmation_token.");
  }

  const used = await usedToday(cost.bucket);
  const limit = await dailyLimit(cost.bucket);
  const balance = billing ? await getBalanceCenti() : null;
  const quotaText = limit === null ? "no daily quota" : `${QUOTA_LABEL[bucketLabel(cost.bucket)]} today: ${used}/${limit}`;
  const message = `${cost.summary} Exact cost: ${costPhrase(costCenti, billing, owner)}` +
    (balance !== null ? ` (balance ${fromCenti(balance)} → ${fromCenti(balance - costCenti)})` : "") + `; ${quotaText}.` +
    (afterLine(usage) ? ` ${afterLine(usage)}.` : "") + " Confirm?";
  const payment = {
    cost: { credits: fromCenti(costCenti), centi: costCenti },
    balance: balance === null ? null : { credits: fromCenti(balance) },
    ...(usage.remaining !== null ? { remaining: Math.max(0, usage.remaining - 1) } : {}),
    ...(usage.resetAt ? { resetAt: usage.resetAt } : {}),
  };

  // Capacités déclarées PAR REQUÊTE (ère 2026-07-28). Le type d'enveloppe du SDK est vide : lecture explicite.
  const envelope = p.mcpReq.envelope as Record<string, unknown> | undefined;
  const clientCaps = envelope?.[CLIENT_CAPABILITIES_META_KEY] as { elicitation?: unknown } | undefined;
  const clientName = clientNameOf(envelope);
  const answer = inputResponse(p.mcpReq.inputResponses, "confirm");
  const elicit = p.era === "modern" && !!clientCaps?.elicitation && showsElicitation(clientName)
    && (answer.kind !== "missing" || !(await hasUnansweredQuote(binding, ELICITATION_FALLBACK_S)));
  if (elicit) {
    const declined = (action: "decline" | "cancel"): Confirmation => ({
      kind: "declined",
      declined: { action, cost_credits: billing ? fromCenti(costCenti) : null, summary: cost.summary, ...payment },
    });
    const raw = p.mcpReq.requestState<StatePayload | Stale>();
    const stale = !!raw && "stale" in raw;
    const state = raw && !("stale" in raw) ? raw : undefined;
    const h = argsHash(args);
    const bound = state && state.u === binding.userId && state.g === binding.grantId && state.t === p.tool && state.h === h && state.c === costCenti;
    if (answer.kind === "elicit" && answer.action !== "accept") {
      // Un refus BRÛLE tous les devis ouverts de cette action : ils ne peuvent plus servir, par aucun chemin.
      if (bound) await burnOpenQuotes(binding);
      return declined(answer.action === "cancel" ? "cancel" : "decline");
    }
    if (answer.kind === "elicit" && answer.action === "accept") {
      // « Accepter » suffit. Seul un « non » explicite (case décochée d'un client resté sur l'ancien dialogue) refuse.
      if ((answer.content as { confirm?: unknown } | undefined)?.confirm === false) {
        if (bound) await burnOpenQuotes(binding);
        return declined("decline");
      }
      if (bound) {
        if ((await redeemQuoteRef(state.n, binding)) === "ok") return { kind: "confirmed" };
        throw new ToolError("confirmation_invalid", "This confirmation has already been used or has expired. Nothing was charged. Start the request again for a new confirmation.");
      }
      // Accord sans demande signée valide (forgé, périmé, autre action) : on redemande, rien ne part.
    }
    const locale = (await accountLocale(p.principal.userId).catch(() => null)) ?? "en";
    return {
      kind: "input_required",
      result: {
        ...inputRequired({
        inputRequests: {
          confirm: inputRequired.elicit({
            message: dialogText(locale, cost, { costCenti, billing, balance, used, limit, usage, stale }),
            requestedSchema: confirmSchema,
          }),
        },
        requestState: await requestStateCodec().mint({ u: binding.userId, g: binding.grantId, t: p.tool, h, c: costCenti, n: quoteRef(await issueQuote(binding)) }),
        }),
        // Montants en données (#14, #15, #17) : là où le protocole range les extensions, pas au premier niveau.
        _meta: { [PAYMENT_META]: payment },
      },
    };
  }

  const quoteToken = await issueQuote(binding);
  return {
    kind: "quote",
    quote: {
      cost_credits: billing ? fromCenti(costCenti) : null,
      balance_credits: balance === null ? null : fromCenti(balance),
      balance_after_credits: balance === null ? null : fromCenti(balance - costCenti),
      daily_quota: { kind: bucketLabel(cost.bucket), used, limit },
      ...payment,
      summary: message,
      confirmation_token: quoteToken,
      expires_in_seconds: QUOTE_TTL_S,
      how_to_confirm: "Show this cost to the user and ask for explicit approval. Only if they approve, call the same tool again with the same arguments plus confirmation_token. Never confirm on their behalf.",
    },
  };
}
