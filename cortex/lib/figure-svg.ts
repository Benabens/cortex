import type { FigureElement, FigureSpec } from "./figure-gen";

/**
 * Rendu SVG d'un FIGURE SPEC (contrat de lib/figure-gen), SANS exécuter de code : les schémas de la méthode
 * (B17) doivent marcher en prod, où le bac à sable noyau est refusé (ARCHITECTURE.md § Isolation) et le
 * rendu matplotlib désactivé. Module pur et déterministe (graine) : même spec ⇒ même SVG.
 *
 * Les expressions (`curve.expr`, `region.expr`) passent par un analyseur fermé : nombres, x, y, pi, e,
 * + − × ÷ ** ^, comparaisons, and / or, et une liste de fonctions mathématiques (préfixe `np.` accepté).
 * Tout autre identifiant ou symbole est refusé : rien n'est évalué en dehors de cet arbre. Le texte
 * (titre, axes, étiquettes) est échappé. Niveaux de gris et marqueurs différenciés (impression N&B).
 */

export type FigureSvg = { ok: true; svg: string } | { ok: false; reason: string };

const W = 460, H = 340, L = 50, R = 14, T = 28, B = 40;
const PW = W - L - R, PH = H - T - B;
const MAX_ELEMENTS = 24, MAX_POINTS = 300, MAX_EXPR = 240, MAX_TEXT = 80;
const GRAYS = ["#000000", "#737373", "#a6a6a6", "#404040", "#8c8c8c"];
const MARKERS = ["o", "s", "^", "x", "D", "v", "P", "*"];

// ——— Expressions ———

type Fn = (x: number, y: number) => number;
const FUNCS: Record<string, (...a: number[]) => number> = {
  sin: Math.sin, cos: Math.cos, tan: Math.tan, arcsin: Math.asin, arccos: Math.acos, arctan: Math.atan,
  sinh: Math.sinh, cosh: Math.cosh, tanh: Math.tanh, exp: Math.exp, log: Math.log, log10: Math.log10, log2: Math.log2,
  sqrt: Math.sqrt, abs: Math.abs, sign: Math.sign, floor: Math.floor, ceil: Math.ceil, min: Math.min, max: Math.max,
};
const CONSTS: Record<string, number> = { pi: Math.PI, e: Math.E };

