import assert from "node:assert/strict";
import { test } from "node:test";
import { renderFigureSvg } from "../lib/figure-svg";
import type { FigureSpec } from "../lib/figure-gen";

/**
 * Rendu SVG d'un FIGURE SPEC sans exécuter de code (schémas de la méthode, B17) : le même contrat que le
 * moteur, rendu en TypeScript parce que la prod n'a pas de bac à sable noyau (ARCHITECTURE.md § Isolation).
 * Verrouillé : chaque élément se dessine, les expressions passent par un analyseur fermé (rien d'autre que
 * x, y, nombres, opérateurs et fonctions mathématiques), le texte est échappé, même spec ⇒ même SVG.
 */

const spec = (elements: FigureSpec["elements"], extra: Partial<FigureSpec> = {}): FigureSpec => ({ kind: "plot", elements, ...extra });
const ok = (s: FigureSpec) => {
  const r = renderFigureSvg(s);
  assert.ok(r.ok, r.ok ? "" : r.reason);
  return r.svg;
};

test("un SVG autonome : en-tête, fond, axes gradués, titre et noms d'axes", () => {
  const svg = ok(spec([{ type: "points", label: "A", xs: [0, 1, 2], ys: [1, 3, 2] }], { title: "Mesures", xlabel: "t (s)", ylabel: "v (m/s)" }));
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 \d+ \d+"/);
  assert.match(svg, /<\/svg>$/);
  for (const t of ["Mesures", "t (s)", "v (m/s)"]) assert.ok(svg.includes(`>${t}<`), t);
  assert.ok((svg.match(/class="tick"/g) ?? []).length >= 6, "graduations sur les deux axes");
});

test("chaque type d'élément se dessine", () => {
  const svg = ok(spec([
    { type: "scatter_cluster", label: "A", n: 10, cx: 1, cy: 1 },
    { type: "scatter_ring", label: "B", n: 12, cx: 0, cy: 0, r: 3 },
    { type: "curve", label: "f", expr: "np.sin(x) + x**2/4", xmin: -3, xmax: 3 },
    { type: "vline", x: 1.5 }, { type: "hline", y: -1, style: ":" },
    { type: "segment", x1: 0, y1: 0, x2: 2, y2: 1 },
    { type: "region", expr: "y > 2*x + 1", alpha: 0.2 },
    { type: "annotate", x: 1, y: 2, text: "P" },
  ], { xlim: [-4, 4], ylim: [-4, 4], legend: true }));
  assert.equal((svg.match(/class="pt"/g) ?? []).length, 22, "10 + 12 points");
  assert.match(svg, /<polyline class="curve"/);
  assert.equal((svg.match(/class="line"/g) ?? []).length, 3, "vline, hline, segment");
  assert.match(svg, /stroke-dasharray="1 3"/, "style « : »");
  assert.match(svg, /class="region"/);
  assert.ok(svg.includes(">P<"));
  assert.match(svg, /class="legend"/);
});

test("barres : axe des catégories, étiquettes sous les barres, zéro inclus", () => {
  const svg = ok(spec([{ type: "bars", labels: ["0", "6", "12"], values: [0.1, 0.25, 0.05] }]));
  assert.equal((svg.match(/class="bar"/g) ?? []).length, 3);
  for (const l of ["0", "6", "12"]) assert.ok(svg.includes(`>${l}<`), l);
});

test("même spec ⇒ même SVG (graine), autre graine ⇒ autres points", () => {
  const s = spec([{ type: "scatter_cluster", label: "A", n: 20, cx: 0, cy: 0 }], { seed: 3 });
  assert.equal(ok(s), ok(s));
  assert.notEqual(ok(s), ok({ ...s, seed: 4 }));
});

test("expressions : un analyseur fermé, jamais une exécution", () => {
  for (const expr of ["__import__('os').system('id')", "().__class__", "x.__class__", "open('/etc/passwd')", "eval('1')", "x; 1", "constructor", "x ** ** 2", "a + x"]) {
    const r = renderFigureSvg(spec([{ type: "curve", expr, xmin: 0, xmax: 1 }]));
    assert.equal(r.ok, false, expr);
  }
  for (const expr of ["x^2 - 1", "abs(x) * exp(-x)", "sqrt(x) + log(x + 1)", "np.cos(np.pi * x)", "max(x, 0)"]) {
    assert.ok(renderFigureSvg(spec([{ type: "curve", expr, xmin: 0, xmax: 2 }])).ok, expr);
  }
  assert.ok(renderFigureSvg(spec([{ type: "region", expr: "(x**2 + y**2 < 4) and (y >= 0)" }], { xlim: [-3, 3], ylim: [-3, 3] })).ok);
});

test("texte échappé : une étiquette ne peut pas injecter de balise", () => {
  const svg = ok(spec([{ type: "annotate", x: 0, y: 0, text: "<script>alert(1)</script> & co" }], { title: "a\"b" }));
  assert.doesNotMatch(svg, /<script/);
  assert.ok(svg.includes("&lt;script&gt;alert(1)&lt;/script&gt; &amp; co"));
  assert.ok(svg.includes("a&quot;b"));
});

test("bornes : spec vide, trop d'éléments, nombres absurdes", () => {
  assert.equal(renderFigureSvg(spec([])).ok, false);
  assert.equal(renderFigureSvg(spec(Array.from({ length: 25 }, () => ({ type: "vline" as const, x: 0 })))).ok, false);
  assert.equal(renderFigureSvg(spec([{ type: "points", xs: [0, Number.NaN], ys: [1, 2] }])).ok, false);
  assert.equal(renderFigureSvg({ kind: "chart" } as unknown as FigureSpec).ok, false);
  // n démesuré : borné, pas des millions de points.
  const svg = ok(spec([{ type: "scatter_cluster", n: 1e7, cx: 0, cy: 0 }]));
  assert.ok((svg.match(/class="pt"/g) ?? []).length <= 300);
});
