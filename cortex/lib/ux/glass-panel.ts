import { clamp, GlassSpring, highlightFrame, lensMap, stackRows, type SpringConfig } from "./glass-motion";

/**
 * LE PANNEAU DE VERRE DU SÉLECTEUR DE COURS — la partie DOM du mouvement (le calcul pur est dans glass-motion).
 *
 * React rend la structure (bouton, lignes, pied) ; cette classe ne fait que poser des transformations et des
 * opacités image par image, sans jamais redemander un rendu à React. La boucle `requestAnimationFrame` ne tourne
 * que tant qu'un ressort bouge : au repos, aucun calcul.
 *
 * Géométrie : la boîte du panneau couvre le bouton ET le panneau ouvert (de `anchor.top` à son bas) ; le contenu
 * est posé sous le bouton et révélé par un `clip-path` qui suit le verre. Fermé, le verre a exactement la taille du
 * bouton et se trouve dessus ; il s'en détache en grandissant.
 */

export const PANEL_W = 348;
export const FOOT_H = 49;
export const PAD = 6;
export const GAP = 8;
const SCREEN_MARGIN = 16;
/** Déplacement de la réfraction des bords, en pixels de la carte. */
const LENS_SCALE = -74;

export type GlassRefs = {
  button: HTMLElement;
  label: HTMLElement;
  chevron: HTMLElement;
  glass: HTMLElement;
  shadow: HTMLElement;
  panel: HTMLElement;
  body: HTMLElement;
  scroller: HTMLElement;
  spacer: HTMLElement;
  ghosts: HTMLElement;
  highlight: HTMLElement;
  foot: HTMLElement;
  fly: HTMLElement;
  lensImage: SVGFEImageElement | null;
  lensScale: SVGFEDisplacementMapElement | null;
};

type Item = {
  key: string;
  els: HTMLElement[];
  y: GlassSpring;
  o: GlassSpring;
  top: number;
  height: number;
  gone: boolean;
};

const r2 = (n: number) => Math.round(n * 100) / 100;

let reducedMotion: MediaQueryList | null = null;
/** Mouvement réduit demandé : les ressorts se posent d'un coup, le nom ne voyage pas, rien ne floute. */
export function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || !window.matchMedia) return false;
  reducedMotion ??= window.matchMedia("(prefers-reduced-motion: reduce)");
  return reducedMotion.matches;
}

export class GlassPanelMotion {
  private readonly s = {
    w: this.spring(0, { response: 0.42, damping: 0.74 }, true),
    h: this.spring(0, { response: 0.46, damping: 0.76 }, true),
    g: this.spring(0, { response: 0.42, damping: 0.72 }, true),
    press: this.spring(1, { response: 0.25, damping: 0.6 }),
    glass: this.spring(0, { response: 0.25, damping: 1 }),
    hy: this.spring(0, { response: 0.26, damping: 0.74 }, true),
    hh: this.spring(50, { response: 0.26, damping: 0.8 }, true),
    ho: this.spring(0, { response: 0.2, damping: 1 }),
    label: this.spring(1, { response: 0.24, damping: 1 }),
    chevron: this.spring(0, { response: 0.4, damping: 0.6 }),
    foot: this.spring(0, { response: 0.3, damping: 0.95 }),
    fx: this.spring(0, { response: 0.4, damping: 0.84 }, true),
    fy: this.spring(0, { response: 0.4, damping: 0.84 }, true),
  };
  private items = new Map<string, Item>();
  private anchor = { left: 0, top: 0, width: 228, height: 54 };
  private filterH = 0;
  private total = PAD * 2;
  private isOpen = false;
  private shown = false;
  private raf = 0;
  private last = 0;
  private hot: string | null = null;
  private flying: { land: () => void } | null = null;
  private lensKey = "";
  private lensOn = false;
  private painted = false;
  /** Geste au clavier : tout se pose d'un coup (on n'anime pas ce qu'on déclenche au clavier). */
  private snapping = false;

  constructor(private refs: GlassRefs, private options: { lens: boolean }) {}

  private spring(x: number, config: SpringConfig, px = false) {
    const reduce = () => prefersReducedMotion() || this.snapping;
    return new GlassSpring(x, config, px ? { precision: 0.12, reduce } : { reduce });
  }

