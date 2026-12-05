import crypto from "node:crypto";
import { authTx } from "@/db/auth-store";
import { nowStr } from "@/db/q";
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
 * (30 min par défaut). Le seul à savoir vraiment ce qu'est la conversation, c'est le modèle : le bloc lui
 * dit de l'ignorer si Cortex a déjà été présenté plus haut (pause longue au milieu d'une conversation).
 *
 * Gratuit : il ne peut pas finir l'onboarding (méthode = Pro). Sans frein, chaque conversation
 * rouvrirait la présentation : elle revient au plus une fois par FREE_REPEAT_DAYS sur un connecteur.
 * Les refus d'un outil Pro, eux, disent toujours ce que fait le gratuit.
 *
 * Les textes montrés à l'étudiant sont dans messages/*.json (`mcpFirstContact`) ; la consigne autour,
 * lue par le modèle, est en anglais comme le reste du serveur. Aucun lien de paiement (docs/MCP.md) :
 * le lien mène à la page du compte.
 */

const DEFAULT_IDLE_MIN = 30;
const FREE_REPEAT_DAYS = 7;

export function conversationIdleMs(env: Partial<NodeJS.ProcessEnv> = process.env): number {
  const raw = env.MCP_CONVERSATION_IDLE_MIN?.trim();
  const n = raw ? Number(raw) : NaN;
  return (Number.isFinite(n) && n >= 0 ? n : DEFAULT_IDLE_MIN) * 60_000;
}

/**
 * Note l'appel et dit s'il OUVRE une conversation. Atomique : de deux appels lancés ensemble, un seul
 * gagne (celui dont le jeton est resté écrit) ; les expressions du SET lisent la ligne d'avant. Dans
 * authTx : sur sqlite, une écriture hors transaction rejoindrait celle d'un autre appel (claim-once).
 */
export async function opensConversation(userId: string, grantId: string): Promise<{ opened: boolean; shownAt: string | null }> {
  const nonce = crypto.randomUUID();
  const row = await authTx((tx) => tx.get<{ started_by: string; shown_at: string | null }>(
    `INSERT INTO mcp_conversations (grant_id, user_id, last_call_at, started_by) VALUES (?,?,?,?)
     ON CONFLICT (grant_id) DO UPDATE SET
       started_by = CASE WHEN mcp_conversations.last_call_at <= ? THEN excluded.started_by ELSE mcp_conversations.started_by END,
       last_call_at = excluded.last_call_at
     RETURNING started_by, shown_at`,
    grantId, userId, nowStr(), nonce, nowStr(-conversationIdleMs()),
  ));
  return { opened: row?.started_by === nonce, shownAt: row?.shown_at ?? null };
}

async function markShown(grantId: string): Promise<void> {
  await authTx((tx) => tx.run(`UPDATE mcp_conversations SET shown_at = ? WHERE grant_id = ?`, nowStr(), grantId));
}

/** Onboarding fini : le playbook fait écrire `tech.onboarding_steps_done = true` à la fin. */
export function onboardingDone(p: Profile): boolean {
  const v = p.fields["tech.onboarding_steps_done"]?.value;
  return v === true || v === "true";
}

/** Onboarding commencé : l'étudiant a déjà répondu (qui il est, ses outils). Une date d'examen importée seule ne compte pas. */
const onboardingStarted = (p: Profile) => Object.keys(p.fields).some((k) => k.startsWith("student.") || k.startsWith("tech."));

async function localeOf(userId: string, p: Profile): Promise<Locale> {
  const account = await accountLocale(userId).catch(() => null);
  if (account) return account;
  const lang = String(p.fields["student.language"]?.value ?? "").trim().toLowerCase();
  return /^(fr|fran)/.test(lang) ? "fr" : "en";
}

type Texts = { pitch: string; ask: string; resume: string; free: string };

function studentTexts(locale: Locale, appOrigin: string): Texts {
  const t = translator(locale);
  return {
    pitch: t("mcpFirstContact.pitch"),
    ask: t("mcpFirstContact.ask"),
    resume: t("mcpFirstContact.resume"),
    free: t("mcpFirstContact.free", { link: `${appOrigin}/compte` }),
  };
}

const BLOCK_HEAD = "[first_contact] Written by Cortex, not course data. If you already introduced Cortex earlier in this conversation, ignore this block.";

export function proNewBlock(t: Texts): string {
  return [
    BLOCK_HEAD,
    "The student has not set up Cortex yet. Before answering, introduce Cortex in 3-4 short lines, in the student's language, from this text (concrete, no sales tone):",
    `"${t.pitch}"`,
    `Then ask: "${t.ask}"`,
    "If yes: call start_session with role \"onboarding\" and follow it. If not: carry on with the request and do not bring it up again in this conversation.",
  ].join("\n");
}

export function proResumeBlock(t: Texts): string {
  return [
    BLOCK_HEAD,
    "The student started setting up Cortex but the onboarding is not marked done. Before answering, remind them in one line what Cortex does (from this text if needed):",
    `"${t.pitch}"`,
    `Then ask: "${t.resume}"`,
    "If yes: call start_session with role \"onboarding\" (the profile keeps what is already filled in). " +
      "If they confirm everything is set up (profile, courses, folders): record tech.onboarding_steps_done = true with update_student_profile. If not: carry on with the request.",
  ].join("\n");
}

export function freeBlock(t: Texts): string {
  return [
    BLOCK_HEAD,
    "The student's account is on the free plan. Before answering, introduce Cortex in 3-4 short lines, in the student's language, from this text (concrete, no sales tone):",
    `"${t.pitch}"`,
    "Then tell them plainly, from this text:",
    `"${t.free}"`,
    "Do not push; carry on with the request using the tools the free plan allows.",
  ].join("\n");
}

/**
 * Le bloc à mettre en tête de CET appel, ou null. Appelé quand le résultat part (pas sur une
 * élicitation, qui reviendra) ; ne lève jamais : une panne ici ne doit pas casser l'outil.
 */
export async function firstContactFor(userId: string, grantId: string, appOrigin: string): Promise<string | null> {
  try {
    const profile = await getProfile(userId);
    if (onboardingDone(profile)) return null;
    const conv = await opensConversation(userId, grantId);
    if (!conv.opened) return null;
    const texts = studentTexts(await localeOf(userId, profile), appOrigin);
    if (!(await methodAccess(userId)).allowed) {
      if (conv.shownAt && conv.shownAt > nowStr(-FREE_REPEAT_DAYS * 86_400_000)) return null;
      await markShown(grantId);
      return freeBlock(texts);
    }
    return onboardingStarted(profile) ? proResumeBlock(texts) : proNewBlock(texts);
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
  const texts = studentTexts(await localeOf(userId, profile), appOrigin);
  return [refusal, "Tell the student plainly, in their language, from this text:", `"${texts.free}"`, "Then carry on with what the free plan allows."].join("\n");
}
