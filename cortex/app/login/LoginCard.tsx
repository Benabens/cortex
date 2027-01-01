"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { signIn } from "next-auth/react";
import { ARRIVAL_FOOT_LINK, ArrivalFrame, ArrivalLead, ArrivalNotice, ArrivalPanel, ArrivalSplit, ArrivalTitle } from "@/components/arrivee/ArrivalFrame";
import { LocaleSwitcher } from "@/components/i18n/LocaleSwitcher";
import { Button } from "@/components/ui/Button";
import { Alert } from "@/components/ui/Notice";
import { Field, Input } from "@/components/ui/primitives";
import { loginErrorMessage } from "@/lib/i18n/login-errors";
import { useLocale, useTranslations } from "use-intl/react";

function GoogleGlyph() {
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
      <path fill="#4285F4" d="M17.64 9.2c0-.64-.06-1.25-.16-1.84H9v3.48h4.84a4.14 4.14 0 0 1-1.8 2.72v2.26h2.92c1.7-1.57 2.68-3.88 2.68-6.62z" />
      <path fill="#34A853" d="M9 18c2.43 0 4.47-.8 5.96-2.18l-2.92-2.26c-.8.54-1.83.86-3.04.86-2.34 0-4.32-1.58-5.03-3.7H.96v2.33A9 9 0 0 0 9 18z" />
      <path fill="#FBBC05" d="M3.97 10.72a5.4 5.4 0 0 1 0-3.44V4.95H.96a9 9 0 0 0 0 8.1l3.01-2.33z" />
      <path fill="#EA4335" d="M9 3.58c1.32 0 2.5.45 3.44 1.35l2.58-2.58A9 9 0 0 0 .96 4.95l3.01 2.33C4.68 5.16 6.66 3.58 9 3.58z" />
    </svg>
  );
}