  /** Le bouton a pu bouger (fenêtre redimensionnée) : le panneau se recale dessous. */
  measureAnchor() {
    // Mesuré pendant le clic, le bouton est rétréci autour de son centre par son enfoncement : on prend sa boîte au repos.
    const { button } = this.refs;
    const b = button.getBoundingClientRect();
    const width = button.offsetWidth, height = button.offsetHeight;
    const left = b.left + (b.width - width) / 2, top = b.top + (b.height - height) / 2;
    this.anchor = { left, top, width, height };
    const { panel, glass, shadow } = this.refs;
    for (const el of [panel, glass, shadow]) {
      el.style.left = `${left}px`;
      el.style.top = `${top}px`;
    }
    this.refs.body.style.top = `${height + GAP}px`;
    if (!this.isOpen && !this.raf) this.restClosed();
  }

  private get maxH() {
    return Math.max(160, window.innerHeight - (this.anchor.top + this.anchor.height + GAP) - SCREEN_MARGIN);
  }

  private get panelH() {
    return Math.min(this.filterH + this.total + FOOT_H, this.maxH);
  }

  /** Fermé et posé : le verre est le bouton, rien d'autre n'existe. */
  private restClosed() {
    const { width, height } = this.anchor;
    this.s.w.set(width);
    this.s.h.set(height);
    this.s.g.set(-height);
  }

  /**
   * Après chaque rendu de React : relit les lignes (clé, hauteur), les empile et lance les ressorts vers leur
   * place. Une ligne qui disparaît (cours archivé, filtre) part en fondu à partir d'une copie inerte.
   */
  sync(order: readonly string[], filterH: number) {
    this.filterH = filterH;
    const nodes = new Map<string, HTMLElement[]>();
    for (const el of this.refs.scroller.querySelectorAll<HTMLElement>("[data-glass-key]")) {
      const key = el.dataset.glassKey!;
      const list = nodes.get(key) ?? [];
      if (el.hasAttribute("data-glass-primary")) list.unshift(el);
      else list.push(el);
      nodes.set(key, list);
    }

    let changed = false;
    for (const item of this.items.values()) {
      if (item.gone || nodes.has(item.key)) continue;
      this.retire(item);
      changed = true;
    }

    const keys = order.filter((k) => nodes.has(k));
    const heights = keys.map((k) => nodes.get(k)![0].offsetHeight);
    const { tops, total } = stackRows(heights, PAD);
    this.total = total;
    let entering = 0;
    keys.forEach((key, i) => {
      const els = nodes.get(key)!;
      for (const el of els.slice(1)) el.style.height = `${heights[i]}px`;
      let item = this.items.get(key);
      if (!item || item.gone) {
        if (item) item.els.forEach((el) => el.remove());
        item = {
          key,
          els,
          y: this.spring(tops[i] - (key.startsWith("a:") && this.isOpen ? 14 : 0), { response: 0.38, damping: 0.8 }, true),
          o: this.spring(0, { response: 0.28, damping: 0.95 }),
          top: tops[i],
          height: heights[i],
          gone: false,
        };
        this.items.set(key, item);
        changed = true;
        if (this.isOpen) item.o.to(1, { delay: 0.03 * entering++ });
      }
      item.els = els;
      item.height = heights[i];
      if (item.top !== tops[i] || item.y.goal !== tops[i]) {
        item.top = tops[i];
        item.y.to(tops[i], { response: 0.4, damping: 0.78 });
        changed = true;
      }
    });

    this.refs.spacer.style.height = `${total}px`;
    const H = this.panelH;
    this.refs.scroller.style.height = `${Math.max(0, H - filterH - FOOT_H)}px`;
    this.refs.panel.style.height = `${this.anchor.height + GAP + H}px`;
    if (this.isOpen && this.s.h.goal !== H) {
      this.s.h.to(H, { response: 0.4, damping: 0.76 });
      this.relens(H);
      changed = true;
    }
    if (this.hot && !this.items.get(this.hot)) this.hover(null);
    // Rendu sans effet visible (survol, saisie qui ne change rien) : aucune image à calculer.
    if (changed || !this.painted) this.go();
  }

