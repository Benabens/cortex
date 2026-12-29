/**
 * MOUVEMENT DU SÉLECTEUR EN VERRE (barre latérale, ordinateur) — pur, sans DOM, testé dans
 * tests/selecteur-verre.test.ts.
 *
 * `lib/ux/spring.ts` résout un ressort une fois pour toutes et le donne au CSS (`linear()`) : parfait pour une
 * transition qui va d'un état à l'autre. Le panneau, lui, doit pouvoir être recliqué en plein mouvement et repartir
 * sans à-coup : il faut un ressort qu'on intègre image par image et qui GARDE sa vitesse quand la cible change.
 * C'est cette petite classe ; aucune bibliothèque.
 *
 * Réglages : `response` = période propre en secondes (la durée perçue), `damping` = taux d'amortissement
 * (1 = critique, aucun dépassement ; 0,7 = un léger dépassement, pas de rebond visible).
 */

export type SpringConfig = { response: number; damping: number };
export type SpringTarget = Partial<SpringConfig> & { delay?: number };

/** Écart à la cible sous lequel le ressort est posé : un centième de pixel ne se voit pas. */
const PRECISION = 0.004;
/** Une image plus longue que ça (onglet en arrière-plan, machine qui rame) est comptée pour ça. */
const MAX_DT = 0.064;
/** Pas d'intégration : 400 sous-pas par seconde gardent l'Euler semi-implicite stable pour toute réponse ≥ 0,05 s. */
const SUBSTEPS_PER_S = 400;

export class GlassSpring {
  x: number;
  v = 0;
  private target: number;
  private wait = 0;
  private config: SpringConfig;
  private readonly precision: number;
  private readonly reduce: () => boolean;

  constructor(x: number, config: SpringConfig, options: { precision?: number; reduce?: () => boolean } = {}) {
    this.x = this.target = x;
    this.config = { ...config };
    this.precision = options.precision ?? PRECISION;
    this.reduce = options.reduce ?? (() => false);
  }

  /** Nouvelle cible. La position et la vitesse ne bougent pas : c'est ce qui rend le geste interruptible. */
  to(target: number, { delay = 0, ...config }: SpringTarget = {}): this {
    this.target = target;
    Object.assign(this.config, config);
    this.wait = delay;
    if (this.reduce()) this.set(target);
    return this;
  }

  /** Pose une valeur, sans mouvement. */
  set(x: number): this {
    this.x = this.target = x;
    this.v = 0;
    this.wait = 0;
    return this;
  }

  get goal(): number {
    return this.target;
  }

  /** Avance d'une image ; `false` = posé (plus rien à calculer tant que la cible ne change pas). */
  step(dt: number): boolean {
    dt = Math.min(Math.max(dt, 0), MAX_DT);
    if (this.wait > 0) {
      this.wait -= dt;
      return true;
    }
    if (this.x === this.target && this.v === 0) return false;
    const omega = (2 * Math.PI) / this.config.response;
    const stiffness = omega * omega;
    const friction = 2 * this.config.damping * omega;
    const n = Math.max(1, Math.ceil(dt * SUBSTEPS_PER_S));
    const h = dt / n;
    for (let i = 0; i < n; i++) {
      this.v += (-stiffness * (this.x - this.target) - friction * this.v) * h;
      this.x += this.v * h;
    }
    const e = this.precision;
    if (Math.abs(this.x - this.target) < e && Math.abs(this.v) < e * 12) {
      this.set(this.target);
      return false;
    }
    return true;
  }
}

/** Les lignes du panneau, l'une sous l'autre sous une marge `pad` ; `total` compte aussi la marge du bas. */
export function stackRows(heights: readonly number[], pad: number): { tops: number[]; total: number } {
  const tops: number[] = [];
  let y = pad;
  for (const h of heights) {
    tops.push(y);
    y += h;
  }
  return { tops, total: y + pad };
}

export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/**
 * Le surlignage qui glisse d'une ligne à l'autre : au repos il épouse la ligne ; lancé, il s'allonge (surtout
 * derrière lui, comme une goutte qu'on tire) et s'amincit un peu. `v` = vitesse verticale en px/s.
 */
export function highlightFrame(y: number, v: number, height: number): { y: number; height: number; scaleX: number } {
  const stretch = clamp(Math.abs(v) * 0.018, 0, 16);
  if (stretch === 0) return { y, height, scaleX: 1 };
  const behind = v > 0 ? stretch * 0.55 : stretch * 0.45;
  return { y: y - behind, height: height + stretch, scaleX: 1 - stretch * 0.0022 };
}

/**
 * Carte de déplacement des bords du verre (feDisplacementMap : rouge = x, vert = y, 128 = immobile), à
 * mi-résolution. Au centre rien ne bouge ; sur une bande de 26 px le long du contour arrondi (rayon 20 px), le fond
 * est tiré vers l'extérieur selon un profil de lentille, ce qui donne la réfraction du bord.
 */
export function lensMap(width: number, height: number): { width: number; height: number; data: Uint8ClampedArray } {
  const q = 2;
  const W = Math.max(1, Math.floor(width / q));
  const H = Math.max(1, Math.floor(height / q));
  const radius = 20 / q;
  const band = 26 / q;
  const data = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const ax = x + 0.5 - W / 2;
      const ay = y + 0.5 - H / 2;
      const qx = Math.abs(ax) - W / 2 + radius;
      const qy = Math.abs(ay) - H / 2 + radius;
      let depth: number;
      let nx = 0;
      let ny = 0;
      if (qx > 0 && qy > 0) {
        const l = Math.hypot(qx, qy);
        depth = radius - l;
        nx = qx / l;
        ny = qy / l;
      } else if (qx > qy) {
        depth = radius - qx;
        nx = 1;
      } else {
        depth = radius - qy;
        ny = 1;
      }
      const t = clamp(1 - depth / band, 0, 1);
      const m = 1 - Math.sqrt(1 - t * t * 0.98);
      const i = (y * W + x) * 4;
      data[i] = 128 + 127 * nx * Math.sign(ax) * m;
      data[i + 1] = 128 + 127 * ny * Math.sign(ay) * m;
      data[i + 2] = 128;
      data[i + 3] = 255;
    }
  }
  return { width: W, height: H, data };
}
