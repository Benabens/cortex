// Budget de temps pour les tests anti-régression (algorithme qui doit rester
// linéaire/borné, pas une SLA de prod) : un seuil en ms absolu est flaky sur un
// runner CI partagé (contention avec les ~400 autres fichiers de test qui
// tournent en parallèle). On calibre la vitesse du runner au moment du test
// (boucle CPU fixe) et on met le seuil nominal à son échelle, borné pour ne
// jamais masquer une vraie régression algorithmique (facteur plafonné à 20).
function runnerSlowdown(): number {
  const t0 = performance.now();
  let acc = 0;
  for (let i = 0; i < 2_000_000; i++) acc += Math.sqrt(i);
  if (acc < 0) throw new Error("unreachable");
  const elapsedMs = performance.now() - t0;
  const BASELINE_MS = 8; // mesuré sur une machine de dev à vide
  return Math.min(20, Math.max(1, elapsedMs / BASELINE_MS));
}

/** Seuil nominal (nominalMs, mesuré à vide) mis à l'échelle de la vitesse du runner courant. */
export function perfBudgetMs(nominalMs: number): number {
  return nominalMs * runnerSlowdown();
}
