/**
 * CONSOLE ADMIN — mouvements du MRR entre deux dates, purs (comme ChartMogul). Chaque compte passe
 * d'un MRR de début à un MRR de fin (lib/admin/revenue) et cet écart tombe dans une seule case :
 *  - nouveau : 0 → plus de 0, sans aucune facture avant le début ;
 *  - réactivation : 0 → plus de 0, après une interruption (une facture plus ancienne existe) ;
 *  - hausse / baisse : plus de 0 des deux côtés, montant mensuel plus haut / plus bas ;
 *  - perte : plus de 0 → 0 (désabonnement ou renouvellement jamais encaissé).
 * La somme des cases redonne l'écart du MRR total (les pertes et baisses sont négatives).
 */
import { mrrByUserAt, round2, type MrrIndex } from "./revenue";

export type MovementKind = "new" | "reactivation" | "expansion" | "contraction" | "churn";
export const MOVEMENT_KINDS: readonly MovementKind[] = ["new", "reactivation", "expansion", "contraction", "churn"];

export type Movements = Record<MovementKind, number> & { net: number; counts: Record<MovementKind, number> };

const zero = (): Record<MovementKind, number> => ({ new: 0, reactivation: 0, expansion: 0, contraction: 0, churn: 0 });

/** Montants arrondis au centime ; le solde se calcule sur les sommes exactes, avant arrondi. */
function finalize(sums: Record<MovementKind, number>, counts: Movements["counts"]): Movements {
  const rounded = Object.fromEntries(MOVEMENT_KINDS.map((k) => [k, round2(sums[k])])) as Record<MovementKind, number>;
  return { ...rounded, net: round2(MOVEMENT_KINDS.reduce((s, k) => s + sums[k], 0)), counts };
}

export function mrrMovements(index: MrrIndex, from: number, to: number): Movements {
  const before = mrrByUserAt(index, from);
  const after = mrrByUserAt(index, to);
  const sums = zero();
  const counts = zero();
  const add = (kind: MovementKind, usd: number) => {
    sums[kind] += usd;
    counts[kind] += 1;
  };
  for (const userId of new Set([...before.keys(), ...after.keys()])) {
    const a = before.get(userId) ?? 0;
    const b = after.get(userId) ?? 0;
    if (Math.abs(b - a) < 0.005) continue;
    if (a === 0) add((index.byUser.get(userId) ?? []).some((inv) => inv.paidAt < from) ? "reactivation" : "new", b);
    else if (b === 0) add("churn", -a);
    else add(b > a ? "expansion" : "contraction", b - a);
  }
  return finalize(sums, counts);
}

/** Somme de mouvements enchaînés (tranches d'une période) : ce qu'un pont début → fin montre, sans effacer un compte venu puis reparti. */
export function sumMovements(list: Movements[]): Movements {
  const sums = zero();
  const counts = zero();
  for (const m of list) {
    for (const k of MOVEMENT_KINDS) {
      sums[k] += m[k];
      counts[k] += m.counts[k];
    }
  }
  return finalize(sums, counts);
}
