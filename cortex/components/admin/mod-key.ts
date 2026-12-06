"use client";

import { useSyncExternalStore } from "react";

const noop = () => () => {};
const isMac = () => /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

/** La touche de commande telle qu'elle est gravée sur le clavier : « ⌘ » sur Mac, « Ctrl » ailleurs. */
export function useModKey(): "⌘" | "Ctrl" {
  return useSyncExternalStore(noop, () => (isMac() ? "⌘" : "Ctrl"), () => "⌘");
}

const SINGLE_KEYS = "cortex-admin-single-keys";

/** Raccourcis à une touche (G puis lettre, ?) : désactivables (WCAG 2.1.4), réglage gardé dans ce navigateur. */
export function singleKeysOn(): boolean {
  try {
    return localStorage.getItem(SINGLE_KEYS) !== "off";
  } catch {
    return true;
  }
}

export function setSingleKeys(on: boolean): void {
  try {
    if (on) localStorage.removeItem(SINGLE_KEYS);
    else localStorage.setItem(SINGLE_KEYS, "off");
  } catch {
    // Stockage refusé (navigation privée) : le réglage ne tient que jusqu'au rechargement.
  }
}
