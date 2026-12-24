"use client"; // Obligatoire (error boundary). global-error REMPLACE le layout racine.

import { useEffect, useState } from "react";
import "./typography.css";
import { THEME_STORAGE_KEY, LIGHT_QUERY, parseThemePref, resolveTheme } from "@/lib/ux/theme";
import { captureClientError } from "@/lib/observability-browser";
import { cookieValue, isLocale, LOCALE_COOKIE, negotiateLocale, type Locale } from "@/lib/i18n/locale";
import { MESSAGES } from "@/lib/i18n/messages";

// Palette autonome des deux thèmes (le CSS global peut être la cause du crash). Rendue comme
// enfant texte de <style> : aucun caractère que React échapperait (& < > " ').
const PALETTE = `
:root{color-scheme:dark;--ge-bg:#050608;--ge-ink:#eceef2;--ge-muted:rgba(236,238,242,0.7);--ge-faint:#83878f;--ge-light:rgba(28,32,39,0.7);--ge-cta:#2764ec;--ge-cta-hover:#1f5ad8;--ge-cta-ink:#ffffff;--ge-focus:#7aa2ff}
:root[data-theme=light]{color-scheme:light;--ge-bg:#d5dae2;--ge-ink:#0b0d10;--ge-muted:rgba(11,13,16,0.76);--ge-faint:#4d525a;--ge-light:rgba(243,245,248,0.7);--ge-cta:#2764ec;--ge-cta-hover:#1f5ad8;--ge-cta-ink:#ffffff;--ge-focus:#1b4dc6}
.ge-cta:hover{background:var(--ge-cta-hover)!important}
.ge-cta:focus-visible{outline:2px solid var(--ge-focus);outline-offset:2px}
.ge-x{box-sizing:border-box;width:100%;max-width:72rem;margin:0 auto;padding-inline:1.25rem}
@media (min-width:640px){.ge-x{padding-inline:2rem}}`;

/**
 * Erreur CRITIQUE au niveau du layout racine : global-error remplace tout le
 * document, il doit donc rendre ses propres <html>/<body>. Styles inline et
 * palette littérale des deux thèmes : aucune dépendance au CSS global (qui peut
 * être la cause du crash). Le thème choisi (lib/ux/theme) est réappliqué au montage.
 * Même composition que les autres impasses (components/arrivee/ArrivalDeadEnd) : logotype en
 * haut à gauche, lumière neutre du haut, titre en Funnel Display, une sortie.
 */
export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  // Le premier rendu reste identique serveur/client ; la préférence du navigateur prend
  // ensuite le relais sans dépendre du provider du layout, absent dans global-error.
  const [locale, setLocale] = useState<Locale>("en");
  const t = MESSAGES[locale].globalError;
  useEffect(() => {
    const cookie = cookieValue(document.cookie, LOCALE_COOKIE);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- global-error n'a pas de contexte serveur pour cette préférence client
    setLocale(isLocale(cookie) ? cookie : negotiateLocale(navigator.languages.join(",")) ?? "en");
  }, []);

  useEffect(() => {
    console.error(error);
    captureClientError(error);
  }, [error]);

  useEffect(() => {
    try {
      const pref = parseThemePref(localStorage.getItem(THEME_STORAGE_KEY));
      const system = window.matchMedia(LIGHT_QUERY).matches ? "light" : "dark";
      document.documentElement.dataset.theme = resolveTheme(pref, system);
    } catch {
      // stockage bloqué : sombre par défaut
    }
  }, []);

  return (
    <html lang={locale}>
      <head>
        <style>{PALETTE}</style>
      </head>
      <body style={{ margin: 0 }}>
        <main
          style={{
            minHeight: "100dvh",
            display: "flex",
            flexDirection: "column",
            background: "radial-gradient(ellipse 62% 34rem at 50% 0%, var(--ge-light), transparent 72%) no-repeat var(--ge-bg)",
            color: "var(--ge-ink)",
            fontFamily: "'Funnel Sans', -apple-system, BlinkMacSystemFont, sans-serif",
          }}
        >
          <div className="ge-x" style={{ paddingTop: "1.75rem" }}>
            {/* Wordmark autonome : Funnel Display de app/typography.css, importé en tête de fichier. */}
            <div
              style={{
                display: "flex",
                alignItems: "center",
                minHeight: 44,
                fontFamily: "'Funnel Display', 'Funnel Sans', sans-serif",
                fontSize: "1.2rem",
                fontWeight: 700,
                letterSpacing: "-0.04em",
                lineHeight: 1,
              }}
            >
              {/* i18n-allow: nom de marque */}
              cortex
              <span
                aria-hidden="true"
                style={{ display: "inline-block", alignSelf: "center", width: "0.17em", height: "0.17em", margin: "0.42em 0 0 0.035em", borderRadius: "50%", background: "#2764ec" }}
              />
            </div>
          </div>
          <div className="ge-x" style={{ flex: 1, display: "flex", flexDirection: "column", justifyContent: "center", paddingBlock: "3rem" }}>
            <h1
              style={{
                fontFamily: "'Funnel Display', 'Funnel Sans', sans-serif",
                fontSize: "clamp(1.75rem, 3.6vw, 2.75rem)",
                fontWeight: 460,
                lineHeight: 1.08,
                letterSpacing: "-0.02em",
                margin: 0,
              }}
            >
              {t.title}
            </h1>
            <p style={{ maxWidth: "34rem", fontSize: "1rem", lineHeight: 1.5, color: "var(--ge-muted)", margin: "1rem 0 0" }}>
              {t.description}
            </p>
            {error?.digest && (
              <p style={{ fontSize: "0.8125rem", color: "var(--ge-faint)", margin: "0.75rem 0 0", fontVariantNumeric: "tabular-nums" }}>
                {t.reference.replace("{digest}", error.digest)}
              </p>
            )}
            <div style={{ marginTop: "1.75rem" }}>
              <button
                className="ge-cta"
                onClick={() => reset()}
                style={{
                  appearance: "none",
                  cursor: "pointer",
                  border: "1px solid transparent",
                  borderRadius: 4,
                  minHeight: 44,
                  padding: "0 1.25rem",
                  fontSize: "0.875rem",
                  fontFamily: "inherit",
                  fontWeight: 500,
                  color: "var(--ge-cta-ink)",
                  background: "var(--ge-cta)",
                }}
              >
                {t.reload}
              </button>
            </div>
          </div>
        </main>
      </body>
    </html>
  );
}
