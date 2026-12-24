import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import {
  HTML_ESCAPED_CHARS,
  THEME_COLORS,
  THEME_INIT_SCRIPT,
  THEME_STORAGE_KEY,
  parseThemePref,
  resolveTheme,
} from "../lib/ux/theme";

/**
 * Thème clair / sombre. Ce qu'on garantit : le script du <head> pose le bon `data-theme` dans
 * tous les cas (choix enregistré, système, stockage bloqué) sans jamais lever, et le thème
 * clair redéfinit bien chaque jeton de couleur du sombre.
 */

/** Exécute le script d'initialisation dans un faux navigateur ; renvoie le thème posé. */
function runInit({ stored, systemLight, storageThrows = false }: { stored?: string | null; systemLight: boolean; storageThrows?: boolean }) {
  const attrs: Record<string, string> = {};
  const sandbox = {
    document: { documentElement: { setAttribute: (k: string, v: string) => (attrs[k] = v) } },
    localStorage: {
      getItem: (k: string) => {
        if (storageThrows) throw new Error("SecurityError");
        return k === THEME_STORAGE_KEY ? (stored ?? null) : null;
      },
    },
    window: { matchMedia: (q: string) => ({ matches: q.includes("light") && systemLight }) },
  };
  runInNewContext(THEME_INIT_SCRIPT, sandbox);
  return attrs["data-theme"];
}

test("script du <head> : un choix explicite l'emporte sur le système", () => {
  assert.equal(runInit({ stored: "light", systemLight: false }), "light");
  assert.equal(runInit({ stored: "dark", systemLight: true }), "dark");
});

test("script du <head> : sans choix (« Système »), suit prefers-color-scheme", () => {
  assert.equal(runInit({ stored: null, systemLight: true }), "light");
  assert.equal(runInit({ stored: null, systemLight: false }), "dark");
  assert.equal(runInit({ stored: "n'importe quoi", systemLight: true }), "light");
});