/** Analyse une expression en fonction (x, y) ; lève une Error sur tout ce qui sort de la grammaire. */
export function compileExpr(src: string): Fn {
  if (typeof src !== "string" || !src.trim() || src.length > MAX_EXPR) throw new Error("expression vide ou trop longue");
  const TOKEN = /\s*(\d+\.?\d*(?:e[+-]?\d+)?|\.\d+|[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)?|\*\*|<=|>=|==|!=|&&|\|\||[-+*/^()<>,&|])\s*/y;
  const ts: string[] = [];
  for (let at = 0; at < src.length;) {
    TOKEN.lastIndex = at;
    const m = TOKEN.exec(src);
    if (!m) throw new Error(`caractère non permis : « ${src[at]} »`);
    ts.push(m[1]);
    at = TOKEN.lastIndex;
  }
  let i = 0;
  const peek = () => ts[i];
  const eat = (t?: string) => {
    const v = ts[i];
    if (v === undefined || (t !== undefined && v !== t)) throw new Error(`attendu ${t ?? "un terme"}`);
    i++;
    return v;
  };
  const bin = (a: Fn, b: Fn, op: (p: number, q: number) => number): Fn => (x, y) => op(a(x, y), b(x, y));

  function or(): Fn {
    let a = and();
    while (peek() === "or" || peek() === "|" || peek() === "||") { eat(); a = bin(a, and(), (p, q) => (p || q ? 1 : 0)); }
    return a;
  }
  function and(): Fn {
    let a = cmp();
    while (peek() === "and" || peek() === "&" || peek() === "&&") { eat(); a = bin(a, cmp(), (p, q) => (p && q ? 1 : 0)); }
    return a;
  }
  function cmp(): Fn {
    const a = add();
    const op = peek();
    const ops: Record<string, (p: number, q: number) => boolean> = { "<": (p, q) => p < q, "<=": (p, q) => p <= q, ">": (p, q) => p > q, ">=": (p, q) => p >= q, "==": (p, q) => p === q, "!=": (p, q) => p !== q };
    if (op && ops[op]) { eat(); const b = add(); return bin(a, b, (p, q) => (ops[op](p, q) ? 1 : 0)); }
    return a;
  }
  function add(): Fn {
    let a = mul();
    while (peek() === "+" || peek() === "-") { const op = eat(); a = bin(a, mul(), op === "+" ? (p, q) => p + q : (p, q) => p - q); }
    return a;
  }
  function mul(): Fn {
    let a = unary();
    while (peek() === "*" || peek() === "/") { const op = eat(); a = bin(a, unary(), op === "*" ? (p, q) => p * q : (p, q) => p / q); }
    return a;
  }
  function unary(): Fn {
    if (peek() === "-") { eat(); const a = unary(); return (x, y) => -a(x, y); }
    if (peek() === "+") { eat(); return unary(); }
    return pow();
  }
  function pow(): Fn {
    const a = atom();
    if (peek() === "**" || peek() === "^") { eat(); return bin(a, unary(), (p, q) => p ** q); }
    return a;
  }
  function atom(): Fn {
    const t = eat();
    if (t === "(") { const a = or(); eat(")"); return a; }
    if (/^(\d|\.\d)/.test(t)) { const v = Number(t); if (!Number.isFinite(v)) throw new Error("nombre invalide"); return () => v; }
    const name = t.replace(/^(?:np|numpy|math)\./, "");
    if (name.includes(".")) throw new Error(`« ${t} » non permis`);
    if (name === "x") return (x) => x;
    if (name === "y") return (_x, y) => y;
    if (Object.hasOwn(CONSTS, name)) { const v = CONSTS[name]; return () => v; }
    if (Object.hasOwn(FUNCS, name) && peek() === "(") {
      eat("(");
      const args: Fn[] = [or()];
      while (peek() === ",") { eat(); args.push(or()); }
      eat(")");
      const f = FUNCS[name];
      if (args.length !== (name === "min" || name === "max" ? 2 : 1)) throw new Error(`${name} : nombre d'arguments`);
      return (x, y) => f(...args.map((g) => g(x, y)));
    }
    throw new Error(`« ${t} » non permis`);
  }

  const fn = or();
  if (i !== ts.length) throw new Error(`« ${ts[i]} » inattendu`);
  return fn;
}

// ——— Rendu ———

const esc = (s: unknown) => String(s ?? "").slice(0, MAX_TEXT).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const f1 = (v: number) => (Math.round(v * 10) / 10).toString();
const num = (v: unknown, what: string): number => {
  const n = Number(v);
  if (!Number.isFinite(n) || Math.abs(n) > 1e9) throw new Error(`${what} : nombre invalide`);
  return n;
};
const dash = (style?: string, fallback = "") => {
  const s = style ?? fallback;
  return s.includes("--") ? ' stroke-dasharray="5 3"' : s.includes("-.") ? ' stroke-dasharray="5 2 1 2"' : s.includes(":") ? ' stroke-dasharray="1 3"' : "";
};

/** Générateur déterministe (mulberry32) et loi normale (Box-Muller). */
function rng(seed: number) {
  let a = (Math.floor(seed) >>> 0) || 0x9e3779b9;
  const uni = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const normal = (m: number, s: number) => m + s * Math.sqrt(-2 * Math.log(1 - uni())) * Math.cos(2 * Math.PI * uni());
  return { uni, normal };
}

function niceTicks(lo: number, hi: number, count = 5): number[] {
  const raw = (hi - lo) / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((k) => k * mag).find((s) => raw <= s) ?? 10 * mag;
  const out: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-9 && out.length < 12; v += step) out.push(Math.abs(v) < step * 1e-9 ? 0 : v);
  return out;
}
const tickLabel = (v: number) => (Math.abs(v) >= 1e4 || (Math.abs(v) < 1e-3 && v !== 0) ? v.toExponential(1) : String(Number(v.toPrecision(4))));

