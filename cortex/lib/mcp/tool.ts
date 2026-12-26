import type { InputRequiredResult } from "@modelcontextprotocol/server";
import type * as z from "zod/v4";
import type { CourseConfig } from "@/lib/courses";
import type { Principal } from "@/lib/oauth/server";
import type { ErrorCode } from "@/lib/i18n/user-error";
import type { LaunchKind } from "@/lib/billing/limits-text";

/**
 * CONTRAT D'UN OUTIL MCP — une capacité = un fichier de lib/mcp/tools/, déclaré
 * par `defineTool`. Le fichier ne connaît ni le transport, ni le jeton, ni le SDK :
 * il reçoit des arguments déjà validés et un `ToolCtx`, et rend une valeur que le
 * serveur valide contre `output` avant de l'envoyer (lib/mcp/server.ts).
 */

/** Ère du protocole d'une requête : 2025 (« initialize ») ou 2026-07-28 (enveloppe par requête). */
export type Era = "legacy" | "modern";

/**
 * Lecture (portée cortex.read, gratuite), génération (portée cortex.generate, coût
 * confirmé) ou ajout de cours et de supports (portée cortex.write).
 */
export type ToolKind = "read" | "generate" | "write";

/**
 * Phrase des outils payants, partagée : le COMPORTEMENT de l'outil (devis, jeton,
 * exécution), jamais un chiffre ni une consigne au modèle. Aucun coût ici : claude.ai
 * garde la liste d'outils en cache, un prix écrit dans une description redevient faux
 * au premier changement de CREDITS_COST_JSON. Le coût exact vient du premier appel,
 * le tarif de get_account_status ; demander l'accord est dans les instructions du serveur.
 */
export function paidCall(quota: "generation" | "assistance"): string {
  return `Costs credits and counts toward the daily ${quota} quota. The first call spends nothing: it returns the exact cost and a confirmation_token. ` +
    "Calling again with the same arguments plus that confirmation_token runs the tool and spends the quoted credits; the token is single-use and expires. " +
    "Costs per kind of generation are listed by get_account_status. When the account is not charged, the first call runs directly.";
}

/** Codes d'erreur d'outil, lisibles par le modèle dans `_meta["com.cortexexam/error"]`. */
export type ToolErrorCode =
  | "invalid_input"
  | "not_found"
  | "insufficient_credits"
  | "quota_exceeded"
  | "conflict"
  | "confirmation_invalid"
  | "unavailable"
  | "too_large"
  | "format_required"
  | "plan_required"
  | "internal";

/**
 * Erreur attendue d'un outil : son message va TEL QUEL au client (anglais,
 * sans contenu de cours, sans détail technique). Toute autre exception devient
 * « internal » avec un message générique.
 */
export class ToolError extends Error {
  /** Cause précise côté moteur (BAD_OUTPUT, OVERLOADED, TIMEOUT…), exposée avec le code. */
  readonly reason?: string;
  constructor(readonly code: ToolErrorCode, message: string, reason?: string, readonly appCode?: ErrorCode) {
    super(message);
    this.name = "ToolError";
    if (reason) this.reason = reason;
  }
}

/**
 * Message d'erreur tel qu'il part vers l'assistant : sans lien d'achat. Les refus de
 * l'app (solde insuffisant…) finissent par « Acheter : <lien vers les crédits> », utile
 * dans l'app mais interdit dans un assistant : ChatGPT refuse qu'une app vende des
 * crédits ou renvoie vers une page de paiement (plugin guidelines, 16/11/2026). Le
 * constat reste (« Insufficient balance… »), la personne recharge depuis Cortex.
 */