test("script du <head> : rendu en texte par React, il ne contient rien à échapper", () => {
  assert.doesNotMatch(THEME_INIT_SCRIPT, HTML_ESCAPED_CHARS);
  const ge = readFileSync(new URL("../app/global-error.tsx", import.meta.url), "utf8");
  const palette = ge.match(/const PALETTE = `([^`]*)`/);
  assert.ok(palette, "palette de global-error introuvable");
  assert.doesNotMatch(palette[1], HTML_ESCAPED_CHARS);
});

test("script du <head> : stockage bloqué → sombre, sans lever", () => {
  assert.equal(runInit({ storageThrows: true, systemLight: true }), "dark");
});

test("préférence : tout ce qui n'est pas clair / sombre vaut « système »", () => {
  assert.equal(parseThemePref("light"), "light");
  assert.equal(parseThemePref("dark"), "dark");
  assert.equal(parseThemePref(null), "system");
  assert.equal(parseThemePref("system"), "system");
  assert.equal(resolveTheme("system", "light"), "light");
  assert.equal(resolveTheme("dark", "light"), "dark");
});

test("globals.css : le thème clair redéfinit chaque couleur du thème sombre", () => {
  const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
  const block = (start: RegExp) => {
    const from = css.search(start);
    assert.ok(from >= 0, `bloc introuvable : ${start}`);
    return css.slice(from, css.indexOf("\n}", from));
  };
  const names = (src: string) => new Set([...src.matchAll(/^\s*(--color-[\w-]+):/gm)].map((m) => m[1]));
  const dark = names(block(/^@theme \{/m));
  const light = names(block(/^:root\[data-theme="light"\] \{/m));
  const missing = [...dark].filter((n) => !light.has(n));
  assert.deepEqual(missing, [], `jetons sans équivalent clair : ${missing.join(", ")}`);
});

/**
 * Socle de la refonte (12/2026). Les valeurs attendues viennent de la landing et des maquettes
 * (fond #050608, papier #d5dae2, bleu #2764ec / #7aa2ff), pas du CSS testé ; les seuils sont ceux
 * de WCAG 2.1 AA. Les couleurs lues ici sont en hexadécimal ou en rgb()/rgba() : une encre en
 * alpha est composée sur la surface avant la mesure.
 */
type Rgba = [number, number, number, number];

function parseColor(raw: string): Rgba {
  const v = raw.trim().toLowerCase();
  const hex = v.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/);
  if (hex) {
    const h = hex[1].length === 3 ? [...hex[1]].map((c) => c + c).join("") : hex[1];
    return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)).concat(1) as Rgba;
  }
  const fn = v.match(/^rgba?\(([^)]+)\)$/);
  if (fn) {
    const p = fn[1].split(/[\s,/]+/).filter(Boolean).map(Number);
    if (p.length >= 3 && p.every(Number.isFinite)) return [p[0], p[1], p[2], p[3] ?? 1];
  }
  throw new Error(`couleur illisible : « ${raw} » (attendu : hexadécimal ou rgb()/rgba())`);
}

const over = (fg: Rgba, bg: Rgba): Rgba => [0, 1, 2].map((i) => fg[i] * fg[3] + bg[i] * (1 - fg[3])).concat(1) as Rgba;

function luminance(c: Rgba): number {
  const [r, g, b] = c.slice(0, 3).map((x) => {
    const s = x / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(fg: Rgba, bg: Rgba): number {
  const a = luminance(over(fg, bg));
  const b = luminance(bg);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

/** Teinte HSL en degrés (0 = rouge, 120 = vert, 180 = cyan, 240 = bleu). */
function hue([r, g, b]: Rgba): number {
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  if (d === 0) return NaN;
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return (h * 60 + 360) % 360;
}

function readTokens() {
  const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const block = (start: RegExp) => {
    const from = css.search(start);
    assert.ok(from >= 0, `bloc introuvable : ${start}`);
    return new Map([...css.slice(from, css.indexOf("\n}", from)).matchAll(/^\s*(--[\w-]+):\s*([^;]+);/gm)].map((m) => [m[1], m[2].trim()]));
  };
  const dark = block(/^@theme \{/m);
  const light = block(/^:root\[data-theme="light"\] \{/m);
  const lookup = (map: Map<string, string>) => (name: string): Rgba => {
    let value = map.get(`--color-${name}`);
    for (let hops = 0; value && hops < 5; hops++) {
      const ref = value.match(/^var\((--[\w-]+)\)$/);
      if (!ref) break;
      value = map.get(ref[1]);
    }
    assert.ok(value, `jeton absent : --color-${name}`);
    return parseColor(value);
  };
  return { dark: lookup(dark), light: lookup(light), fonts: dark };
}

const THEMES = ["dark", "light"] as const;
const SURFACES = ["bg", "surface-1", "surface-2"] as const;
const hex = (c: Rgba) => "#" + c.slice(0, 3).map((x) => Math.round(x).toString(16).padStart(2, "0")).join("");

test("barre du navigateur : THEME_COLORS est le fond de chaque thème, aux valeurs de la landing", () => {
  const t = readTokens();
  assert.equal(THEME_COLORS.dark, "#050608");
  assert.equal(THEME_COLORS.light, "#d5dae2");
  assert.equal(hex(t.dark("bg")), THEME_COLORS.dark);
  assert.equal(hex(t.light("bg")), THEME_COLORS.light);
});

test("jetons : les valeurs de la landing sous les noms existants", () => {
  const t = readTokens();
  const expected = {
    dark: { "surface-1": "#0d0f13", "surface-2": "#14171c", "ink-1": "#eceef2", "ink-3": "#83878f", accent: "#2764ec", "accent-hi": "#7aa2ff" },
    light: { "surface-1": "#dfe3ea", "surface-2": "#e9ecf1", "ink-1": "#0b0d10", "ink-3": "#4d525a", accent: "#2764ec", "accent-hi": "#1b4dc6" },
  };
  for (const theme of THEMES) {
    for (const [name, value] of Object.entries(expected[theme])) assert.equal(hex(t[theme](name)), value, `${theme} --color-${name}`);
  }
  // Encre secondaire et filets : l'encre du thème, en transparence (.7 / .08 / .14 en sombre).
  assert.deepEqual(t.dark("ink-2"), [236, 238, 242, 0.7]);
  assert.deepEqual(t.dark("line"), [236, 238, 242, 0.08]);
  assert.deepEqual(t.dark("line-strong"), [236, 238, 242, 0.14]);
  assert.deepEqual(t.dark("card"), [236, 238, 242, 0.06]);
});

test("contraste AA : chaque couleur de texte tient 4,5:1 sur le fond et les deux surfaces", () => {
  const t = readTokens();
  const TEXT = ["ink-1", "ink-2", "ink-3", "ink-4", "grey", "accent-hi", "emerald-hi", "cyan-hi", "success", "info", "warning", "danger", "danger-hi"];
  const weak: string[] = [];
  for (const theme of THEMES) {
    for (const surface of SURFACES) {
      for (const name of TEXT) {
        const ratio = contrast(t[theme](name), t[theme](surface));
        if (ratio < 4.5) weak.push(`${theme} ${name} sur ${surface} : ${ratio.toFixed(2)}`);
      }
    }
  }
  assert.deepEqual(weak, []);
});

test("contraste : les aplats bleus et les filets de champ se détachent (3:1), le texte posé dessus se lit", () => {
  const t = readTokens();
  const white: Rgba = [255, 255, 255, 1];
  for (const theme of THEMES) {
    assert.ok(contrast(white, t[theme]("accent")) >= 4.5, `${theme} : blanc sur l'aplat bleu`);
    assert.ok(contrast(t[theme]("on-danger"), t[theme]("danger")) >= 4.5, `${theme} : texte du bouton danger`);
    for (const surface of SURFACES) {
      assert.ok(contrast(t[theme]("accent"), t[theme](surface)) >= 3, `${theme} : aplat bleu sur ${surface}`);
    }
  }
});

