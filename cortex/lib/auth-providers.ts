import type { Provider } from "next-auth/providers";
import Google from "next-auth/providers/google";
import Credentials from "next-auth/providers/credentials";
import crypto from "node:crypto";
import { authGet, authRun } from "@/db/auth-store";
import { accountLocaleByEmail } from "@/lib/i18n/account-locale";
import { cookieValue, LOCALE_COOKIE, resolveLocale, type Locale } from "@/lib/i18n/locale";
import { magicLinkMail } from "@/lib/magic-link-mail";
import { log } from "@/lib/metrics";
import { markIntroPending } from "@/lib/onboarding/intro";
import { markRedesignNoticePending } from "@/lib/onboarding/redesign-notice";
import { REVIEW_PROVIDER_ID, authorizeReview, reviewLoginActive, reviewLoginDeclared } from "@/lib/review-login";

/**
 * PROVIDERS D'AUTHENTIFICATION, dérivés de l'environnement.
 *
 *  - Google OAuth : dès que GOOGLE_CLIENT_ID/SECRET sont posés — la voie
 *    d'inscription du produit.
 *  - Lien magique par e-mail : OPT-IN par AUTH_EMAIL_ENABLED=1 ET transport
 *    configuré. Actif par défaut, c'était une seconde voie d'inscription et une
 *    source de spam (n'importe qui pouvait déclencher des envois vers n'importe
 *    quelle adresse).
 *  - Mot de passe du compte démo des relecteurs d'annuaires : seulement si
 *    REVIEW_LOGIN_EMAIL et REVIEW_LOGIN_PASSWORD_HASH sont posées
 *    (lib/review-login). Jamais une voie d'inscription : un seul compte.
 */
/**
 * Le lien magique n'est proposé que si (1) il est ACTIVÉ explicitement
 * (AUTH_EMAIL_ENABLED=1) ET (2) un transport d'envoi est configuré
 * (RESEND_API_KEY ou AUTH_EMAIL_ENDPOINT) : sans transport, le bouton serait
 * mort en prod et le lien finirait dans les logs — la règle la plus stricte
 * des deux gagne.
 */
export function emailLoginConfigured(env: Partial<NodeJS.ProcessEnv> = process.env): boolean {
  return env.AUTH_EMAIL_ENABLED === "1" && !!(env.RESEND_API_KEY || env.AUTH_EMAIL_ENDPOINT);
}

/** Google OAuth disponible ? (clés posées). */
export function googleLoginConfigured(env: Partial<NodeJS.ProcessEnv> = process.env): boolean {
  return !!(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);
}

export function e2eTestLoginConfigured(env: Partial<NodeJS.ProcessEnv> = process.env): boolean {
  return env.E2E_TEST_AUTH === "1" && env.E2E_TEST_RUN === "1";
}

/**
 * Clé de la connexion persona. Le banc local n'en pose pas ; une preview de PR
 * en exige une (garde de démarrage) : son URL est publiée sur un dépôt PUBLIC,
 * et sans clé n'importe qui y entrerait, propriétaire compris.
 */