  private retire(item: Item) {
    if (!this.shown) {
      this.items.delete(item.key);
      return;
    }
    // React a déjà retiré la ligne : on en fait une copie inerte qui part en fondu à sa place.
    const ghost = item.els[0].cloneNode(true) as HTMLElement;
    ghost.removeAttribute("id");
    ghost.removeAttribute("role");
    ghost.removeAttribute("data-glass-key");
    ghost.setAttribute("aria-hidden", "true");
    ghost.inert = true;
    for (const el of ghost.querySelectorAll("[id]")) el.removeAttribute("id");
    this.refs.ghosts.append(ghost);
    item.els = [ghost];
    item.gone = true;
    item.o.to(0, { response: 0.16, damping: 1, delay: 0 });
  }

  /** `instant` : ouvert au clavier, le panneau est là tout de suite, sans mouvement. */
  open(instant = false) {
    if (this.isOpen) return;
    this.snapping = instant;
    if (this.flying) this.land();
    const wasHidden = !this.shown;
    this.isOpen = true;
    this.measureAnchor();
    if (wasHidden) this.restClosed();
    this.show(true);
    const H = this.panelH;
    this.s.chevron.to(1);
    this.s.glass.to(1, { response: 0.16, damping: 1 });
    this.s.w.to(PANEL_W, { response: 0.42, damping: 0.74 });
    this.s.h.to(H, { response: 0.46, damping: 0.76 });
    this.s.g.to(GAP, { response: 0.42, damping: 0.72 });
    this.s.foot.to(1, { response: 0.3, damping: 1, delay: 0.2 });
    this.relens(H);
    let n = 0;
    for (const item of this.items.values()) {
      if (item.gone) continue;
      if (wasHidden) {
        item.o.set(0);
        item.y.set(item.top);
      }
      item.o.to(1, { response: 0.34, damping: 0.9, delay: 0.07 + n++ * 0.022 });
    }
    this.refs.scroller.scrollTop = 0;
    this.snapping = false;
    this.go();
  }

  close(instant = false) {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.snapping = instant;
    const { width, height } = this.anchor;
    this.s.chevron.to(0);
    this.s.w.to(width, { response: 0.4, damping: 0.95 });
    this.s.h.to(height, { response: 0.38, damping: 0.95 });
    this.s.g.to(-height, { response: 0.34, damping: 1 });
    this.s.glass.to(0, { response: 0.14, damping: 1, delay: 0.2 });
    this.s.ho.to(0, { response: 0.12, damping: 1 });
    this.s.foot.to(0, { response: 0.14, damping: 1 });
    for (const item of this.items.values()) item.o.to(0, { response: 0.17, damping: 1 });
    this.snapping = false;
    this.go();
  }

  /** Appui sur le bouton : léger enfoncement, relâché avec un petit ressort. */
  press(down: boolean) {
    if (down) this.s.press.to(0.965, { response: 0.16, damping: 0.8 });
    else this.s.press.to(1, { response: 0.34, damping: 0.45 });
    this.go();
  }

  /** Le surlignage glisse vers la ligne survolée (ou atteinte au clavier) et s'étire en route. */
  hover(key: string | null) {
    if (key === this.hot && (key === null || this.items.get(key))) return;
    const prev = this.hot ? this.items.get(this.hot) : null;
    prev?.els.forEach((el) => el.removeAttribute("data-hot"));
    const item = key ? this.items.get(key) : null;
    if (!item || item.gone) {
      this.hot = null;
      this.s.ho.to(0, { response: 0.22, damping: 1 });
      return this.go();
    }
    this.hot = key;
    item.els.forEach((el) => el.setAttribute("data-hot", ""));
    if (this.s.ho.x < 0.05) {
      this.s.hy.set(item.top);
      this.s.hh.set(item.height);
    }
    this.s.hy.to(item.top);
    this.s.hh.to(item.height);
    this.s.ho.to(1, { response: 0.16, damping: 1 });
    this.go();
  }