test("bouton principal : le bleu Cortex plein, texte blanc, dans les deux thèmes", () => {
  const t = readTokens();
  for (const theme of THEMES) {
    assert.equal(hex(t[theme]("primary")), "#2764ec", `${theme} : bouton principal`);
    assert.equal(hex(t[theme]("on-primary")), "#ffffff", `${theme} : texte du bouton principal`);
    // Survol et pression assombrissent : un bleu plus clair passerait sous 4,5:1 avec le blanc.
    assert.ok(luminance(t[theme]("primary-hover")) < luminance(t[theme]("primary")), `${theme} : survol plus sombre`);
    assert.ok(luminance(t[theme]("primary-active")) < luminance(t[theme]("primary-hover")), `${theme} : pression plus sombre`);
    for (const state of ["primary", "primary-hover", "primary-active"]) {
      assert.ok(contrast(t[theme]("on-primary"), t[theme](state)) >= 4.5, `${theme} : texte sur ${state}`);
    }
    for (const surface of SURFACES) assert.ok(contrast(t[theme]("primary"), t[theme](surface)) >= 3, `${theme} : bouton sur ${surface}`);
  }
  // Une seule source : l'intro lit les jetons de l'app, la page d'erreur globale reprend le même bleu.
  const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
  assert.equal([...css.matchAll(/--color-primary:/g)].length, 2, "le bleu n'est déclaré qu'en sombre et en clair");
  const ge = readFileSync(new URL("../app/global-error.tsx", import.meta.url), "utf8");
  assert.match(ge, /--ge-cta:#2764ec;/);
});

test("succès et info passent au bleu ; ambre et rouge gardent leur teinte", () => {
  const t = readTokens();
  for (const theme of THEMES) {
    const blue = hue(t[theme]("accent"));
    for (const name of ["emerald", "emerald-hi", "cyan", "cyan-hi", "success", "info"]) {
      const h = hue(t[theme](name));
      assert.ok(Math.abs(h - blue) <= 12, `${theme} --color-${name} : teinte ${h.toFixed(0)}°, attendu le bleu (${blue.toFixed(0)}°)`);
    }
    const amber = hue(t[theme]("warning"));
    assert.ok(amber >= 20 && amber <= 55, `${theme} warning : teinte ${amber.toFixed(0)}°`);
    for (const name of ["danger", "danger-hi"]) {
      const h = hue(t[theme](name));
      assert.ok(h >= 340 || h <= 15, `${theme} ${name} : teinte ${h.toFixed(0)}°`);
    }
  }
});

test("polices : Funnel Display, Funnel Sans et Martian Mono en fichiers locaux, licences jointes", () => {
  const typo = readFileSync(new URL("../app/typography.css", import.meta.url), "utf8");
  const families = new Set([...typo.matchAll(/font-family:\s*"([^"]+)"/g)].map((m) => m[1]));
  assert.deepEqual([...families].sort(), ["Funnel Display", "Funnel Sans", "Martian Mono"]);
  const urls = [...typo.matchAll(/url\("?([^")]+)"?\)/g)].map((m) => m[1]);
  assert.ok(urls.length >= 5, "au moins cinq fichiers (latin et latin étendu des Funnel, Martian Mono)");
  for (const url of urls) {
    assert.match(url, /^\/brand\/fonts\/[\w.-]+\.woff2$/, `police hors de public/brand/fonts : ${url}`);
    assert.ok(existsSync(new URL(`../public${url}`, import.meta.url)), `fichier absent : public${url}`);
  }
  for (const licence of ["OFL-Funnel-Display.txt", "OFL-Funnel-Sans.txt", "OFL-Martian-Mono.txt"]) {
    assert.ok(existsSync(new URL(`../public/brand/fonts/${licence}`, import.meta.url)), `licence absente : ${licence}`);
  }
  const { fonts } = readTokens();
  assert.match(fonts.get("--font-display") ?? "", /^"Funnel Display"/);
  assert.match(fonts.get("--font-sans") ?? "", /^"Funnel Sans"/);
  assert.match(fonts.get("--font-mono") ?? "", /^"Martian Mono"/);
});

test("polices : plus d'Inter ni de Commit Mono dans l'app, plus de police tirée de Google", () => {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
  for (const file of ["../app/typography.css", "../app/globals.css", "../app/global-error.tsx", "../app/layout.tsx"]) {
    assert.doesNotMatch(read(file), /\bInter\b|Commit\s?Mono|Cortex Mono/, file);
  }
  assert.doesNotMatch(read("../app/layout.tsx"), /next\/font\/google/);
  const files = readdirSync(new URL("../public/brand/fonts/", import.meta.url));
  assert.deepEqual(files.filter((f) => /inter|commit/i.test(f)), []);
});

test("intro du premier login : toujours sombre, avec les valeurs mêmes du thème sombre", () => {
  // La page repose les jetons du sombre pour rester sombre en thème clair : sans ce contrôle,
  // changer une couleur dans globals.css laisserait l'intro sur l'ancienne.
  const read = (f: string) => readFileSync(new URL(`../app/${f}`, import.meta.url), "utf8");
  const colors = (css: string) => new Map([...css.matchAll(/(--color-[\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()] as const));
  const dark = colors(read("globals.css").match(/@theme \{([\s\S]*?)\n\}/)![1]);
  const intro = colors(read("bienvenue/intro.module.css").match(/\.root \{([\s\S]*?)\n\}/)![1]);
  for (const name of ["--color-bg", "--color-surface-1", "--color-ink-1", "--color-ink-2", "--color-ink-3", "--color-accent", "--color-accent-hi", "--color-line", "--color-line-strong", "--color-primary", "--color-on-primary"]) {
    assert.ok(intro.has(name), `${name} manque dans l'intro`);
  }
  for (const [name, value] of intro) assert.equal(value, dark.get(name), name);
});
