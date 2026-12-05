"use client";

import { useEffect } from "react";

type Config = { key: string; apiHost: string; uiHost: string; distinctId: string | null };

/**
 * ANALYTIQUE PRODUIT du navigateur (lib/analytics/posthog) — opt-in : la configuration est
 * lue au runtime (GET /api/ph) et posthog-js n'est téléchargé QUE si une clé est posée et
 * que le navigateur accepte le suivi (Do Not Track, Global Privacy Control). Sans cookie ni
 * stockage local (persistance en mémoire : un nouvel onglet = un nouveau visiteur anonyme),
 * donc sans bannière. Envois par le relais /api/ph (même origine : la CSP ne change pas, et
 * l'IP du visiteur ne part pas). Rien d'automatique hors pages vues : pas de clics, pas
 * d'enregistrement de session, pas de sondages, pas de drapeaux, pas de script distant.
 */
export function ProductAnalytics() {
  useEffect(() => {
    const nav = navigator as Navigator & { globalPrivacyControl?: boolean };
    if (nav.doNotTrack === "1" || nav.globalPrivacyControl === true) return;
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch("/api/ph", { cache: "no-store" });
        if (res.status !== 200 || cancelled) return;
        const config = (await res.json()) as Config;
        const { default: posthog } = await import("posthog-js");
        if (cancelled) return;
        posthog.init(config.key, {
          api_host: config.apiHost,
          ui_host: config.uiHost,
          persistence: "memory",
          respect_dnt: true,
          disable_compression: true, // corps JSON : le relais vérifie la clé du projet
          disable_external_dependency_loading: true,
          disable_session_recording: true,
          disable_surveys: true,
          advanced_disable_flags: true,
          autocapture: false,
          capture_pageview: "history_change",
          capture_pageleave: false,
          capture_dead_clicks: false,
          capture_heatmaps: false,
          capture_exceptions: false,
          capture_performance: false,
          person_profiles: "identified_only",
          save_referrer: true,
        });
        // Identifiant interne seulement (usr_…) : jamais l'adresse e-mail ni le nom.
        if (config.distinctId) posthog.identify(config.distinctId);
      } catch {
        // L'analytique ne casse jamais une page.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);
  return null;
}