type Series = { label?: string; marker: string; color: string; xs: number[]; ys: number[] };
type Drawn = { series: Series[]; curves: Array<{ label?: string; style?: string; pts: Array<[number, number]> }>; xs: number[]; ys: number[] };

function marker(kind: string, cx: number, cy: number, color: string, cls = "pt"): string {
  const r = 3.2, x = f1(cx), y = f1(cy);
  switch (kind) {
    case "s": return `<rect class="${cls}" x="${f1(cx - r)}" y="${f1(cy - r)}" width="${f1(2 * r)}" height="${f1(2 * r)}" fill="${color}"/>`;
    case "^": return `<path class="${cls}" d="M${x} ${f1(cy - r)}L${f1(cx + r)} ${f1(cy + r)}L${f1(cx - r)} ${f1(cy + r)}Z" fill="${color}"/>`;
    case "v": return `<path class="${cls}" d="M${x} ${f1(cy + r)}L${f1(cx + r)} ${f1(cy - r)}L${f1(cx - r)} ${f1(cy - r)}Z" fill="${color}"/>`;
    case "D": return `<path class="${cls}" d="M${x} ${f1(cy - r)}L${f1(cx + r)} ${y}L${x} ${f1(cy + r)}L${f1(cx - r)} ${y}Z" fill="${color}"/>`;
    case "x": return `<path class="${cls}" d="M${f1(cx - r)} ${f1(cy - r)}L${f1(cx + r)} ${f1(cy + r)}M${f1(cx - r)} ${f1(cy + r)}L${f1(cx + r)} ${f1(cy - r)}" stroke="${color}" stroke-width="1.4"/>`;
    case "P": return `<path class="${cls}" d="M${f1(cx - r)} ${y}H${f1(cx + r)}M${x} ${f1(cy - r)}V${f1(cy + r)}" stroke="${color}" stroke-width="1.6"/>`;
    case "*": return `<circle class="${cls}" cx="${x}" cy="${y}" r="${r}" fill="none" stroke="${color}" stroke-width="1.2"/>`;
    default: return `<circle class="${cls}" cx="${x}" cy="${y}" r="${r}" fill="${color}"/>`;
  }
}

/** Le FIGURE SPEC en SVG (460 × 340), ou la raison du refus. Ne lève jamais. */
export function renderFigureSvg(spec: FigureSpec): FigureSvg {
  try {
    return { ok: true, svg: render(spec) };
  } catch (e) {
    return { ok: false, reason: e instanceof Error ? e.message : String(e) };
  }
}