export function assistantSafeMessage(message: string): string {
  return message
    .replace(/\s*(?:Acheter|Recharger|Buy(?: credits?)?)\s*:\s*\S*/gi, "")
    .replace(/\s*https?:\/\/\S*\/compte#(?:credits|abonnement|billing)\S*/gi, "")
    .trim();
}

/** Statut HTTP d'un refus de l'app (réservation, pré-checks) → code d'outil. */
export function codeForStatus(status: number): ToolErrorCode {
  if (status === 402) return "insufficient_credits";
  if (status === 429) return "quota_exceeded";
  if (status === 404) return "not_found";
  if (status === 409) return "conflict";
  if (status === 400 || status === 413 || status === 415) return "invalid_input";
  if (status === 412 || status === 503 || status === 507) return "unavailable";
  return "internal";
}

/** Ce que coûte une action, tel que l'app le facture. */
export type Cost = {
  /** Compteur du quota du jour consommé : gros jobs ou assistance. */
  bucket: "gen" | "assist";
  /**
   * Ce qui est lancé (lib/billing/limits) : décide du job réservé et du coût de calcul attendu. Ni
   * « exercise » (app seule) ni « hint » (compris dans Pro, D9 : jamais de devis).
   */
  kind: Exclude<LaunchKind, "exercise" | "hint">;
  /** Coût en centièmes de crédit (unité du ledger). */
  costCenti: number;
  /** Ce qui sera fait, en une phrase (devis lu par l'assistant, en anglais). */
  summary: string;
  /**
   * De quoi parle l'action, pour le dialogue de confirmation que le client montre tel quel à la personne,
   * dans la langue de son compte (messages `mcpConfirm.action.*`). Absent : le dialogue reprend `summary`.
   */
  about?: { course: string; concept?: string; sheet?: string; exercise?: number; exercises?: number };
};

/** Issue d'une demande de confirmation. */
export type Confirmation =
  | { kind: "confirmed" }
  | { kind: "declined"; declined: DeclinedView }
  | { kind: "quote"; quote: QuoteView }
  | { kind: "input_required"; result: InputRequiredResult };

/**
 * Confirmation par élicitation qui n'a pas abouti : refusée par la personne
 * (« decline ») ou fermée / impossible à afficher (« cancel », ex. session non
 * interactive). Jamais de jeton de repli : une confirmation ratée ne se
 * transforme pas en devis que le modèle pourrait confirmer seul.
 */
export type PaymentFields = {
  cost: { credits: number; centi: number };
  balance: { credits: number } | null;
  remaining?: number;
  resetAt?: string;
};

export type DeclinedView = PaymentFields & { action: "decline" | "cancel"; cost_credits: number | null; summary: string };

/** Devis rendu au client qui ne gère pas l'élicitation (second appel avec le jeton). */
export type QuoteView = PaymentFields & {
  cost_credits: number | null;
  balance_credits: number | null;
  balance_after_credits: number | null;
  daily_quota: { kind: "generations" | "assistance"; used: number; limit: number | null };
  summary: string;
  confirmation_token: string;
  expires_in_seconds: number;
  how_to_confirm: string;
};

export type ToolCtx = {
  /** Compte au nom duquel tout s'exécute (issu du jeton, jamais d'un argument). */
  principal: Principal;
  era: Era;
  /** URL publique de l'app (liens « ouvrir dans Cortex »). */
  appOrigin: string;
  signal: AbortSignal;
  /**
   * Résout le cours demandé (identifiant, code ou nom) parmi ceux DU COMPTE et
   * exécute `fn` dans son contexte (tenant, chemins). Cours absent ou d'un autre
   * compte : ToolError « not_found » — même message, aucune requête au tenant.
   */
  inCourse<T>(ref: string | undefined, fn: (course: CourseConfig) => Promise<T>): Promise<T>;
  /**
   * Fait confirmer un coût AVANT toute dépense : élicitation si le client la gère
   * (ère 2026-07-28), sinon devis à jeton unique. `args` = arguments qui
   * déterminent l'action (le jeton n'est valable que pour eux).
   */
  confirm(cost: Cost, args: Record<string, unknown>, token: string | undefined): Promise<Confirmation>;
  /** Signale au client que le travail avance (anti-timeout des appels longs). */
  progress(message: string): Promise<void>;
};

/**
 * Indications publiées avec l'outil (ToolAnnotations de la spec MCP), TOUTES
 * explicites : les annuaires (Claude, ChatGPT) refusent un outil qui en omet, et
 * les valeurs par défaut de la spec (destructif, monde ouvert) seraient fausses
 * pour la plupart des outils. Règles (tests/mcp-identity.test.ts) :
 *  - readOnlyHint : ne change rien au compte (ni données, ni crédits, ni quota) ;
 *  - destructiveHint : effet irréversible pour la personne — dépenser des crédits,
 *    remplacer ou effacer une donnée. Un ajout pur (nouveau cours, nouveau
 *    fichier jamais écrasé, signalement) reste à false ;
 *  - idempotentHint : rappeler avec les mêmes arguments ne change plus rien ;
 *  - openWorldHint : va chercher des données hors du compte Cortex (une URL).
 */
export type ToolHints = {
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  openWorldHint: boolean;
};

/** Lecture gratuite : le cas de tous les outils `read`. */
export const READ_ONLY_HINTS: ToolHints = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
/** Dépense des crédits (et une unité de quota) : irréversible, jamais idempotent. */
export const SPENDING_HINTS: ToolHints = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false };

