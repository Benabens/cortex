"use client";

import { useState } from "react";
import { signIn } from "next-auth/react";
import { Check } from "lucide-react";
import { ArrivalFrame, ArrivalLead, ArrivalPanel, ArrivalSplit, ArrivalTitle } from "@/components/arrivee/ArrivalFrame";
import { Button } from "@/components/ui/Button";
import { Alert } from "@/components/ui/Notice";
import { loginErrorMessage } from "@/lib/i18n/login-errors";
import { useTranslations } from "use-intl/react";

/** Repère sans glyphe (zone à usage privé) : il ne peut pas se trouver dans une traduction. */
const ADDRESS_MARK = "\uE000";

/**
 * Page d'arrivée après « Recevoir un lien de connexion » : le cadre de /login, dont elle prend
 * la suite (même titre à gauche, le panneau change à droite). NextAuth ne
 * transmet pas l'adresse à `pages.verifyRequest` (seulement `provider`/`type`) — LoginCard
 * nous l'a donnée par la query (`redirect: false` côté client, voir LoginCard.tsx). Sans
 * elle (lien direct, repli NextAuth), seul « changer d'adresse » reste possible.
 */
export function VerifyRequestCard({ email, callbackUrl }: { email: string | null; callbackUrl: string }) {
  const t = useTranslations("verifyRequest");
  const loginT = useTranslations("login");
  const [state, setState] = useState<"idle" | "sending" | "sent">("idle");
  const [error, setError] = useState<string | null>(null);

  async function resend() {
    if (!email) return;
    setState("sending");
    setError(null);
    const res = await signIn("email", { email, callbackUrl, redirect: false }).catch(() => null);
    if (res?.ok && !res.error) {
      setState("sent");
      return;
    }
    setError(loginErrorMessage(res?.error ?? "unknown", loginT));
    setState("idle");
  }

  // L'adresse ressort dans la phrase (on y repère une faute de frappe) : la phrase traduite est
  // coupée autour d'un repère posé à la place de l'adresse, quel que soit l'ordre des mots.
  const [sentBefore, sentAfter = ""] = t("sentTo", { email: ADDRESS_MARK }).split(ADDRESS_MARK);

  return (
    <ArrivalFrame>
      <ArrivalSplit
        intro={
          <>
            <ArrivalTitle>{t("title")}</ArrivalTitle>
            <ArrivalLead>
              {email ? (
                <>
                  {sentBefore}
                  <span className="font-medium text-ink-1 [overflow-wrap:anywhere]">{email}</span>
                  {sentAfter}
                </>
              ) : (
                t("sentGeneric")
              )}
            </ArrivalLead>
          </>
        }
      >
        <ArrivalPanel>
          <p className="text-[0.875rem] leading-normal text-ink-2">{t("spamHint")}</p>

          {error && <Alert className="mt-4">{error}</Alert>}
          {state === "sent" && (
            <p role="status" className="mt-4 flex items-center gap-2 text-[0.875rem] font-medium text-ink-1">
              <Check className="size-4 shrink-0 text-accent-hi" strokeWidth={2} aria-hidden="true" />
              {t("resent")}
            </p>
          )}

          <div className="mt-5 flex flex-col gap-3">
            {email && (
              <Button type="button" variant="secondary" disabled={state === "sending"} onClick={resend} className="w-full">
                {state === "sending" ? t("resending") : t("resend")}
              </Button>
            )}
            <Button href="/login" variant="ghost" className="w-full">
              {email ? t("changeAddress") : t("backToLogin")}
            </Button>
          </div>
        </ArrivalPanel>
      </ArrivalSplit>
    </ArrivalFrame>
  );
}