export function personaKeyAccepted(given: string | undefined, env: Partial<NodeJS.ProcessEnv> = process.env): boolean {
  const expected = env.E2E_PERSONA_KEY ?? "";
  if (!expected) return true;
  const a = Buffer.from(given ?? ""), b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** Connexion relecteur ouverte (page /login) ? Fermée aussi après REVIEW_LOGIN_UNTIL. */
export function reviewLoginConfigured(env: Partial<NodeJS.ProcessEnv> = process.env): boolean {
  return reviewLoginActive(env);
}

export function authProviders(env: Partial<NodeJS.ProcessEnv> = process.env): Provider[] {
  const providers: Provider[] = [];
  if (e2eTestLoginConfigured(env)) {
    providers.push(Credentials({
      id: "e2e-test",
      name: "Persona E2E",
      credentials: { email: { label: "E-mail", type: "email" }, key: { label: "Clé", type: "password" } },
      async authorize(credentials) {
        if (!personaKeyAccepted(typeof credentials?.key === "string" ? credentials.key : undefined, env)) return null;
        const email = String(credentials?.email ?? "").trim().toLowerCase();
        if (!/^[a-z0-9._+-]+@e2e\.cortex\.test$/.test(email)) return null;
        let user = await authGet<{ id: string; email: string; name: string | null }>("SELECT id, email, name FROM users WHERE email = ?", email);
        if (!user) {
          const id = crypto.randomUUID();
          const name = email.split("@")[0].replace(/[._-]+/g, " ");
          await authRun("INSERT INTO users (id, email, name, image, email_verified, created_at, signup_method) VALUES (?,?,?,?,?,?,?)", id, email, name, null, new Date().toISOString(), new Date().toISOString(), "e2e-test");
          // Les personas « intro-… » naissent comme une vraie inscription (intro en attente,
          // e2e/intro.spec.ts) ; les autres restent des comptes d'avant pour ne pas dérouter les parcours.
          if (email.startsWith("intro-")) await markIntroPending(id);
          // Les personas « annonce-… » sont des comptes d'avant le nouveau design : la visite les attend
          // (e2e/annonce.spec.ts).
          if (email.startsWith("annonce-")) await markRedesignNoticePending(id);
          user = { id, email, name };
        }
        return user;
      },
    }));
  }
  if ((env.REVIEW_LOGIN_EMAIL || env.REVIEW_LOGIN_PASSWORD_HASH) && !reviewLoginDeclared(env)) {
    // Fermée faute d'une valeur valable : dit au démarrage, pas découvert par le relecteur.
    log("error", "auth.review_login_misconfigured", { email: !!env.REVIEW_LOGIN_EMAIL, hash: !!env.REVIEW_LOGIN_PASSWORD_HASH });
  }
  if (reviewLoginDeclared(env)) {
    providers.push(Credentials({
      id: REVIEW_PROVIDER_ID,
      name: "Accès relecteur",
      credentials: { email: { label: "E-mail", type: "email" }, password: { label: "Mot de passe", type: "password" } },
      authorize: (credentials, request) => authorizeReview(credentials, request, env),
    }));
  }
  if (emailLoginConfigured(env)) {
    providers.push({
      id: "email",
      type: "email",
      name: "Magic link (e-mail)",
      from: env.AUTH_EMAIL_FROM ?? "cortex@localhost",
      maxAge: 24 * 3600,
      options: {},
      sendVerificationRequest: ({ identifier, url }) => sendMagicLinkReported({ identifier, url }),
    });
  }
  if (googleLoginConfigured(env)) {
    providers.push(Google({ clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET }));
  }
  return providers;
}

/**
 * Envoi du lien, et son échec rendu VISIBLE (audit fuites I14) : Auth.js avale l'erreur et
 * l'étudiant ne lit que « connexion indisponible » ; un quota Resend atteint coupait les
 * connexions par e-mail sans alerte. Journal + Sentry (une fois par heure), sans l'adresse ni
 * le lien ; l'erreur remonte ensuite à Auth.js comme avant.
 */
async function sendMagicLinkReported(p: { identifier: string; url: string }): Promise<void> {
  try {
    await sendMagicLink(p);
  } catch (e) {
    const { captureErrorThrottled, redactMessage } = await import("@/lib/observability");
    const raw = e instanceof Error ? e.message : String(e);
    const message = redactMessage(raw.split(p.identifier).join("<e-mail>").split(p.url).join("<lien>")).slice(0, 300);
    log("error", "auth.magic_link_send_failed", { message });
    captureErrorThrottled("auth.magic_link_send", new Error(`Lien magique non envoyé : ${message}`), { area: "auth", alert: "magic_link_send" });
    throw e;
  }
}

/**
 * Langue de l'e-mail de connexion : celle du compte s'il existe déjà, sinon celle de la page
 * d'où part la demande (cookie du sélecteur, puis Accept-Language), sinon l'anglais. Hors
 * requête (script) ou base indisponible : on n'échoue pas l'envoi pour une langue.
 */
async function magicLinkLocale(email: string): Promise<Locale> {
  const account = await accountLocaleByEmail(email).catch(() => null);
  let cookie: string | null = null;
  let acceptLanguage: string | null = null;
  try {
    const { headers } = await import("next/headers");
    const h = await headers();
    cookie = cookieValue(h.get("cookie"), LOCALE_COOKIE);
    acceptLanguage = h.get("accept-language");
  } catch {}
  return resolveLocale({ account, cookie, acceptLanguage });
}

/** Envoi du magic-link : Resend natif (RESEND_API_KEY), sinon endpoint HTTP
 *  générique (AUTH_EMAIL_ENDPOINT), sinon LOG console (dev €0). */
export async function sendMagicLink({ identifier, url }: { identifier: string; url: string }) {
  const mail = magicLinkMail(await magicLinkLocale(identifier), url);
  const resendKey = process.env.RESEND_API_KEY;
  if (resendKey) {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${resendKey}` },
      body: JSON.stringify({
        from: process.env.AUTH_EMAIL_FROM ?? "Cortex <onboarding@resend.dev>",
        to: [identifier],
        subject: mail.subject,
        html: mail.html,
        text: mail.text,
      }),
    });
    if (!res.ok) throw new Error(`Envoi Resend échoué (HTTP ${res.status}) : ${(await res.text()).slice(0, 300)}`);
    return;
  }
  const endpoint = process.env.AUTH_EMAIL_ENDPOINT;
  if (endpoint) {
    // Endpoint générique (Resend, worker maison…) : POST {to, url}.
    const res = await fetch(endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(process.env.AUTH_EMAIL_TOKEN ? { authorization: `Bearer ${process.env.AUTH_EMAIL_TOKEN}` } : {}),
      },
      body: JSON.stringify({ to: identifier, url, subject: mail.subject }),
    });
    if (!res.ok) throw new Error(`Envoi du magic-link échoué (HTTP ${res.status})`);
    return;
  }
  // Aucun transport configuré. Un magic-link est un JETON DE CONNEXION : on ne
  // l'écrit en clair QUE hors production (dev €0 : c'est ainsi qu'on se
  // connecte sans SMTP). En production, l'écrire dans les logs du conteneur
  // équivaudrait à publier des sessions → on échoue bruyamment.
  if (process.env.NODE_ENV === "production" && process.env.CORTEX_ALLOW_LOGGED_MAGIC_LINK !== "1") {
    throw new Error(
      "Aucun envoi d'e-mail configuré (RESEND_API_KEY ou AUTH_EMAIL_ENDPOINT). " +
      "Le magic-link ne sera PAS écrit dans les logs en production."
    );
  }
  console.log(`\n🔐 [auth] Magic-link pour ${identifier} :\n   ${url}\n`);
}