export type ToolDef<I extends z.ZodObject = z.ZodObject, O extends z.ZodObject = z.ZodObject> = {
  /** ^[a-z][a-z0-9_]*$ — anglais, lu par le modèle. */
  name: string;
  title: string;
  /** Écrite pour qu'un modèle choisisse le bon outil (anglais). */
  description: string;
  /** Clé du namespace mcpTools pour la page « Connecter ton assistant ». */
  userSummary: string;
  kind: ToolKind;
  annotations: ToolHints;
  /** Outil d'écriture qui dépense des crédits (préparation d'un cours) : exige aussi la portée cortex.generate. */
  spends?: boolean;
  /**
   * `_meta` publié avec l'outil : indications qu'un client PEUT exploiter, jamais nécessaires
   * (ex. « openai/fileParams » : ChatGPT y passe un fichier de la conversation). Un client qui
   * les ignore garde le même outil.
   */
  meta?: Record<string, unknown>;
  input: I;
  output: O;
  /**
   * Corps de l'outil. Aucun effet de bord avant une confirmation obtenue
   * (ctx.confirm) pour un outil de génération. Peut rendre un `input_required`
   * (élicitation) via ctx.confirm.
   */
  run(args: z.infer<I>, ctx: ToolCtx): Promise<z.infer<O> | InputRequiredResult>;
  /** Résumé lisible (anglais) placé avant le bloc de données. */
  summarize(out: z.infer<O>): string;
  /**
   * Champs texte que `summarize` recopie déjà en entier (la méthode de start_session) : dans le
   * texte du résultat, le bloc de données les remplace par un renvoi au texte du dessus au lieu de
   * les donner deux fois (le plafond MAX_RESULT_CHARS les comptait double). structuredContent les
   * garde tels quels.
   */
  inSummary?: readonly string[];
  /**
   * Résultat au-dessus de MAX_RESULT_CHARS : une version plus courte (rappelée tant qu'elle dépasse), ou null quand
   * il n'y a plus rien à retirer. Sans elle, un résultat trop grand est refusé (`too_large`). À réserver à un outil
   * dont l'appelant ne peut pas réduire la demande, et dont la sortie dit ce qui manque (un total).
   */
  shrink?(out: z.infer<O>): z.infer<O> | null;
};

/** Libellé anglais d'un compteur du jour (devis, refus). */
export const QUOTA_LABEL: Record<QuoteView["daily_quota"]["kind"], string> = { generations: "generations", assistance: "assistance calls" };

/**
 * Issue d'une confirmation qui N'AUTORISE PAS encore la dépense : la question au
 * client (élicitation), le devis ou le refus, mis en forme pour la sortie de
 * l'outil. null = confirmée, l'outil continue.
 */
export function pendingResult<B extends object>(decision: Confirmation, base: B):
  | InputRequiredResult
  | (B & { status: "confirmation_required"; confirmation: QuoteView })
  | (B & { status: "declined"; declined: DeclinedView })
  | null {
  if (decision.kind === "input_required") return decision.result;
  if (decision.kind === "quote") return { ...base, status: "confirmation_required", confirmation: decision.quote };
  if (decision.kind === "declined") return { ...base, status: "declined", declined: decision.declined };
  return null;
}

export function defineTool<I extends z.ZodObject, O extends z.ZodObject>(def: ToolDef<I, O>): ToolDef<I, O> {
  return def;
}
