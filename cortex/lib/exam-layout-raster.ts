import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * CE QUE LE TEXTE D'UNE ANNALE NE DIT PAS, lu sur l'image de ses pages (lib/exam-layout-survey) :
 * filets (sous l'en-tête, au-dessus du pied, sous un titre d'exercice, lignes de réponse), gras d'une
 * ligne, figures et leur place. `pdftotext` ne voit ni les traits ni les dessins vectoriels ; un
 * rendu en niveaux de gris à basse résolution les montre. Déterministe : aucun appel au modèle.
 *
 * Cœur pur sur des pixels (`Raster`, tests/exam-layout-raster) ; adaptateur : `rasterPages`.
 * Coordonnées en points PDF, comme les boîtes de pdftotext.
 */
export type Raster = { width: number; height: number; /** pixels par point */ scale: number; data: Uint8Array };
export type Box = { x0: number; y0: number; x1: number; y1: number };

/** Résolution du rendu : un filet de 0,4 pt y fait encore un pixel sombre. */
const DPI = 150;
const DARK = 160;

/** Lit un PGM binaire (P5, 8 bits) de pdftoppm. */
export function parsePgm(buf: Buffer, scale: number): Raster | null {
  const head = buf.subarray(0, 64).toString("latin1");
  const m = head.match(/^P5\s+(\d+)\s+(\d+)\s+(\d+)\s/);
  if (!m || +m[3] > 255) return null;
  const [w, h] = [+m[1], +m[2]];
  const data = buf.subarray(m[0].length, m[0].length + w * h);
  return data.length === w * h ? { width: w, height: h, scale, data: new Uint8Array(data) } : null;
}

