/**
 * SÉLECTEUR EN VERRE — le moteur de mouvement du panneau des cours (barre latérale, ordinateur) : des ressorts qui
 * gardent leur vitesse quand on change la cible en plein mouvement, qui s'arrêtent net une fois posés (aucun
 * calcul au repos), l'empilement des lignes, le surlignage qui s'étire avec la vitesse et la carte de réfraction
 * des bords. Puis la lisibilité : le texte du panneau tient l'AA sur le verre, mesuré sur les valeurs de globals.css.
 *
 * Seams : les fonctions et la classe pures de lib/ux/glass-motion ; les jetons `--glass-*` de app/globals.css.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { GlassSpring, highlightFrame, lensMap, stackRows } from "../lib/ux/glass-motion";

const FRAME = 1 / 60;
/** Fait tourner le ressort image par image jusqu'au repos ; rend le nombre d'images et la position la plus haute. */
function run(s: GlassSpring, maxFrames = 600) {
  let frames = 0;
  let peak = s.x;
  while (s.step(FRAME)) {
    frames++;
    peak = Math.max(peak, s.x);
    if (frames > maxFrames) throw new Error("le ressort ne s'arrête jamais");
  }
  return { frames, peak };
}

test("ressort : rejoint sa cible puis s'arrête net, posé pile dessus et sans vitesse", () => {
  const s = new GlassSpring(0, { response: 0.42, damping: 0.74 });
  s.to(348);
  const { frames, peak } = run(s);
  assert.equal(s.x, 348);
  assert.equal(s.v, 0);
  assert.ok(frames > 10 && frames < 90, `posé en ${frames} images (≈ 0,2 à 1,5 s)`);
  assert.ok(peak > 348 && peak < 348 * 1.15, "amorti sous-critique : un léger dépassement, jamais un rebond franc");
  assert.equal(s.step(FRAME), false, "au repos, une image de plus ne calcule rien");
});

test("ressort amorti critique : aucun dépassement", () => {
  const s = new GlassSpring(0, { response: 0.3, damping: 1 });
  s.to(100);
  assert.ok(run(s).peak <= 100);
});

test("ressort : changer de cible en plein mouvement garde la vitesse (aucun à-coup)", () => {
  const s = new GlassSpring(0, { response: 0.42, damping: 0.74 });
  s.to(348);
  for (let i = 0; i < 6; i++) s.step(FRAME);
  const { x, v } = s;
  assert.ok(v > 100, "il file vers l'ouverture");
  s.to(0, { response: 0.38, damping: 0.95 });
  assert.equal(s.x, x, "la position ne saute pas");
  assert.equal(s.v, v, "la vitesse est gardée");
  s.step(FRAME);
  assert.ok(s.x > x, "l'élan l'emporte encore une image avant de repartir");
  run(s);
  assert.equal(s.x, 0);
});

test("ressort : un délai le laisse en place, puis il part", () => {
  const s = new GlassSpring(0, { response: 0.3, damping: 0.9 });
  s.to(1, { delay: 0.1 });
  for (let i = 0; i < 5; i++) assert.equal(s.step(FRAME), true);
  assert.equal(s.x, 0, "rien ne bouge pendant le délai");
  run(s);
  assert.equal(s.x, 1);
});

test("ressort : mouvement réduit = posé tout de suite à la cible, sans délai ni vitesse", () => {
  const s = new GlassSpring(0, { response: 0.42, damping: 0.74 }, { reduce: () => true });
  s.to(348, { delay: 0.2 });
  assert.equal(s.x, 348);
  assert.equal(s.v, 0);
  assert.equal(s.step(FRAME), false);
});

test("ressort : set pose une valeur sans mouvement", () => {
  const s = new GlassSpring(5, { response: 0.3, damping: 0.8 });
  s.to(50);
  s.step(FRAME);
  s.set(12);
  assert.deepEqual([s.x, s.v, s.step(FRAME)], [12, 0, false]);
});

test("ressort : une grande image (onglet en arrière-plan) ne fait pas exploser la simulation", () => {
  const s = new GlassSpring(0, { response: 0.16, damping: 0.6 });
  s.to(100);
  s.step(0.5);
  assert.ok(Number.isFinite(s.x) && Math.abs(s.x) < 200);
});

test("lignes : empilées sous la marge haute, la hauteur totale compte la marge basse", () => {
  assert.deepEqual(stackRows([50, 64, 38], 6), { tops: [6, 56, 120], total: 164 });
  assert.deepEqual(stackRows([], 6), { tops: [], total: 12 });
});

test("surlignage : immobile, il épouse la ligne ; en mouvement il s'étire dans le sens de la course", () => {
  assert.deepEqual(highlightFrame(56, 0, 50), { y: 56, height: 50, scaleX: 1 });
  const down = highlightFrame(56, 600, 50);
  assert.ok(down.height > 50, "plus haut en mouvement");
  assert.ok(down.y < 56 && down.y + down.height > 106, "il déborde de la ligne, surtout derrière lui");
  assert.ok(down.scaleX < 1, "et s'amincit un peu");
  const up = highlightFrame(56, -600, 50);
  assert.ok(up.y < 56, "vers le haut, il s'étire au-dessus");
  const crazy = highlightFrame(0, 1e6, 50);
  assert.ok(crazy.height <= 50 + 16, "étirement plafonné");
});

