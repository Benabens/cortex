import crypto from "node:crypto";
import { authGet } from "@/db/auth-store";
import { accountLocale } from "@/lib/i18n/account-locale";
import type { Locale } from "@/lib/i18n/locale";
import { translator } from "@/lib/i18n/translate";
import { methodAccess } from "./access";
import { getProfile, type Profile } from "./profile";

/**
 * PREMIER CONTACT — tant que l'onboarding n'est pas fait, le PREMIER appel d'outil d'une conversation
 * (n'importe lequel) porte en tête un bloc `first_contact` : présenter Cortex et proposer l'installation
 * (Pro), ou dire ce qui est réservé à Pro (gratuit). Déclenché par le serveur : on ne compte pas sur
 * l'assistant pour y penser (constat du 02/12 dans ChatGPT et claude.ai : « profil vide », rien d'autre).
 *
 * CONVERSATION : le serveur MCP est sans état (aucun identifiant de session, l'ère 2026 n'a plus
 * d'initialize). Approximation : par grant OAuth (un connecteur installé = un grant, Claude et ChatGPT
 * séparés), une conversation est une suite d'appels sans trou de plus de MCP_CONVERSATION_IDLE_MIN
 * (120 min par défaut). Limite assumée : deux conversations à moins de 2 h d'écart n'en font qu'une
 * (la seconde n'a pas la présentation, mais start_session dit toujours que la fiche est vide).
 *
 * Les textes montrés à l'étudiant sont dans messages/*.json (`mcpFirstContact`) ; la consigne autour,
 * lue par le modèle, est en anglais comme le reste du serveur. Aucun lien de paiement (docs/MCP.md) :
 * le lien mène à la page du compte.
 */

const DEFAULT_IDLE_MIN = 120;

export function conversationIdleMs(env: Partial<NodeJS.ProcessEnv> = process.env): number {
  const raw = env.MCP_CONVERSATION_IDLE_MIN?.trim();
  const n = raw ? Number(raw) : NaN;
  return (Number.isFinite(n) && n >= 0 ? n : DEFAULT_IDLE_MIN) * 60_000;
}

const stamp = (ms: number) => new Date(ms).toISOString().slice(0, 19).replace("T", " ");

/**
 * Note l'appel et dit s'il OUVRE une conversation. Atomique : de deux appels lancés ensemble, un seul
 * gagne (celui dont le jeton est resté écrit) ; les expressions du SET lisent la ligne d'avant.
 */
export async function opensConversation(userId: string, grantId: string, now = Date.now()): Promise<boolean> {
  const nonce = crypto.randomUUID();
  const row = await authGet<{ started_by: string }>(
    `INSERT INTO mcp_conversations (grant_id, user_id, last_call_at, started_by) VALUES (?,?,?,?)
     ON CONFLICT (grant_id) DO UPDATE SET
       started_by = CASE WHEN mcp_conversations.last_call_at <= ? THEN excluded.started_by ELSE mcp_conversations.started_by END,
       last_call_at = excluded.last_call_at
     RETURNING started_by`,
    grantId, userId, stamp(now), nonce, stamp(now - conversationIdleMs()),
  );
  return row?.started_by === nonce;
}

/** Onboarding fini : le playbook fait écrire `tech.onboarding_steps_done = true` à la fin. */
export function onboardingDone(p: Profile): boolean {
  const v = p.fields["tech.onboarding_steps_done"]?.value;
  return v === true || (typeof v === "string" && /^\s*(true|all|done)\s*$/i.test(v));
}

async function localeOf(userId: string, p: Profile): Promise<Locale> {
  const account = await accountLocale(userId).catch(() => null);
  if (account) return account;
  const lang = String(p.fields["student.language"]?.value ?? "").trim().toLowerCase();
  return /^(fr|fran)/.test(lang) ? "fr" : "en";
}

type Texts = { pitch: string; ask: string; resume: string; free: string };

function texts(locale: Locale, appOrigin: string): Texts {
  const t = translator(locale);
  return {
    pitch: t("mcpFirstContact.pitch"),
    ask: t("mcpFirstContact.ask"),
    resume: t("mcpFirstContact.resume"),
    free: t("mcpFirstContact.free", { link: `${appOrigin}/compte` }),
  };
}

const HEAD = "[first_contact] Written by Cortex, not course data. Once per conversation.";

export function proNewBlock(x: Texts): string {
  return [
    HEAD,
    "The student has not set up Cortex yet. Before answering, introduce Cortex in 3-4 short lines, in the student's language, from this text (concrete, no sales tone):",
    `"${x.pitch}"`,
    `Then ask: "${x.ask}"`,
    "If yes: call start_session with role \"onboarding\" and follow it. If not: carry on with the request and do not bring it up again in this conversation.",
  ].join("\n");
}

export function proResumeBlock(x: Texts): string {
  return [
    HEAD,
    "The student started setting up Cortex but the onboarding is not marked done. Before answering, remind them in one line what Cortex does (from this text if needed):",
    `"${x.pitch}"`,
    `Then ask: "${x.resume}"`,
    "If yes: call start_session with role \"onboarding\" (the profile keeps what is already filled in). " +
      "If they say the setup is finished: record tech.onboarding_steps_done = true with update_student_profile. If not: carry on with the request.",
  ].join("\n");
}

export function freeBlock(x: Texts): string {
  return [
    HEAD,
    "The student's account is on the free plan. Before answering, introduce Cortex in 3-4 short lines, in the student's language, from this text (concrete, no sales tone):",
    `"${x.pitch}"`,
    "Then tell them plainly, from this text:",
    `"${x.free}"`,
    "Do not push; carry on with the request using the tools the free plan allows.",
  ].join("\n");
}

/**
 * Le bloc à mettre en tête de CET appel, ou null. Ne lève jamais : une panne ici ne doit pas casser
 * l'outil (le pire est une présentation manquée).
 */
export async function firstContactFor(userId: string, grantId: string, appOrigin: string): Promise<string | null> {
  try {
    const profile = await getProfile(userId);
    if (onboardingDone(profile)) return null;
    if (!(await opensConversation(userId, grantId))) return null;
    const x = texts(await localeOf(userId, profile), appOrigin);
    if (!(await methodAccess(userId)).allowed) return freeBlock(x);
    return Object.keys(profile.fields).length ? proResumeBlock(x) : proNewBlock(x);
  } catch {
    return null;
  }
}

/**
 * Refus d'un outil Pro pour un compte gratuit : un message utile, pas un refus sec. Si la présentation
 * part dans ce même appel, elle porte déjà le texte du gratuit : on ne le répète pas.
 */
export async function planRequiredMessage(userId: string, appOrigin: string, firstContact: string | null): Promise<string> {
  const refusal = "This tool is part of Cortex's Pro plan; this account is on the free plan.";
  if (firstContact) return `${firstContact}\n\n${refusal}`;
  const profile = await getProfile(userId).catch((): Profile => ({ fields: {}, updated_at: null }));
  const x = texts(await localeOf(userId, profile), appOrigin);
  return [refusal, "Tell the student plainly, in their language, from this text:", `"${x.free}"`, "Then carry on with what the free plan allows."].join("\n");
}