export function LoginCard({
  error,
  callbackUrl,
  google,
  email,
  e2eTest,
  review = false,
  legal,
  landing,
  english,
  contact,
}: {
  error: string | null;
  callbackUrl: string;
  google: boolean;
  email: boolean;
  e2eTest: boolean;
  /** Connexion par mot de passe du compte démo des relecteurs d'annuaires (lib/review-login). */
  review?: boolean;
  /** Liens légaux (LEGAL_*_URL ou vitrine déclarée) ; repli sur `landing` s'ils ne sont pas posés. */
  legal?: { terms: string | null; privacy: string | null; refund?: string | null; notice?: string | null };
  /** Origine de la vitrine, lue côté serveur à la requête (pas de variable figée au build). */
  landing: string;
  /** Traductions anglaises des documents légaux sur la vitrine (legalEnglishLinks). */
  english: { terms: string; privacy: string; notice: string };
  /** Adresse de contact (lib/contact). */
  contact: string;
}) {
  const t = useTranslations("login");
  const router = useRouter();
  // En anglais, les liens légaux mènent à leur traduction ; en français, aux documents qui font foi.
  const inEnglish = useLocale() === "en";
  const termsHref = inEnglish ? english.terms : legal?.terms ?? `${landing}/terms`;
  const privacyHref = inEnglish ? english.privacy : legal?.privacy ?? `${landing}/privacy`;
  const noticeHref = inEnglish ? english.notice : legal?.notice ?? `${landing}/mentions-legales`;
  const [busy, setBusy] = useState<null | "google" | "email" | "review">(null);
  const [addr, setAddr] = useState("");
  const [emailError, setEmailError] = useState<string | null>(null);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [reviewError, setReviewError] = useState<string | null>(null);

  const legalLink = "text-ink-2 underline decoration-line-strong underline-offset-[0.22em] transition-colors duration-quick hover:text-ink-1";

  return (
    <ArrivalFrame
      dots
      brandHref={landing}
      footer={
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 border-t border-line pt-3">
          <p className="flex flex-wrap items-center gap-x-5">
            <a href={noticeHref} className={ARRIVAL_FOOT_LINK}>
              {t("legalNotice")}
            </a>
            <a href={`mailto:${contact}`} className={ARRIVAL_FOOT_LINK}>
              {t("contact")}
            </a>
            {/* Discret : seuls les relecteurs des annuaires de connecteurs en ont l'usage. */}
            {review && !reviewOpen && (
              <button type="button" onClick={() => setReviewOpen(true)} className={ARRIVAL_FOOT_LINK}>
                {t("reviewerAccess")}
              </button>
            )}
          </p>
          {/* Avant connexion, le choix vit dans un cookie ; il est copié sur le compte à la première visite. */}
          <LocaleSwitcher persist={false} />
        </div>
      }
    >
      <ArrivalSplit
        intro={
          <>
            <ArrivalTitle>{t("title")}</ArrivalTitle>
            <ArrivalLead>{t("tagline")}</ArrivalLead>
          </>
        }
      >
        <ArrivalPanel>
          {error === "EmailWait" ? (
            // Pas un échec : le lien est déjà parti, il faut juste patienter.
            <ArrivalNotice role="alert" className="mb-5">{loginErrorMessage(error, t)}</ArrivalNotice>
          ) : error && <Alert className="mb-5">{loginErrorMessage(error, t)}</Alert>}

          <div className="flex flex-col gap-3">
            {e2eTest && (
              <Button
                type="button"
                data-testid="e2e-login"
                disabled={busy !== null}
                onClick={() => {
                  setBusy("email");
                  const params = new URLSearchParams(window.location.search);
                  const email = params.get("persona") ?? "alice@e2e.cortex.test";
                  // Clé exigée par une preview de PR (lib/auth-providers, personaKeyAccepted) ; vide en local.
                  void signIn("e2e-test", { email, key: params.get("persona_key") ?? "", callbackUrl });
                }}
                className="w-full border-dashed"
              >
                {t("e2eLogin")}
              </Button>
            )}
            {google && (
              // Le bouton principal de l'app : aplat clair à texte sombre (inversé en clair), jamais bleu.
              <Button
                type="button"
                variant="primary"
                size="lg"
                disabled={busy !== null}
                onClick={() => {
                  setBusy("google");
                  void signIn("google", { callbackUrl });
                }}
                className="w-full"
              >
                <GoogleGlyph />
                {busy === "google" ? t("redirecting") : t("continueGoogle")}
              </Button>
            )}

            {email && (
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  const address = addr.trim();
                  if (!address) return;
                  setBusy("email");
                  setEmailError(null);
                  // Sans redirection : on choisit nous-mêmes la page d'arrivée (/verify-request,
                  // avec l'adresse en query) plutôt que celle, sans adresse, que NextAuth calculerait.
                  const res = await signIn("email", { email: address, callbackUrl, redirect: false }).catch(() => null);
                  if (res?.ok && !res.error) {
                    router.push(`/verify-request?email=${encodeURIComponent(address)}`);
                    return;
                  }
                  setEmailError(loginErrorMessage(res?.error ?? "unknown", t));
                  setBusy(null);
                }}
                className="flex flex-col gap-3"
              >
                {google && (
                  <div className="flex items-center gap-3 text-[0.75rem] text-ink-3">
                    <span className="h-px flex-1 bg-line" />
                    {t("or")}
                    <span className="h-px flex-1 bg-line" />
                  </div>
                )}
                <Field label={t("emailLabel")} error={emailError}>
                  {(control) => (
                    <Input
                      {...control}
                      type="email"
                      required
                      autoComplete="email"
                      value={addr}
                      onChange={(e) => setAddr(e.target.value)}
                      placeholder={t("emailPlaceholder")}
                    />
                  )}
                </Field>
                {/* Chemin secondaire tant que Google est là : le bouton clair reste l'action principale. */}
                <Button type="submit" variant={google ? "secondary" : "primary"} size={google ? "md" : "lg"} disabled={busy !== null} className="w-full">
                  {busy === "email" ? t("sending") : t("sendLink")}
                </Button>
              </form>
            )}

            {review && reviewOpen && (
              <form
                data-testid="review-login"
                onSubmit={async (e) => {
                  e.preventDefault();
                  const form = new FormData(e.currentTarget);
                  setBusy("review");
                  setReviewError(null);
                  // Sans redirection : une faute de frappe garde la page et son callbackUrl
                  // (retour au consentement du connecteur MCP après la connexion).
                  const res = await signIn("review", {
                    email: String(form.get("email") ?? "").trim(),
                    password: String(form.get("password") ?? ""),
                    redirect: false,
                    callbackUrl,
                  });
                  if (res?.ok && !res.error) {
                    window.location.assign(res.url ?? callbackUrl);
                    return;
                  }
                  setReviewError(loginErrorMessage(res?.code === "rate_limited" ? "rate_limited" : "CredentialsSignin", t));
                  setBusy(null);
                }}
                className="flex flex-col gap-3 border-t border-line pt-4"
              >
                <Field label={t("emailLabel")}>
                  {(control) => (
                    <Input
                      {...control}
                      name="email"
                      type="email"
                      required
                      // Ouvert par un clic sur « Accès relecteur » : le focus suit, au clavier aussi.
                      autoFocus
                      autoComplete="username"
                    />
                  )}
                </Field>
                <Field label={t("passwordLabel")} error={reviewError}>
                  {(control) => <Input {...control} name="password" type="password" required autoComplete="current-password" />}
                </Field>
                <Button type="submit" variant="secondary" disabled={busy !== null} className="w-full">
                  {busy === "review" ? t("signingIn") : t("signIn")}
                </Button>
              </form>
            )}

            {!google && !email && !e2eTest && !review && <p className="text-[0.875rem] leading-normal text-ink-2">{t("noMethod")}</p>}
          </div>

          <p className="mt-5 text-[0.75rem] leading-relaxed text-ink-3">
            {t.rich("legal", {
              terms: (chunks) => <a href={termsHref} className={legalLink}>{chunks}</a>,
              privacy: (chunks) => <a href={privacyHref} className={legalLink}>{chunks}</a>,
            })}
          </p>
        </ArrivalPanel>
      </ArrivalSplit>
    </ArrivalFrame>
  );
}