test("réfraction : centre neutre, bords poussés vers l'extérieur, coins dans les deux sens", () => {
  const w = 200;
  const h = 120;
  const { width, height, data } = lensMap(w, h);
  assert.deepEqual([width, height], [100, 60], "calculée à mi-résolution");
  const at = (x: number, y: number) => {
    const i = (y * width + x) * 4;
    return [data[i], data[i + 1], data[i + 2], data[i + 3]];
  };
  assert.deepEqual(at(50, 30), [128, 128, 128, 255], "au centre, rien ne bouge");
  assert.ok(at(0, 30)[0] < 128 && at(99, 30)[0] > 128, "bords gauche et droit : décalage horizontal opposé");
  assert.equal(at(0, 30)[1], 128, "bord gauche : rien à la verticale");
  assert.ok(at(50, 0)[1] < 128 && at(50, 59)[1] > 128, "bords haut et bas");
  const corner = at(1, 1);
  assert.ok(corner[0] < 128 && corner[1] < 128, "coin haut gauche : les deux composantes");
});

/* ---------- lisibilité sur le verre : les valeurs mêmes de app/globals.css ---------- */
const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
/** Le bloc de déclarations du sélecteur `selector` qui contient `needle`. */
function block(selector: string, needle: string): string {
  const re = new RegExp(`${selector.replace(/[[\]"().]/g, "\\$&")}\\s*\\{([^}]*)\\}`, "g");
  for (const m of css.matchAll(re)) if (m[1].includes(needle)) return m[1];
  throw new Error(`${selector} sans ${needle}`);
}
const token = (decls: string, name: string) => decls.match(new RegExp(`${name}:\\s*([^;]+);`))?.[1].trim() ?? "";
type Rgba = [number, number, number, number];
function color(value: string): Rgba {
  const hex = value.match(/^#([0-9a-f]{6})$/i);
  if (hex) return [0, 2, 4].map((i) => parseInt(hex[1].slice(i, i + 2), 16)).concat(1) as Rgba;
  const rgba = value.match(/^rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?\)$/);
  if (rgba) return [Number(rgba[1]), Number(rgba[2]), Number(rgba[3]), rgba[4] === undefined ? 1 : Number(rgba[4])];
  throw new Error(`couleur illisible : ${value}`);
}
const over = ([r, g, b, a]: Rgba, under: Rgba): Rgba => [r * a + under[0] * (1 - a), g * a + under[1] * (1 - a), b * a + under[2] * (1 - a), 1];
const luminance = ([r, g, b]: Rgba) => {
  const lin = (c: number) => ((c /= 255) <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
};
const contrast = (a: Rgba, b: Rgba) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

// Les codes et échéances sont en début de ligne : sous eux, toujours la barre latérale (252 px), jamais la page.
// Sombre, le verre est à 72 % (choix de Ben) : ils sont mesurés sur les surfaces de la barre, le reste au pire cas.
for (const theme of [
  { name: "sombre", glass: block(":root", "--glass-fill-top"), ink: block("@theme", "--color-ink-1"), worst: [255, 255, 255, 1] as Rgba, worstName: "un contenu blanc" },
  { name: "clair", glass: block(':root[data-theme="light"]', "--glass-fill-top"), ink: block(':root[data-theme="light"]', "--color-ink-1"), worst: [0, 0, 0, 1] as Rgba, worstName: "un contenu noir" },
]) {
  test(`verre ${theme.name} : noms et actions tiennent 4,5:1 même au-dessus d'${theme.worstName}, les codes au-dessus de la barre`, () => {
    const rail = color(token(theme.ink, "--color-surface-1"));
    const primary = color(token(block("@theme", "--color-primary"), "--color-primary"));
    const action = token(theme.glass, "--glass-action");
    for (const fill of ["--glass-fill-top", "--glass-fill-bottom"]) {
      const check = (label: string, value: string, under: Rgba) => {
        const bg = over(color(token(theme.glass, fill)), under);
        const ratio = contrast(over(color(value), bg), bg);
        assert.ok(ratio >= 4.5, `${label} (${value}) sur ${fill} : ${ratio.toFixed(2)}:1`);
      };
      check("nom du cours ouvert", token(theme.ink, "--color-ink-1"), theme.worst);
      check("nom des autres cours, Gérer", token(theme.glass, "--glass-ink-2"), theme.worst);
      check("Réactiver", action.startsWith("var(") ? token(theme.ink, action.slice(4, -1)) : action, theme.worst);
      check("code et échéance, sur la barre", token(theme.glass, "--glass-ink-3"), rail);
      check("code et échéance, sur une ligne active", token(theme.glass, "--glass-ink-3"), primary);
    }
  });
}
