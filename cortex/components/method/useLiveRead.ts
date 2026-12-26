"use client";

import { useEffect } from "react";

/** Entre deux relectures, page visible ; un dossier lent à lire est relu moins souvent. */
const LIVE_MS = 4_000;
const REST_FACTOR = 10;

/**
 * Relit en direct ce qui est sur le disque : au montage, quand la fenêtre reprend le focus, et tant que la page est
 * visible à intervalle régulier. Jamais deux lectures à la fois, rien en arrière-plan. `read` (stable, useCallback)
 * reçoit `alive` : faux une fois la page partie ou `read` changé, le résultat est alors à jeter. Ses erreurs sont à lui.
 */
export function useLiveRead(read: ((alive: () => boolean) => Promise<void>) | null) {
  useEffect(() => {
    if (!read) return;
    let alive = true;
    let busy = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const visible = () => document.visibilityState === "visible";
    const run = async () => {
      if (busy || !alive || !visible()) return;
      busy = true;
      clearTimeout(timer);
      const start = performance.now();
      await read(() => alive).catch(() => {});
      busy = false;
      if (alive && visible()) timer = setTimeout(run, Math.max(LIVE_MS, REST_FACTOR * (performance.now() - start)));
    };
    const wake = () => { if (visible()) void run(); };
    window.addEventListener("focus", wake);
    document.addEventListener("visibilitychange", wake);
    void run();
    return () => {
      alive = false;
      clearTimeout(timer);
      window.removeEventListener("focus", wake);
      document.removeEventListener("visibilitychange", wake);
    };
  }, [read]);
}