/** Les `n` premières pages de `pdf` en niveaux de gris ; [] sans pdftoppm ou si le rendu échoue. */
export function rasterPages(pdf: string, n: number): Raster[] {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-raster-"));
  try {
    const r = spawnSync("pdftoppm", ["-gray", "-r", String(DPI), "-f", "1", "-l", String(n), pdf, path.join(dir, "p")], { timeout: 30_000 });
    if (r.status !== 0) return [];
    return fs.readdirSync(dir).filter((f) => f.endsWith(".pgm")).sort((a, b) => pageNo(a) - pageNo(b))
      .map((f) => parsePgm(fs.readFileSync(path.join(dir, f)), DPI / 72)).filter((x): x is Raster => !!x);
  } catch {
    return [];
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const pageNo = (f: string) => Number(/-(\d+)\.pgm$/.exec(f)?.[1] ?? 0);

const dark = (r: Raster, x: number, y: number) => r.data[y * r.width + x] < DARK;

/** Part de pixels sombres dans une boîte (en points) : un titre en gras est plus noir que le corps. */
export function inkDensity(r: Raster, b: Box): number {
  const [x0, x1] = [Math.max(0, Math.floor(b.x0 * r.scale)), Math.min(r.width, Math.ceil(b.x1 * r.scale))];
  const [y0, y1] = [Math.max(0, Math.floor(b.y0 * r.scale)), Math.min(r.height, Math.ceil(b.y1 * r.scale))];
  let n = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (dark(r, x, y)) n++;
  const area = (x1 - x0) * (y1 - y0);
  return area > 0 ? n / area : 0;
}

/**
 * Filets horizontaux d'une page : rangées de pixels sombres d'un seul tenant sur au moins `minWidth`
 * points, hors des boîtes de texte (le soulignement d'une formule n'en est pas un). Hauteur (y, en
 * points) et étendue, une entrée par filet (rangées voisines fusionnées).
 */
export function horizontalRules(r: Raster, text: Box[], minWidth: number): { y: number; x0: number; x1: number }[] {
  const masked = textMask(r, text, 0.5);
  const out: { y: number; x0: number; x1: number }[] = [];
  const need = minWidth * r.scale;
  for (let y = 0; y < r.height; y++) {
    let run = 0, best = 0, bestEnd = 0;
    for (let x = 0; x < r.width; x++) {
      if (dark(r, x, y) && !masked[y * r.width + x]) { run++; if (run > best) { best = run; bestEnd = x; } } else run = 0;
    }
    if (best < need) continue;
    const rule = { y: y / r.scale, x0: (bestEnd - best + 1) / r.scale, x1: (bestEnd + 1) / r.scale };
    const last = out[out.length - 1];
    if (last && rule.y - last.y <= 2) { last.x0 = Math.min(last.x0, rule.x0); last.x1 = Math.max(last.x1, rule.x1); continue; }
    out.push(rule);
  }
  return out;
}

/** Pixels couverts par le texte (boîtes agrandies de `pad` points). */
function textMask(r: Raster, text: Box[], pad: number): Uint8Array {
  const m = new Uint8Array(r.width * r.height);
  for (const b of text) {
    const [x0, x1] = [Math.max(0, Math.floor((b.x0 - pad) * r.scale)), Math.min(r.width, Math.ceil((b.x1 + pad) * r.scale))];
    const [y0, y1] = [Math.max(0, Math.floor((b.y0 - pad) * r.scale)), Math.min(r.height, Math.ceil((b.y1 + pad) * r.scale))];
    for (let y = y0; y < y1; y++) m.fill(1, y * r.width + x0, y * r.width + x1);
  }
  return m;
}

/** Côté d'une case de la grille des figures, en points. */
const CELL = 6;

/**
 * Figures d'une page : l'encre hors du texte et des filets, regroupée en cases de 6 pt voisines ;
 * seules les zones d'au moins `min` points de côté comptent (une barre de fraction, un trait de
 * racine ou une flèche de vecteur n'en sont pas). Les boîtes de texte posées DANS un dessin (ses
 * étiquettes) sont dans `text` : l'encre qui reste suffit à le trouver.
 */
export function figureBoxes(r: Raster, text: Box[], min = 40): Box[] {
  const masked = textMask(r, text, 1);
  const cw = Math.ceil((r.width / r.scale) / CELL), ch = Math.ceil((r.height / r.scale) / CELL);
  const ink = new Uint16Array(cw * ch);
  for (let y = 0; y < r.height; y++) {
    const cy = Math.floor(y / r.scale / CELL);
    for (let x = 0; x < r.width; x++) if (dark(r, x, y) && !masked[y * r.width + x]) ink[cy * cw + Math.floor(x / r.scale / CELL)]++;
  }
  // Une case compte dès quelques pixels : un trait fin de dessin en laisse peu.
  const on = (i: number) => ink[i] >= 3;
  const seen = new Uint8Array(cw * ch);
  const out: Box[] = [];
  for (let i = 0; i < cw * ch; i++) {
    if (!on(i) || seen[i]) continue;
    let [x0, y0, x1, y1] = [cw, ch, 0, 0];
    const stack = [i];
    seen[i] = 1;
    while (stack.length) {
      const k = stack.pop()!;
      const [cx, cy] = [k % cw, Math.floor(k / cw)];
      [x0, y0, x1, y1] = [Math.min(x0, cx), Math.min(y0, cy), Math.max(x1, cx), Math.max(y1, cy)];
      // Voisinage de deux cases : les traits d'un même dessin se rejoignent par-dessus un blanc.
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
        const [nx, ny] = [cx + dx, cy + dy];
        if (nx < 0 || ny < 0 || nx >= cw || ny >= ch) continue;
        const j = ny * cw + nx;
        if (!seen[j] && on(j)) { seen[j] = 1; stack.push(j); }
      }
    }
    const b = { x0: x0 * CELL, y0: y0 * CELL, x1: (x1 + 1) * CELL, y1: (y1 + 1) * CELL };
    if (b.x1 - b.x0 >= min && b.y1 - b.y0 >= min) out.push(b);
  }
  return out;
}
