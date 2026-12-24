"use client";

import { useEffect } from "react";
import { LIGHT_QUERY, THEME_STORAGE_KEY, parseThemePref, resolveTheme } from "@/lib/ux/theme";

/**
 * Une page introuvable levée par une page serveur (`notFound()`) est rendue par le navigateur :
 * le script du <head> qui pose le thème n'y est jamais exécuté, et l'écran restait sombre pour
 * qui a choisi le clair. Le thème est donc reposé au montage, seulement quand il manque.
 */
export function KeepTheme() {
  useEffect(() => {
    const root = document.documentElement;
    if (root.dataset.theme) return;
    try {
      const pref = parseThemePref(localStorage.getItem(THEME_STORAGE_KEY));
      root.dataset.theme = resolveTheme(pref, window.matchMedia(LIGHT_QUERY).matches ? "light" : "dark");
    } catch {
      // Stockage bloqué : le thème par défaut (sombre) reste en place.
    }
  }, []);
  return null;
}
