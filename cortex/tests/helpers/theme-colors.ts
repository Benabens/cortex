/**
 * Couleurs d'un composant telles que le navigateur les compose, sans navigateur : jetons lus dans
 * app/globals.css pour un thème, `var()`, `rgba()` et `color-mix(in srgb, …)` résolus, transparence
 * posée sur une surface. Sert à mesurer le contraste d'un voile, pas seulement celui d'un jeton.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

export type Theme = "dark" | "light";
export type Rgba = [number, number, number, number];

const css = readFileSync(new URL("../../app/globals.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

function declarations(opening: RegExp): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of css.matchAll(new RegExp(`${opening.source}([\\s\\S]*?)\\n\\}`, "gm"))) {
    for (const d of m[1].matchAll(/(--[\w-]+):\s*([^;]+);/g)) out.set(d[1], d[2].trim());
  }
  return out;
}
const base = new Map([...declarations(/^@theme \{/), ...declarations(/^:root \{/)]);
const light = new Map([...base, ...declarations(/^:root\[data-theme="light"\] \{/)]);

/** Valeur CSS → couleur. Refuse ce qu'elle ne sait pas lire plutôt que de deviner. */
export function color(value: string, theme: Theme): Rgba {
  const v = value.trim();
  const ref = v.match(/^var\((--[\w-]+)\)$/);
  if (ref) {
    const next = (theme === "light" ? light : base).get(ref[1]);
    assert.ok(next, `jeton absent : ${ref[1]}`);
    return color(next, theme);
  }
  if (v === "transparent") return [0, 0, 0, 0];
  const hex = v.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (hex) {
    const h = hex[1].length === 3 ? [...hex[1]].map((c) => c + c).join("") : hex[1];
    return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)).concat(1) as Rgba;
  }
  const fn = v.match(/^rgba?\(([^)]+)\)$/);
  if (fn) {
    const p = fn[1].split(/[\s,/]+/).filter(Boolean).map(Number);
    if (p.length >= 3 && p.every(Number.isFinite)) return [p[0], p[1], p[2], p[3] ?? 1];
  }
  const mix = v.match(/^color-mix\(in srgb,\s*(.+?)\s+([\d.]+)%,\s*(.+)\)$/);
  if (mix) {
    const p = Number(mix[2]) / 100;
    const [a, b] = [color(mix[1], theme), color(mix[3], theme)];
    const alpha = a[3] * p + b[3] * (1 - p);
    return [0, 1, 2].map((i) => (a[i] * a[3] * p + b[i] * b[3] * (1 - p)) / (alpha || 1)).concat(alpha) as Rgba;
  }
  throw new Error(`couleur illisible : « ${value} »`);
}

/** Une couleur posée sur une surface opaque. */
export const over = (top: Rgba, under: Rgba): Rgba => [0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3])).concat(1) as Rgba;

export function luminance(c: Rgba): number {
  const [r, g, b] = c.slice(0, 3).map((x) => (x / 255 <= 0.04045 ? x / 255 / 12.92 : ((x / 255 + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(text: Rgba, under: Rgba): number {
  const [a, b] = [luminance(over(text, under)), luminance(under)];
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}