  /**
   * Le nom choisi quitte sa ligne et remonte jusqu'au bouton ; le bouton efface l'ancien nom pendant le trajet,
   * montre le nouveau à l'arrivée et s'enfonce à peine sous l'impact. `land` est appelé à l'arrivée (toujours,
   * même si le trajet est écourté).
   */
  fly(key: string, name: string, meta: string, land: () => void) {
    const item = this.items.get(key);
    const { fly, label, scroller } = this.refs;
    if (!item || prefersReducedMotion() || !this.shown) return land();
    const b = label.getBoundingClientRect();
    const from = {
      x: this.anchor.left + PAD + 10,
      y: this.anchor.top + this.anchor.height + GAP + this.filterH + item.top - scroller.scrollTop + 6,
    };
    (fly.querySelector("[data-fly-name]") as HTMLElement).textContent = name;
    (fly.querySelector("[data-fly-meta]") as HTMLElement).textContent = meta;
    fly.style.width = `${b.width}px`;
    item.els[0].querySelector<HTMLElement>("[data-glass-name]")?.style.setProperty("opacity", "0");
    if (!this.flying) {
      this.s.fx.set(from.x);
      this.s.fy.set(from.y);
    }
    this.s.fx.to(b.left, { response: 0.3, damping: 0.9 });
    this.s.fy.to(b.top, { response: 0.32, damping: 0.86 });
    this.s.label.to(0, { response: 0.1, damping: 1 });
    this.flying = { land };
    this.go();
  }

  private land() {
    const done = this.flying;
    this.flying = null;
    this.s.label.set(1);
    this.s.press.v -= 0.9;
    for (const item of this.items.values()) item.els[0].querySelector<HTMLElement>("[data-glass-name]")?.style.removeProperty("opacity");
    done?.land();
  }

  /**
   * Réfraction des bords (Chromium) : la carte suit la taille du panneau. Mesurée trop chère pendant le mouvement
   * (rendu du filtre SVG à chaque image), elle ne s'allume que quand plus rien ne bouge, à pleine force et sans
   * fondu : sous un verre opaque à 88 %, la bascule ne se voit pas.
   */
  private relens(H: number) {
    if (!this.options.lens || !this.refs.lensImage) return;
    const key = `${PANEL_W}x${Math.round(H)}`;
    if (key !== this.lensKey) {
      this.lensKey = key;
      const map = lensMap(PANEL_W, Math.round(H));
      const canvas = document.createElement("canvas");
      canvas.width = map.width;
      canvas.height = map.height;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.putImageData(new ImageData(new Uint8ClampedArray(map.data), map.width, map.height), 0, 0);
      this.refs.lensImage.setAttribute("href", canvas.toDataURL());
      this.refs.lensImage.setAttribute("width", String(PANEL_W));
      this.refs.lensImage.setAttribute("height", String(Math.round(H)));
    }
  }

  private show(on: boolean) {
    this.shown = on;
    const v = on ? "visible" : "hidden";
    for (const el of [this.refs.panel, this.refs.glass, this.refs.shadow]) el.style.visibility = v;
  }

  private go() {
    if (this.raf || typeof window === "undefined") return;
    this.last = performance.now();
    this.raf = requestAnimationFrame(this.tick);
  }

  private tick = (t: number) => {
    const dt = Math.min(0.032, (t - this.last) / 1000 || 0.008);
    this.last = t;
    let live = false;
    for (const spring of Object.values(this.s)) if (spring.step(dt)) live = true;
    for (const item of this.items.values()) {
      if (item.y.step(dt)) live = true;
      if (item.o.step(dt)) live = true;
      if (item.gone && item.o.x < 0.02) {
        item.els.forEach((el) => el.remove());
        this.items.delete(item.key);
      }
    }
    if (this.flying && Math.abs(this.s.fy.x - this.s.fy.goal) < 0.6 && Math.abs(this.s.fx.x - this.s.fx.goal) < 0.6 && Math.abs(this.s.fy.v) < 14) {
      this.land();
      live = true;
    }
    this.paint(!live);
    if (!this.isOpen && !live) this.show(false);
    this.raf = live ? requestAnimationFrame(this.tick) : 0;
  };