function render(spec: FigureSpec): string {
  if (!spec || spec.kind !== "plot" || !Array.isArray(spec.elements) || !spec.elements.length) throw new Error("spec invalide (kind='plot' + elements requis)");
  if (spec.elements.length > MAX_ELEMENTS) throw new Error(`spec trop grosse (>${MAX_ELEMENTS} éléments)`);
  const rand = rng(num(spec.seed ?? 0, "seed"));
  const bars = spec.elements.filter((e): e is Extract<FigureElement, { type: "bars" }> => e.type === "bars");
  const d: Drawn = { series: [], curves: [], xs: [], ys: [] };
  let mi = 0;
  const nextMarker = (m?: string) => { const k = m && MARKERS.includes(m) ? m : MARKERS[mi % MARKERS.length]; const c = GRAYS[mi % GRAYS.length]; mi++; return { marker: k, color: c }; };

  // 1. Données (points tirés, courbes échantillonnées) et étendue.
  for (const el of spec.elements) {
    if (el.type === "scatter_cluster" || el.type === "scatter_ring") {
      const n = Math.min(MAX_POINTS, Math.max(1, Math.floor(num(el.n, "n"))));
      const cx = num(el.cx, "cx"), cy = num(el.cy, "cy");
      const xs: number[] = [], ys: number[] = [];
      for (let k = 0; k < n; k++) {
        if (el.type === "scatter_cluster") { xs.push(rand.normal(cx, num(el.sx ?? 0.5, "sx"))); ys.push(rand.normal(cy, num(el.sy ?? 0.5, "sy"))); }
        else { const th = rand.uni() * 2 * Math.PI, rr = num(el.r, "r") + rand.normal(0, num(el.noise ?? 0.1, "noise")); xs.push(cx + rr * Math.cos(th)); ys.push(cy + rr * Math.sin(th)); }
      }
      d.series.push({ label: el.label, ...nextMarker(el.marker), xs, ys });
      d.xs.push(...xs); d.ys.push(...ys);
    } else if (el.type === "points") {
      if (!Array.isArray(el.xs) || !Array.isArray(el.ys) || el.xs.length !== el.ys.length || el.xs.length > MAX_POINTS) throw new Error("points : xs et ys de même longueur requis");
      const xs = el.xs.map((v) => num(v, "points")), ys = el.ys.map((v) => num(v, "points"));
      d.series.push({ label: el.label, ...nextMarker(el.marker), xs, ys });
      d.xs.push(...xs); d.ys.push(...ys);
    } else if (el.type === "curve") {
      const f = compileExpr(el.expr);
      const x0 = num(el.xmin, "xmin"), x1 = num(el.xmax, "xmax");
      if (!(x1 > x0)) throw new Error("curve : xmax doit dépasser xmin");
      const pts: Array<[number, number]> = [];
      for (let k = 0; k <= 200; k++) { const x = x0 + ((x1 - x0) * k) / 200; pts.push([x, f(x, 0)]); }
      d.curves.push({ label: el.label, style: el.style, pts });
      d.xs.push(x0, x1);
      const finite = pts.map((p) => p[1]).filter(Number.isFinite).sort((a, b) => a - b);
      if (finite.length) d.ys.push(finite[Math.floor(finite.length * 0.02)], finite[Math.ceil(finite.length * 0.98) - 1]);
    } else if (el.type === "vline") d.xs.push(num(el.x, "x"));
    else if (el.type === "hline") d.ys.push(num(el.y, "y"));
    else if (el.type === "segment") { d.xs.push(num(el.x1, "x1"), num(el.x2, "x2")); d.ys.push(num(el.y1, "y1"), num(el.y2, "y2")); }
    else if (el.type === "annotate") { d.xs.push(num(el.x, "x")); d.ys.push(num(el.y, "y")); }
    else if (el.type === "bars") {
      if (!Array.isArray(el.values) || !Array.isArray(el.labels) || el.values.length !== el.labels.length || !el.values.length || el.values.length > 40) throw new Error("bars : labels et values de même longueur requis");
      el.values.forEach((v) => d.ys.push(num(v, "bars")));
      d.ys.push(0);
    } else if (el.type === "region") compileExpr(el.expr);
    else throw new Error(`type d'élément inconnu : ${(el as { type?: string }).type}`);
  }

  const span = (vals: number[], lim: [number, number] | undefined, fallback: [number, number]): [number, number] => {
    if (lim) { const a = num(lim[0], "lim"), b = num(lim[1], "lim"); if (!(b > a)) throw new Error("lim : borne haute ≤ borne basse"); return [a, b]; }
    const v = vals.filter(Number.isFinite);
    if (!v.length) return fallback;
    let lo = Math.min(...v), hi = Math.max(...v);
    if (hi - lo < 1e-9) { lo -= 1; hi += 1; }
    const pad = (hi - lo) * 0.08;
    return [lo - pad, hi + pad];
  };
  const nBars = bars[0]?.values.length ?? 0;
  let [x0, x1] = nBars ? [-0.6, nBars - 0.4] : span(d.xs, spec.xlim, [-5, 5]);
  let [y0, y1] = span(d.ys, spec.ylim, [-5, 5]);
  if (nBars && !spec.ylim && y0 > 0) y0 = 0;
  if (spec.equal_aspect && !nBars) {
    const k = Math.max((x1 - x0) / PW, (y1 - y0) / PH);
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
    [x0, x1] = [cx - (k * PW) / 2, cx + (k * PW) / 2];
    [y0, y1] = [cy - (k * PH) / 2, cy + (k * PH) / 2];
  }
  const sx = (x: number) => L + ((x - x0) / (x1 - x0)) * PW;
  const sy = (y: number) => T + (1 - (y - y0) / (y1 - y0)) * PH;

  // 2. Fond, grille, axes.
  const out: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" font-family="Helvetica, Arial, sans-serif" font-size="10" fill="#000">`,
    `<rect width="${W}" height="${H}" fill="#ffffff"/>`,
    `<defs><clipPath id="plot-area"><rect x="${L}" y="${T}" width="${PW}" height="${PH}"/></clipPath></defs>`,
  ];
  const grid = spec.grid !== false;
  const xt = nBars ? bars[0].labels.map((_, k) => k) : niceTicks(x0, x1);
  for (const v of xt) {
    const X = f1(sx(v));
    if (grid && !nBars) out.push(`<line x1="${X}" y1="${T}" x2="${X}" y2="${T + PH}" stroke="#d9d9d9" stroke-width="0.6" stroke-dasharray="1 2"/>`);
    out.push(`<text class="tick" x="${X}" y="${T + PH + 14}" text-anchor="middle" font-size="9">${esc(nBars ? bars[0].labels[v] : tickLabel(v))}</text>`);
  }
  for (const v of niceTicks(y0, y1)) {
    const Y = f1(sy(v));
    if (grid) out.push(`<line x1="${L}" y1="${Y}" x2="${L + PW}" y2="${Y}" stroke="#d9d9d9" stroke-width="0.6" stroke-dasharray="1 2"/>`);
    out.push(`<text class="tick" x="${L - 5}" y="${f1(sy(v) + 3)}" text-anchor="end" font-size="9">${esc(tickLabel(v))}</text>`);
  }
  out.push(`<rect x="${L}" y="${T}" width="${PW}" height="${PH}" fill="none" stroke="#000" stroke-width="0.8"/>`);
  if (spec.title) out.push(`<text x="${L + PW / 2}" y="${T - 10}" text-anchor="middle" font-size="11">${esc(spec.title)}</text>`);
  if (spec.xlabel) out.push(`<text x="${L + PW / 2}" y="${H - 8}" text-anchor="middle">${esc(spec.xlabel)}</text>`);
  if (spec.ylabel) out.push(`<text x="12" y="${T + PH / 2}" text-anchor="middle" transform="rotate(-90 12 ${T + PH / 2})">${esc(spec.ylabel)}</text>`);

  // 3. Éléments, dans l'ordre de la spec, découpés à la zone du graphe.
  out.push(`<g clip-path="url(#plot-area)">`);
  let si = 0, ci = 0;
  for (const el of spec.elements) {
    if (el.type === "region") {
      const f = compileExpr(el.expr);
      const N = 60, cw = PW / N, ch = PH / N;
      const alpha = Math.min(1, Math.max(0.05, Number(el.alpha ?? 0.3)));
      // Un seul tracé : les bandes se chevauchent d'un pixel sans foncer la teinte (pas de rayures).
      const runs: string[] = [];
      for (let r = 0; r < N; r++) {
        const y = y1 - ((r + 0.5) / N) * (y1 - y0);
        let start = -1;
        for (let c = 0; c <= N; c++) {
          const inside = c < N && !!f(x0 + ((c + 0.5) / N) * (x1 - x0), y);
          if (inside && start < 0) start = c;
          if (!inside && start >= 0) { runs.push(`M${f1(L + start * cw)} ${f1(T + r * ch)}h${f1((c - start) * cw + 0.5)}v${f1(ch + 0.5)}h${f1(-((c - start) * cw + 0.5))}z`); start = -1; }
        }
      }
      if (runs.length) out.push(`<path class="region" fill="#808080" fill-opacity="${alpha}" d="${runs.join("")}"/>`);
    } else if (el.type === "bars") {
      const bw = (PW / (x1 - x0)) * 0.7;
      el.values.forEach((v, k) => {
        const top = sy(Math.max(0, v)), bottom = sy(Math.min(0, v));
        out.push(`<rect class="bar" x="${f1(sx(k) - bw / 2)}" y="${f1(top)}" width="${f1(bw)}" height="${f1(Math.max(0.5, bottom - top))}" fill="#8c8c8c" stroke="#1a1a1a" stroke-width="0.8"/>`);
      });
    } else if (el.type === "curve") {
      const c = d.curves[ci++];
      const runs: string[][] = [[]];
      for (const [x, y] of c.pts) {
        if (Number.isFinite(y) && Math.abs(y) < 1e6) runs[runs.length - 1].push(`${f1(sx(x))},${f1(Math.max(-1e4, Math.min(1e4, sy(y))))}`);
        else if (runs[runs.length - 1].length) runs.push([]);
      }
      for (const run of runs.filter((r) => r.length > 1)) out.push(`<polyline class="curve" points="${run.join(" ")}" fill="none" stroke="#1a1a1a" stroke-width="1.5"${dash(c.style)}/>`);
    } else if (el.type === "vline" || el.type === "hline" || el.type === "segment") {
      const [a, b, p, q] = el.type === "vline" ? [el.x, y0, el.x, y1] : el.type === "hline" ? [x0, el.y, x1, el.y] : [el.x1, el.y1, el.x2, el.y2];
      out.push(`<line class="line" x1="${f1(sx(a))}" y1="${f1(sy(b))}" x2="${f1(sx(p))}" y2="${f1(sy(q))}" stroke="#333" stroke-width="1.2"${dash(el.style, el.type === "segment" ? "-" : "--")}/>`);
    } else if (el.type === "scatter_cluster" || el.type === "scatter_ring" || el.type === "points") {
      const s = d.series[si++];
      s.xs.forEach((x, k) => out.push(marker(s.marker, sx(x), sy(s.ys[k]), s.color)));
    }
  }
  out.push(`</g>`);
  for (const el of spec.elements) if (el.type === "annotate") out.push(`<text x="${f1(sx(el.x) + 4)}" y="${f1(sy(el.y) - 4)}" font-size="10">${esc(el.text)}</text>`);

  // 4. Légende (éléments étiquetés), en haut à droite.
  const entries = [
    ...d.series.filter((s) => s.label).map((s) => ({ label: s.label!, draw: (x: number, y: number) => marker(s.marker, x, y, s.color, "key") })),
    ...d.curves.filter((c) => c.label).map((c) => ({ label: c.label!, draw: (x: number, y: number) => `<line x1="${f1(x - 8)}" y1="${f1(y)}" x2="${f1(x + 8)}" y2="${f1(y)}" stroke="#1a1a1a" stroke-width="1.5"${dash(c.style)}/>` })),
  ];
  if (spec.legend && entries.length) {
    const lw = Math.min(150, 34 + Math.max(...entries.map((e) => esc(e.label).length)) * 5.6), lh = 8 + entries.length * 14;
    const lx = L + PW - lw - 6, ly = T + 6;
    out.push(`<g class="legend"><rect x="${f1(lx)}" y="${ly}" width="${f1(lw)}" height="${lh}" fill="#fff" fill-opacity="0.9" stroke="#bfbfbf" stroke-width="0.6"/>`);
    entries.forEach((e, k) => {
      const y = ly + 11 + k * 14;
      out.push(e.draw(lx + 14, y), `<text x="${f1(lx + 28)}" y="${y + 3}" font-size="9">${esc(e.label)}</text>`);
    });
    out.push(`</g>`);
  }
  out.push(`</svg>`);
  return out.join("");
}