  /** Une image : uniquement des transformations, des opacités, la taille du verre et son clip. */
  private paint(still = false) {
    this.painted = true;
    const { s, anchor: B, refs } = this;
    const reduce = prefersReducedMotion();
    const w = Math.max(20, s.w.x);
    const h = Math.max(20, s.h.x);
    const H = this.panelH;
    const p = clamp((h - B.height) / (H - B.height || 1), 0, 1);
    const bulgeY = clamp(s.h.v * 0.0075, -9, 13);
    const bulgeX = clamp(s.w.v * 0.005, -5, 7);
    const top = s.g.x + B.height;
    const radius = r2(10 + 10 * p);

    const glass = refs.glass.style;
    glass.width = `${r2(w)}px`;
    glass.height = `${r2(h)}px`;
    glass.borderRadius = `${radius}px`;
    glass.opacity = String(r2(clamp(s.glass.x * 1.6, 0, 1)));
    glass.transform = `translate3d(0,${r2(top)}px,0) scale(${r2(1 + bulgeX * 0.004)},${r2(1 + bulgeY * 0.003)})`;
    const lensOn = still && this.isOpen && this.options.lens;
    if (lensOn !== this.lensOn) {
      this.lensOn = lensOn;
      refs.lensScale?.setAttribute("scale", String(LENS_SCALE));
      refs.glass.toggleAttribute("data-lens", lensOn);
    }

    const shadow = refs.shadow.style;
    shadow.width = glass.width;
    shadow.height = glass.height;
    shadow.borderRadius = glass.borderRadius;
    shadow.transform = `translate3d(0,${r2(top)}px,0)`;
    shadow.opacity = String(r2(p));

    const boxH = B.height + GAP + H;
    refs.panel.style.clipPath = `inset(${r2(Math.max(0, top))}px ${r2(Math.max(0, PANEL_W - w))}px ${r2(Math.max(0, boxH - top - h))}px 0 round ${radius}px)`;
    refs.foot.style.transform = `translate3d(0,${r2(top + h - FOOT_H)}px,0)`;
    refs.foot.style.opacity = String(r2(clamp(s.foot.x, 0, 1)));

    for (const item of this.items.values()) {
      const o = clamp(item.o.x, 0, 1);
      const lift = item.gone ? 0 : (1 - item.o.x) * 12;
      const transform = `translate3d(0,${r2(item.y.x + lift)}px,0) scale(${Math.round((0.96 + 0.04 * o) * 1000) / 1000})`;
      const filter = !reduce && o < 0.97 && o > 0.01 ? `blur(${r2((1 - o) * 4)}px)` : "none";
      for (const el of item.els) {
        el.style.transform = transform;
        el.style.opacity = String(r2(o));
        el.style.filter = filter;
      }
    }

    const hl = highlightFrame(s.hy.x, s.hy.v, s.hh.x);
    refs.highlight.style.transform = `translate3d(0,${r2(hl.y)}px,0) scaleX(${Math.round(hl.scaleX * 1000) / 1000})`;
    refs.highlight.style.height = `${r2(hl.height)}px`;
    refs.highlight.style.opacity = String(r2(clamp(s.ho.x, 0, 1)));

    refs.button.style.transform = s.press.x === 1 ? "" : `scale(${Math.round(s.press.x * 1000) / 1000})`;
    const lb = clamp(s.label.x, 0, 1);
    refs.label.style.opacity = lb === 1 ? "" : String(r2(lb));
    refs.label.style.filter = lb < 0.98 && !reduce ? `blur(${r2((1 - lb) * 4)}px)` : "";
    refs.chevron.style.transform = s.chevron.x === 0 ? "" : `scaleY(${r2(1 - 0.28 * s.chevron.x)})`;
    refs.fly.style.transform = `translate3d(${r2(s.fx.x)}px,${r2(s.fy.x)}px,0)`;
    refs.fly.style.opacity = this.flying ? "1" : "0";
  }

  /** Démontage : plus de boucle, plus de copies ; un nom en plein vol se pose (le bouton ne reste pas figé). */
  destroy() {
    if (this.flying) this.land();
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
    for (const item of this.items.values()) if (item.gone) item.els.forEach((el) => el.remove());
    this.items.clear();
  }
}
