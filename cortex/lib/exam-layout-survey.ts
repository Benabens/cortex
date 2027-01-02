import { spawnSync } from "node:child_process";
import type { Language } from "@/lib/exam-format";
import type { ChoiceLabel, ChoiceMark, ExamLayout, IdField, IdKind, Numbering, PageSlot, Slots, SubqLabel } from "@/lib/exam-layout";
import { isSolutionName } from "@/lib/exam-names";
import { HINT_WORDS } from "@/lib/exam-layout-body";
import { headingMark } from "@/lib/exam-scale";
import { figureBoxes, horizontalRules, inkDensity, rasterPages, type Raster } from "@/lib/exam-layout-raster";
import path from "node:path";

/**
 * RELEVÉ DE LA MISE EN PAGE D'UNE ANNALE, déterministe : aucun appel au modèle. Lit les mots du PDF
 * et leurs boîtes (`pdftotext -bbox-layout`) et les polices (`pdffonts`), puis en tire ce qui se
 * voit sans interpréter le contenu : champs de la garde et consignes, en-tête et pied, numérotation
 * des questions, étiquettes et marques des options, colonnes, place du barème, police et taille,
 * espaces de réponse. Fait une fois, à la préparation du cours (lib/format, detectFormat), tant que
 * les PDF de l'annale sont là ; stocké à côté du profil de format.
 *
 * Cœur pur : `surveyPages` (tests/exam-layout-survey, fixtures fictives). Adaptateur : `surveyAnnalePdfs`.
 * Ce qui ne se lit pas reste absent : le défaut neutre s'applique champ par champ.
 */
export type Word = { x0: number; y0: number; x1: number; y1: number; t: string };
export type Line = { x0: number; y0: number; x1: number; y1: number; words: Word[]; text: string };
export type Page = { width: number; height: number; lines: Line[] };

/**
 * Ce que le relevé a vu ; chaque champ absent garde la valeur du défaut neutre. `language` : celle
 * des consignes relevées, qui ne s'impriment que sur un examen de la même langue.
 */
type Nested = "cover" | "page" | "band" | "exercise" | "subq" | "figures";
export type SurveyedLayout = Partial<Omit<ExamLayout, "source" | Nested>> & { [K in Nested]?: Partial<ExamLayout[K]> } & {
  language?: Language;
  /** Nom du PDF relevé (l'annale modèle, lib/exam-layout-model) ; absent dans un relevé d'avant le 28/12/2026. */
  model?: string;
  /**
   * Structure de l'annale, lue par le code : les points de chaque exercice (seulement si chaque
   * titre d'exercice écrit les siens) et le nombre de sous-questions de chacun (seulement si ses
   * étiquettes sont relevées). Absente : moins de deux exercices numérotés.
   */
  structure?: { points?: number[]; subqs?: number[] };
};

// ─────────────────────────── lecture du PDF (adaptateur) ───────────────────────────

const num = (s: string) => Number.parseFloat(s);
/**
 * Entités du XHTML, puis guillemets et apostrophes typographiques en ASCII : la police T1 du
 * préambule n'a pas « ’ » sous tectonic (« Numéro d’étudiant » s'imprimait « Numéro détudiant »).
 */
const decode = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&#39;/g, "'").replace(/&amp;/g, "&")
  .replace(/[\u2018\u2019]/g, "'").replace(/[\u201C\u201D]/g, "\"");

/** Pages, lignes et mots du XHTML de `pdftotext -bbox-layout`. */
export function parseBboxXhtml(xhtml: string): Page[] {
  const pages: Page[] = [];
  for (const pm of xhtml.matchAll(/<page width="([\d.]+)" height="([\d.]+)">([\s\S]*?)<\/page>/g)) {
    const lines: Line[] = [];
    for (const lm of pm[3].matchAll(/<line xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">([\s\S]*?)<\/line>/g)) {
      const words = [...lm[5].matchAll(/<word xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">([\s\S]*?)<\/word>/g)]
        .map((w) => ({ x0: num(w[1]), y0: num(w[2]), x1: num(w[3]), y1: num(w[4]), t: decode(w[5]) }));
      if (words.length) lines.push({ x0: num(lm[1]), y0: num(lm[2]), x1: num(lm[3]), y1: num(lm[4]), words, text: words.map((w) => w.t).join(" ") });
    }
    pages.push({ width: num(pm[1]), height: num(pm[2]), lines });
  }
  return pages;
}

/** Polices du PDF (`pdffonts`), sans le préfixe de sous-ensemble. */
export function parsePdffonts(out: string): string[] {
  return out.split("\n").slice(2).map((l) => l.trim().split(/\s+/)[0] ?? "").filter(Boolean).map((n) => n.replace(/^[A-Z]{6}\+/, ""));
}

/** Pages lues par annale, au plus : la garde et quelques pages de questions suffisent. */
const PAGES_READ = 6;

/**
 * Relève la mise en page des annales `pdfs` (chemins absolus, l'annale modèle d'abord :
 * lib/exam-layout-model) : la première qui se lit ET dont la forme se relève (une numérotation
 * d'exercices, des options ou des questions), dont le nom est gardé (`model`). Sans aucun énoncé
 * exploitable, la première qui se lit (un corrigé, s'il n'y a que des corrigés), sans `model` : un cours EPFL garde alors son gabarit
 * (lib/exam-layout). null sans poppler, ou si aucune ne se lit (PDF scanné sans texte).
 */
export function surveyAnnalePdfs(pdfs: string[]): SurveyedLayout | null {
  let readable: SurveyedLayout | null = null;
  // Toute annale passée au profit de la suivante est dite, avec sa raison : jamais en silence.
  const passed: string[] = [];
  const pass = (pdf: string, why: string) => passed.push(`${path.basename(pdf)} (${why})`);
  const trace = (model: string | null) => {
    if (passed.length) console.warn(`[exam-layout] annale modèle : ${model ?? "aucune"} ; passées avant : ${passed.join(", ")}`);
  };
  for (const pdf of pdfs) {
    const text = spawnSync("pdftotext", ["-bbox-layout", "-l", String(PAGES_READ), pdf, "-"], { encoding: "utf8", timeout: 20_000 });
    if (text.status !== 0 || !text.stdout) { pass(pdf, "illisible"); continue; }
    const pages = parseBboxXhtml(text.stdout);
    if (pages.reduce((n, p) => n + p.lines.length, 0) < 8) { pass(pdf, "sans texte"); continue; }
    const fonts = spawnSync("pdffonts", ["-l", String(PAGES_READ), pdf], { encoding: "utf8", timeout: 20_000 });
    const rasters = rasterPages(pdf, Math.min(PAGES_READ, pages.length));
    const surveyed = surveyPages(pages, fonts.status === 0 ? parsePdffonts(fonts.stdout) : [], rasters.length === pages.length ? rasters : []);
    // Un corrigé (cours qui n'a que des corrigés) se relève comme avant, mais n'est jamais l'annale modèle.
    if (isSolutionName(pdf)) pass(pdf, "corrigé");
    else if (!(surveyed.numbering || surveyed.choices || surveyed.questions)) pass(pdf, "forme non relevée");
    else {
      trace(path.basename(pdf));
      return { ...surveyed, model: path.basename(pdf) };
    }
    readable ??= surveyed;
  }
  trace(null);
  return readable;
}

// ─────────────────────────── relevé (cœur pur) ───────────────────────────

const median = (xs: number[]) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};

/** Bandes d'en-tête et de pied : 9 % du haut et du bas de la page. */
const BAND = 0.09;

const lineHeight = (l: Line) => median(l.words.map((w) => w.y1 - w.y0));
/** Hauteur médiane des mots : celle du corps du texte. */
const bodyHeight = (pages: Page[]) => median(pages.flatMap((p) => p.lines.flatMap((l) => l.words.map((w) => w.y1 - w.y0))));

function family(fonts: string[]): ExamLayout["font"]["family"] | null {
  const text = fonts.filter((f) => !/^(CMSY|CMMI|CMEX|LMMath|MSAM|MSBM|Symbol|ZapfDingbats|Dingbats|StandardSymbols)/i.test(f));
  if (!text.length) return null;
  const sans = text.filter((f) => /sans|helvetica|arial|SanL|calibri|verdana|tahoma|segoe|gothic|DejaVuSans(?!Mono)/i.test(f)).length;
  return sans * 2 > text.length ? "sans" : "serif";
}

/** Taille du corps : hauteur médiane des mots, rapportée au facteur de la famille. */
function size(pages: Page[], fam: "sans" | "serif"): ExamLayout["font"]["size"] {
  const pt = bodyHeight(pages) / (fam === "sans" ? 0.94 : 0.89);
  return pt < 10.5 ? 10 : pt < 11.5 ? 11 : 12;
}

/** Contenu d'une case d'en-tête ou de pied. */
function slotOf(text: string): PageSlot | null {
  const t = text.trim();
  if (/^(?:page|p\.|seite|pagina|página)?\s*\d+\s*(?:\/|of|sur|de|von|di)\s*\d+$/i.test(t)) return "pageOfTotal";
  if (/^(?:[-–—]\s*)?(?:page|p\.|seite|pagina|página)?\s*\d+(?:\s*[-–—])?$/i.test(t)) return "page";
  if (/\b(?:19|20)\d{2}\b|\b\d{1,2}[./]\d{1,2}[./]\d{2,4}\b/.test(t) && !/[A-Z]{2,}\s?-?\d{2,}/.test(t)) return "date";
  if (/\b(?:final|midterm|mid-term|prelim|quiz|exam|examen|partiel|test|klausur|prüfung|esame|examination|terminal)\b/i.test(t) && !/[A-Z]{2,}\s?-?\d{2,}/.test(t)) return "examKind";
  return "course";
}

/** Lignes des bandes de page, regroupées par position (gauche, centre, droite). */
function bandSlots(pages: Page[], top: boolean): Slots | null {
  // La garde a souvent son propre style : les pages suivantes d'abord, la garde seule sinon.
  const pool = pages.length > 1 ? pages.slice(1) : pages;
  // Un en-tête est en petit : le titre de la garde, au même niveau, n'en est pas un.
  const body = bodyHeight(pages);
  const found: Partial<Record<keyof Slots, PageSlot>> = {};
  let seen = false;
  for (const p of pool) {
    for (const l of p.lines) {
      const inBand = top ? l.y1 <= p.height * BAND : l.y0 >= p.height * (1 - BAND);
      if (!inBand || lineHeight(l) > body * 1.15) continue;
      // Une ligne peut porter deux cases (« COURS ……… 3/5 ») : les groupes de mots séparés d'un grand blanc.
      for (const g of wordGroups(l, p.width)) {
        const mid = (g.x0 + g.x1) / 2;
        const pos: keyof Slots = mid < p.width * 0.38 ? "left" : mid > p.width * 0.62 ? "right" : "center";
        const s = slotOf(g.text);
        // Le titre du cours une fois au plus (un QR, un numéro d'anonymat ou les enseignants à côté ne le répètent pas).
        if (s && !found[pos] && !(s === "course" && Object.values(found).includes("course"))) { found[pos] = s; seen = true; }
      }
    }
  }
  return seen ? { left: found.left ?? "none", center: found.center ?? "none", right: found.right ?? "none" } : null;
}

function wordGroups(l: Line, width: number): { x0: number; x1: number; text: string }[] {
  const groups: { x0: number; x1: number; words: string[] }[] = [];
  for (const w of l.words) {
    const last = groups[groups.length - 1];
    if (last && w.x0 - last.x1 < width * 0.06) { last.x1 = w.x1; last.words.push(w.t); }
    else groups.push({ x0: w.x0, x1: w.x1, words: [w.t] });
  }
  return groups.map((g) => ({ x0: g.x0, x1: g.x1, text: g.words.join(" ") }));
}

const ROMAN = /^(?:X{0,3})(?:IX|IV|V?I{0,3})$/;

/** En-tête de question en début de ligne : « 1. », « Q3 », « Question 2 », « Exercice II », « Problem 4 ». */
function numberingOf(line: Line): Numbering | null {
  const t = line.text;
  const word = t.match(/^(question|exercice|exercise|problem|probl[èe]me|aufgabe|esercizio|ejercicio|task|q)\s*([0-9]+|[IVX]+)\b/i);
  if (word) {
    // Le mot même de l'annale, avec sa capitale (« Exercice », « Problem », « Q »).
    const prefix = word[1][0].toUpperCase() + word[1].slice(1).toLowerCase();
    return { prefix, style: /^\d+$/.test(word[2]) ? "arabic" : "roman" };
  }
  const bare = t.match(/^([0-9]{1,2}|[IVX]{1,4})[.)]\s+\S/);
  if (bare && (/^\d+$/.test(bare[1]) || ROMAN.test(bare[1]))) return { prefix: "", style: /^\d+$/.test(bare[1]) ? "arabic" : "roman" };
  return null;
}

function majority<T>(xs: T[], key: (x: T) => string): T | null {
  const counts = new Map<string, { n: number; x: T }>();
  for (const x of xs) {
    const k = key(x);
    const c = counts.get(k);
    if (c) c.n++;
    else counts.set(k, { n: 1, x });
  }
  let best: { n: number; x: T } | null = null;
  for (const c of counts.values()) if (!best || c.n > best.n) best = c;
  return best?.x ?? null;
}

const BUBBLE = /^[○◯⃝◦⚪❍]$|^⃝$/;
const BOX = /^[□☐❑❒■▢]$/;

/** Ligne d'option : marque éventuelle, puis « (A) », « A) », « A. », « a) », « (a) » ou « a. ». */
function choiceOf(line: Line): { label: ChoiceLabel; mark: ChoiceMark; letter: string } | null {
  const ws = line.words.map((w) => w.t);
  let mark: ChoiceMark = "none";
  if (ws[0] && BUBBLE.test(ws[0])) { mark = "bubble"; ws.shift(); }
  else if (ws[0] && BOX.test(ws[0])) { mark = "box"; ws.shift(); }
  const m = (ws[0] ?? "").match(/^(\()?([A-Ha-h])([.)])$/);
  if (!m || !ws[1]) return null;
  const upper = m[2] === m[2].toUpperCase();
  const label = (m[1] ? (upper ? "(A)" : "(a)") : m[3] === ")" ? (upper ? "A)" : "a)") : (upper ? "A." : "a.")) as ChoiceLabel;
  return { label, mark, letter: m[2].toUpperCase() };
}

const POINTS_AT = /^[[(]\s*\d+(?:[.,]\d+)?\s*(?:points?|pts?|marks?|punkte?|punti|puntos)\.?\s*[\])]/i;

/** Place du barème : à droite de la ligne (marge), dans le fil du texte, ou absent d'une annale à questions numérotées. */
function pointsOf(pages: Page[], questions: number): ExamLayout["points"] | null {
  const places: ("margin" | "inline")[] = [];
  for (const p of pages) for (const l of p.lines) {
    const i = l.words.findIndex((_, k) => POINTS_AT.test(l.words.slice(k, k + 3).map((w) => w.t).join(" ")));
    if (i < 0) continue;
    const w = l.words[i];
    const gap = i > 0 ? w.x0 - l.words[i - 1].x1 : 0;
    places.push(w.x0 > p.width * 0.6 && (i === 0 || gap > p.width * 0.05) ? "margin" : "inline");
  }
  if (!places.length) return questions >= 5 ? "none" : null;
  return majority(places, (x) => x);
}

const ID_FIELDS: [IdKind, RegExp][] = [
  ["firstName", /^(pr[ée]nom|first name|given name|vorname|nome di battesimo)\b/i],
  ["name", /^(nom|name|last name|surname|family name|nachname|cognome|nombre|full name)\b/i],
  ["studentId", /^(num[ée]ro d['’]?[ée]tudiant|n° d['’]?[ée]tudiant|student (?:id|number)|id number|netid|matricule|matrikel(?:nummer)?|candidate number|sciper|id|identifiant)\b/i],
  ["signature", /^(signature|unterschrift|firma)\b/i],
  ["seat", /^(seat|desk(?: number)?|place|platz|posto|table)\b/i],
];

/** Champs à remplir de la garde, avec le libellé même de l'annale (« NetID: », « Numéro d'étudiant : »). */
function idFieldsOf(cover: Page): IdField[] {
  const out: IdField[] = [];
  for (const l of cover.lines) {
    // Un champ : « Libellé : » suivi d'une ligne (sans texte) ou de pointillés, que l'on coupe.
    for (const seg of wordGroups(l, cover.width).flatMap((g) => g.text.split(/(?:[._…]\s*){2,}/))) {
      const m = seg.trim().match(/^([^:]{2,30}?)\s*:$/);
      if (!m) continue;
      const hit = ID_FIELDS.find(([, re]) => re.test(m[1].trim()));
      if (hit && !out.some((f) => f.kind === hit[0])) out.push({ kind: hit[0], label: `${m[1].trim().replace(/\s+/g, " ")}${/^(nom|pr[ée]nom|num|n°)/i.test(m[1].trim()) ? " :" : ":"}` });
    }
  }
  return out;
}

const INSTRUCTIONS_HEAD = /^(instructions|instructions to candidates|consignes|directives|hinweise|istruzioni|instrucciones|rubric|important)\b/i;
const BULLET = /^(?:[•·▪◦–—*-]|\d{1,2}[.)]|[a-z][.)])\s+/;

/**
 * Ce qu'une consigne ne peut pas dire d'un examen généré : un nombre (de questions, de minutes,
 * de points), une partie ou une section, un cahier ou une feuille à part, un ordre de lecture des
 * questions. La garde de Cortex écrit déjà ce que contient l'examen ; ces consignes décrivent
 * l'annale, pas lui.
 */
const ANNALE_ONLY = new RegExp([
  String.raw`\d`,
  String.raw`\b(?:one|two|three|four|five|six|seven|eight|nine|ten|twelve|un|une|deux|trois|quatre|cinq|six|sept|huit|neuf|dix|ein|eine|zwei|drei|vier|fünf|uno|due|tre|dos|tres)\b`,
  String.raw`\b(?:sections?|parts?|parties?|partie|teil|booklets?|cahiers?|livrets?|scantron|answer sheet|feuille de réponses?|bubble sheet|copie double|annexe|appendix|choose|choisir|choisissez|wählen|any)\b`,
].join("|"), "i");

/**
 * Consignes de la garde : les items de la liste qui suit « Instructions » / « Consignes », sans ceux
 * qui ne valent que pour l'annale (ANNALE_ONLY).
 */
function instructionsOf(cover: Page): string[] {
  const at = cover.lines.findIndex((l) => INSTRUCTIONS_HEAD.test(l.text.trim()));
  if (at < 0) return [];
  const out: string[] = [];
  const x0 = cover.lines[at].x0;
  let prev = cover.lines[at];
  for (const l of cover.lines.slice(at + 1)) {
    const t = l.text.trim();
    // La liste s'arrête au premier grand blanc (la suite est la première question, ou un trait).
    if (l.y0 - prev.y1 > lineHeight(prev) * 1.6) break;
    prev = l;
    if (BULLET.test(t)) out.push(t.replace(BULLET, ""));
    else if (out.length && l.x0 > x0 + 4) out[out.length - 1] += ` ${t}`;
    else if (out.length) break;
  }
  return out.filter((t) => !ANNALE_ONLY.test(t) && t.length <= 200).slice(0, 6);
}

const STOPWORDS: [Language, RegExp][] = [
  ["fr", /\b(?:le|la|les|des|est|sont|vous|aucun|une|du|sur|pas|être)\b/gi],
  ["en", /\b(?:the|is|are|you|your|of|and|not|be|must|may|each|do|to|this|until|for|on)\b/gi],
  ["de", /\b(?:der|die|das|ist|sind|sie|nicht|und|ein|eine|keine)\b/gi],
  ["it", /\b(?:il|lo|gli|sono|non|una|della|del|essere)\b/gi],
  ["es", /\b(?:el|los|las|son|usted|una|del|ser|está)\b/gi],
];

/** Langue d'un texte, par ses mots les plus courants ; null si rien n'emporte la majorité. */
export function guessLanguage(text: string): Language | null {
  const scores = STOPWORDS.map(([l, re]) => [l, (text.match(re) ?? []).length] as const).sort((a, b) => b[1] - a[1]);
  return scores[0][1] >= 2 && scores[0][1] > scores[1][1] ? scores[0][0] : null;
}

/** Lignes à remplir (soulignés, pointillés), grands blancs, ou rien de lisible. */
function answerSpaceOf(pages: Page[]): ExamLayout["answerSpace"] | null {
  let rules = 0, gaps = 0;
  for (const p of pages) {
    const body = p.lines.filter((l) => l.y0 > p.height * BAND && l.y1 < p.height * (1 - BAND));
    for (const l of body) if (/^[_.…\s]{20,}$/.test(l.text)) rules++;
    for (let i = 1; i < body.length; i++) if (body[i].y0 - body[i - 1].y1 > 60) gaps++;
  }
  return rules >= 3 ? "lines" : gaps >= 2 ? "blank" : null;
}

/**
 * Options sur deux colonnes : deux options sur une même ligne. Une page dont les QUESTIONS sont
 * sur deux colonnes garde ses options l'une sous l'autre (première capture du QCM américain).
 */
function columnsOf(pages: Page[]): 1 | 2 {
  for (const p of pages) {
    const paired = p.lines.filter((l) => wordGroups(l, p.width).filter((g) => /^\(?[A-Ha-h][.)]\s/.test(`${g.text} `)).length >= 2);
    if (paired.length >= 2) return 2;
  }
  return 1;
}

/** Questions sur deux colonnes : des numéros de question des deux côtés d'une même page. */
function questionColumnsOf(pages: Page[]): 1 | 2 {
  for (const p of pages) {
    const heads = p.lines.filter((l) => numberingOf(l));
    const right = heads.filter((l) => l.x0 > p.width * 0.45).length;
    const left = heads.filter((l) => l.x0 < p.width * 0.3).length;
    if (right >= 2 && left >= 2) return 2;
  }
  return 1;
}

/** Une annale qui annonce le type de chaque question (« single choice », « QCM »…) : Cortex garde ses étiquettes. */
const TYPE_TAG = /\b(single|multiple)[- ]choice\b|\b(single|multiple)[- ]answer\b|\bchoix (unique|multiples?)\b|\b(SCQ|MCQ|QCU|QCM)\b|\bselect all\b|\bplusieurs réponses\b/i;

/** Tableau des points sur la garde : une ligne « Question 1 2 3 … Total ». */
function pointsTableOf(cover: Page): boolean {
  return cover.lines.some((l) => /\b(total|score|note)\b/i.test(l.text) && (l.text.match(/\b\d{1,2}\b/g) ?? []).length >= 3);
}

/**
 * Relevé d'une annale lue : ce qui se voit, rien d'autre. `rasters` : l'image de chaque page
 * (lib/exam-layout-raster), pour ce que le texte ne montre pas (filets, gras, figures) ; sans
 * elle, ces champs restent absents.
 */
export function surveyPages(pages: Page[], fonts: string[], rasters: Raster[] = []): SurveyedLayout {
  const out: SurveyedLayout = {};
  if (!pages.length) return out;
  const cover = pages[0];
  const fam = family(fonts);
  if (fam) out.font = { family: fam, size: size(pages, fam) };
  const running = { head: runningLines(pages, true), foot: runningLines(pages, false) };
  const header = bandSlots(pages, true) ?? linesSlots(running.head, pages);
  if (header) out.header = header;
  const footer = bandSlots(pages, false) ?? linesSlots(running.foot, pages);
  if (footer) out.footer = footer;
  const heads = pages.flatMap((p) => p.lines.filter((l) => l.y0 > p.height * BAND && l.y1 < p.height * (1 - BAND))).map(numberingOf).filter((n): n is Numbering => !!n);
  const numbering = majority(heads, (n) => `${n.prefix}/${n.style}`);
  if (numbering) out.numbering = numbering;
  const choices = pages.flatMap((p) => p.lines.map(choiceOf)).filter((c): c is NonNullable<ReturnType<typeof choiceOf>> => !!c);
  // Il faut au moins une série A, B, C pour parler d'options (une ligne « a) » isolée est une sous-question).
  if (choices.filter((c) => c.letter === "C").length >= 1 && choices.length >= 6) {
    const pick = majority(choices, (c) => `${c.label}/${c.mark}`)!;
    out.choices = { label: pick.label, mark: pick.mark, columns: columnsOf(pages) };
    // Les étiquettes se lisent sur la ligne de la question, pas dans les consignes (« the single best answer »).
    const questionLines = pages.flatMap((p) => p.lines.filter((l) => numberingOf(l)));
    out.questions = { columns: questionColumnsOf(pages), titles: questionLines.some((l) => TYPE_TAG.test(l.text)) };
  }
  const points = pointsOf(pages, heads.length);
  if (points) out.points = points;
  const space = answerSpaceOf(pages);
  if (space) out.answerSpace = space;
  const cov: Partial<ExamLayout["cover"]> = {};
  const ids = idFieldsOf(cover);
  if (ids.length) cov.idFields = ids;
  const instructions = instructionsOf(cover);
  if (instructions.length) {
    cov.instructions = instructions;
    const language = guessLanguage(instructions.join(" "));
    if (language) out.language = language;
  }
  if (pointsTableOf(cover)) cov.pointsTable = true;
  if (Object.keys(cov).length) out.cover = cov;
  Object.assign(out, writtenOf(pages, rasters, running, numbering, out));
  return out;
}

// ─────────────────────────── examen rédigé (28/12/2026) ───────────────────────────

const near = (a: number, b: number) => Math.abs(a - b) < 6;

/** Format du papier, d'après la taille de la première page. */
function paperOf(p: Page): "a4" | "letter" | null {
  if (near(p.width, 612) && near(p.height, 792)) return "letter";
  if (near(p.width, 595) && near(p.height, 842)) return "a4";
  return null;
}

/** Bandes courantes : 15 % du haut ou du bas. Un en-tête ou un pied plus bas que la bande de 9 % (format letter, grand en-tête). */
const RUNNING_BAND = 0.15;

/** Une ligne et sa page. */
type Placed = { page: number; line: Line };

/**
 * Lignes d'en-tête (ou de pied) qui reviennent : même texte, chiffres mis à part, sur au moins deux
 * pages ; avec leur page. Un titre de garde ou d'exercice, lui, ne revient pas.
 */
function runningLines(pages: Page[], top: boolean): Placed[] {
  if (pages.length < 2) return [];
  const key = (l: Line) => l.text.replace(/\d+/g, "#").trim();
  const seen = new Map<string, Set<number>>();
  const cand: Placed[] = [];
  pages.forEach((p, i) => {
    for (const l of p.lines) {
      const inBand = top ? l.y1 <= p.height * RUNNING_BAND : l.y0 >= p.height * (1 - RUNNING_BAND);
      // Un titre d'exercice (« Exercice 2 (20 points) ») revient à chaque page, chiffres mis à part : ce n'est pas un en-tête.
      // Une phrase de consigne répétée en pied de page (« For your convenience, … ») n'est pas un pied : un en-tête est court.
      if (!inBand || numberingOf(l) || l.words.length > 12) continue;
      cand.push({ page: i, line: l });
      if (!seen.has(key(l))) seen.set(key(l), new Set());
      seen.get(key(l))!.add(i);
    }
  });
  return cand.filter((c) => (seen.get(key(c.line))?.size ?? 0) >= 2);
}

/**
 * Cases d'en-tête (ou de pied) des lignes qui reviennent. Le titre du cours une fois au plus : une
 * seconde ligne de texte (les enseignants sous le titre) ne l'imprime pas deux fois.
 */
function linesSlots(lines: Placed[], pages: Page[]): Slots | null {
  const found: Partial<Record<keyof Slots, PageSlot>> = {};
  for (const { page, line } of lines) {
    const width = pages[page].width;
    for (const g of wordGroups(line, width)) {
      const mid = (g.x0 + g.x1) / 2;
      const pos: keyof Slots = mid < width * 0.38 ? "left" : mid > width * 0.62 ? "right" : "center";
      const s = slotOf(g.text);
      if (!s || found[pos] || (s === "course" && Object.values(found).includes("course"))) continue;
      found[pos] = s;
    }
  }
  return Object.keys(found).length ? { left: found.left ?? "none", center: found.center ?? "none", right: found.right ?? "none" } : null;
}

const POINTS_ANY = /[[(]\s*\d+(?:[.,]\d+)?\s*(?:points?|pts?|marks?|punkte?|punti|puntos)\.?\s*[\])]/i;

/** Étiquette de sous-question en tête de ligne : « a) », « (a) », « ii) », « 3.2 ». */
function subqOf(line: Line): { label: SubqLabel; k: string; rest: string } | null {
  const t = line.text;
  let m = t.match(/^\(([a-h])\)\s+(.*)$/);
  if (m) return { label: "(a)", k: m[1], rest: m[2] };
  m = t.match(/^([ivx]{1,4})\)\s+(.*)$/);
  if (m && /^(?:i|ii|iii|iv|v|vi|vii|viii|ix|x)$/.test(m[1])) return { label: "i)", k: m[1], rest: m[2] };
  m = t.match(/^([a-h])\)\s+(.*)$/);
  if (m) return { label: "a)", k: m[1], rest: m[2] };
  m = t.match(/^(\d{1,2})\.(\d{1,2})\s+(?:[-–—]\s+)?(\S.*)$/);
  if (m) return { label: "N.k", k: m[2], rest: m[3] };
  return null;
}

/**
 * Lignes visuelles : les morceaux qu'a coupés pdftotext sur une même ligne de base (« a) » et son
 * texte, une ligne et ses points à droite), recollés de gauche à droite.
 */
function rows(lines: Line[]): Line[] {
  const out: Line[] = [];
  for (const l of [...lines].sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0)) {
    const same = out.find((o) => Math.abs(o.y0 - l.y0) < 2.5 && Math.abs(o.y1 - l.y1) < 2.5);
    if (!same) { out.push({ ...l, words: [...l.words] }); continue; }
    same.words.push(...l.words);
    same.words.sort((a, b) => a.x0 - b.x0);
    Object.assign(same, { x0: Math.min(same.x0, l.x0), x1: Math.max(same.x1, l.x1), text: same.words.map((w) => w.t).join(" ") });
  }
  return out;
}

/** La ligne d'un titre d'exercice (numéro de l'annale), avec ce qui suit le numéro. */
function exerciseHead(l: Line, numbering: Numbering): string | null {
  const word = numbering.prefix ? numbering.prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") : "";
  const re = new RegExp(String.raw`^${word}\s*(?:[0-9]+|[IVX]+)${word ? "" : "[.)]"}\s*(.*)$`, word ? "i" : "");
  return re.exec(l.text)?.[1] ?? null;
}

/** Une ligne qui ouvre un paragraphe d'aide (« Indications : », « Hint: ») : les mots du rendu. */
const HINT_LINE = new RegExp(`^(?:${HINT_WORDS})\\s*:`, "i");

/**
 * Ce qu'un examen rédigé montre de sa forme : papier, garde, filets et gras de l'en-tête et du pied,
 * titres d'exercice (page, concept, filet), sous-questions (étiquette, titre, points), espace de
 * réponse, figures (place, légende), « Indications ». Les champs de l'image (filets, gras,
 * figures) ne se relèvent qu'avec `rasters`.
 */
function writtenOf(pages: Page[], rasters: Raster[], running: { head: Placed[]; foot: Placed[] }, numbering: Numbering | null, seen: SurveyedLayout): SurveyedLayout {
  const out: SurveyedLayout = {};
  if (!pages.some((p) => p.lines.length)) return out;
  const raster = (i: number) => rasters[i] as Raster | undefined;
  const textBoxes = (p: Page) => p.lines.flatMap((l) => l.words);
  // Le corps : sans les lignes d'en-tête ou de pied qui reviennent (`runningLines`, jusqu'à 15 % de la page : plus bas que la bande de 9 % en format letter), ni les numéros de page.
  const repeated = new Set([...running.head, ...running.foot].map((x) => x.line));
  const pageNumber = (p: Page, l: Line) => (l.y1 <= p.height * BAND || l.y0 >= p.height * (1 - BAND)) && /^(?:page|p\.)?\s*\d+(?:\s*(?:\/|of|sur)\s*\d+)?$/i.test(l.text.trim());
  const body = (p: Page) => p.lines.filter((l) => !repeated.has(l) && !pageNumber(p, l));
  const paper = paperOf(pages[0]);

  // Titres d'exercice : la numérotation relevée, en tête de ligne, hors des bandes.
  const heads = numbering ? pages.flatMap((p, i) => body(p).map((l) => ({ page: i, line: l, rest: exerciseHead(l, numbering) })).filter((h): h is { page: number; line: Line; rest: string } => h.rest !== null)) : [];
  const exercise: Partial<ExamLayout["exercise"]> = {};
  if (heads.length >= 2) {
    const perPage = new Map<number, number>();
    for (const h of heads) perPage.set(h.page, (perPage.get(h.page) ?? 0) + 1);
    exercise.newPage = [...perPage.values()].every((n) => n === 1);
  }
  if (heads.length) {
    // Un concept après le numéro : des lettres une fois les points retirés (« Exercice 1 (25 points) » n'en a pas).
    exercise.title = heads.filter((h) => /\p{L}{3,}/u.test(h.rest.replace(POINTS_ANY, ""))).length * 2 > heads.length;
    const r = raster(heads[0].page);
    if (r) {
      const rules = horizontalRules(r, textBoxes(pages[heads[0].page]), pages[0].width * 0.3);
      exercise.rule = heads.slice(0, 3).some((h) => rules.some((x) => x.y > h.line.y1 && x.y - h.line.y1 < 14));
    }
  }

  // Garde : la première page commence par un exercice, sans champ à remplir.
  const firstHead = heads.find((h) => h.page === 0);
  const cover = !(firstHead && firstHead.line.y0 < pages[0].height * 0.4 && !seen.cover?.idFields?.length);
  if (paper || !cover) out.page = { ...(paper ? { paper } : {}), cover };

  // En-tête et pied : filets (sous l'en-tête, au-dessus du pied) et gras, sur l'image des pages qui les portent.
  const band: Partial<ExamLayout["band"]> = {};
  const bodyDensity = (i: number) => {
    const r = raster(i);
    if (!r) return 0;
    const ds = body(pages[i]).filter((l) => l.words.length >= 6).map((l) => inkDensity(r, l));
    return median(ds);
  };
  const ruleNear = (sample: Placed | undefined, below: boolean) => {
    const r = sample && raster(sample.page);
    if (!sample || !r) return null;
    const rules = horizontalRules(r, textBoxes(pages[sample.page]), pages[sample.page].width * 0.5);
    return rules.some((x) => (below ? x.y > sample.line.y1 && x.y - sample.line.y1 < 12 : x.y < sample.line.y0 && sample.line.y0 - x.y < 12));
  };
  const head = running.head.find((x) => x.line.words.length >= 2) ?? running.head[0];
  const foot = running.foot[0];
  const hr = ruleNear(head, true);
  if (hr !== null) band.headRule = hr;
  const fr = ruleNear(foot, false);
  if (fr !== null) band.footRule = fr;
  // Gras : plus d'encre par point que le texte courant de la même page.
  const bolder = (x: Placed | undefined) => {
    const r = x && raster(x.page);
    const d = x ? bodyDensity(x.page) : 0;
    return r && d > 0 ? inkDensity(r, x.line) > d * 1.18 : null;
  };
  const hb = bolder(head);
  if (hb !== null) band.bold = hb;
  const fb = bolder(running.foot.find((x) => /\p{L}{3,}/u.test(x.line.text)));
  if (fb !== null) band.footBold = fb;
  if (Object.keys(band).length) out.band = band;
  if (Object.keys(exercise).length) out.exercise = exercise;

  // Sous-questions : des étiquettes de même style, séparées par du texte (des options de QCM se suivent ligne à ligne).
  const lines = pages.flatMap((p) => rows(body(p)));
  const marks = lines.map((l, i) => ({ i, s: subqOf(l) })).filter((x): x is { i: number; s: NonNullable<ReturnType<typeof subqOf>> } => !!x.s);
  const style = majority(marks.map((m) => m.s), (s) => s.label);
  const ofStyle = style ? marks.filter((m) => m.s.label === style.label) : [];
  const spaced = ofStyle.slice(1).filter((m, k) => m.i - ofStyle[k].i >= 2).length;
  if (style && ofStyle.length >= 3 && spaced * 2 >= ofStyle.length - 1) {
    const withPoints = ofStyle.filter((m) => POINTS_ANY.test(m.s.rest)).length;
    // Un titre : une ligne courte, sans ponctuation de phrase, que suit une autre ligne (l'énoncé).
    const titled = ofStyle.filter((m) => {
      const words = m.s.rest.replace(POINTS_ANY, "").trim().split(/\s+/);
      return words.length <= 7 && !/[.?:;]$/.test(m.s.rest.trim());
    }).length;
    out.subq = { label: style.label, points: withPoints * 2 > ofStyle.length, title: titled * 2 > ofStyle.length };
    // Une suite a) b) c) de sous-questions n'est pas une série d'options de QCM.
    if (seen.choices && style.label !== "N.k" && seen.choices.label.toLowerCase() === style.label) {
      out.choices = undefined;
      out.questions = undefined;
    }
  }

  // Structure : points écrits dans chaque titre d'exercice, sous-questions entre deux titres.
  if (heads.length >= 2) {
    const structure: NonNullable<SurveyedLayout["structure"]> = {};
    const marks = heads.map((h) => headingMark(h.rest));
    if (marks.every((m): m is number => m !== null)) structure.points = marks;
    if (out.subq && style) {
      const placed = pages.flatMap((p, i) => rows(body(p)).map((l) => ({ page: i, l })));
      const before = (a: { page: number; y: number }, b: { page: number; y: number }) => a.page < b.page || (a.page === b.page && a.y <= b.y + 1);
      const counts = heads.map(() => 0);
      for (const x of placed) {
        const s = subqOf(x.l);
        if (!s || s.label !== style.label) continue;
        const k = heads.filter((h) => before({ page: h.page, y: h.line.y0 }, { page: x.page, y: x.l.y0 })).length - 1;
        if (k >= 0) counts[k]++;
      }
      if (counts.every((c) => c > 0)) structure.subqs = counts;
    }
    if (Object.keys(structure).length) out.structure = structure;
  }

  // Indications : un paragraphe d'aide annoncé en tête de ligne.
  if (lines.some((l) => HINT_LINE.test(l.text))) out.hints = true;

  // Figures et filets du corps, sur l'image des pages.
  // Options de QCM : celles qui restent une fois les sous-questions a) b) c) reconnues (plus haut),
  // pas celles du premier passage. Prod, 01/01/2027 : selon la version de poppler, « a) » et son
  // énoncé sont une ligne ou deux ; d'une seule ligne, les a) b) c) passaient d'abord pour des
  // options, la règle lisait ce premier passage, et l'examen rédigé sans ligne retombait sur « lines ».
  const choices = Object.prototype.hasOwnProperty.call(out, "choices") ? out.choices : seen.choices;
  const written = !choices && heads.length >= 2;
  if (rasters.length) {
    let right = 0, center = 0, answerLines = 0, blanks = 0, frames = 0;
    pages.forEach((p, i) => {
      const r = raster(i);
      if (!r) return;
      const edges = p.lines.filter((l) => repeated.has(l));
      const top = Math.max(p.height * BAND, ...edges.filter((l) => l.y1 < p.height / 2).map((l) => l.y1 + 12));
      const bottom = Math.min(p.height * (1 - BAND), ...edges.filter((l) => l.y0 > p.height / 2).map((l) => l.y0 - 12));
      const inBody = (y: number) => y > top && y < bottom;
      const figs = figureBoxes(r, textBoxes(p));
      for (const b of figs) {
        if (!inBody((b.y0 + b.y1) / 2)) continue;
        // À droite : la figure commence après le milieu, et du texte s'arrête avant elle, à sa hauteur.
        const beside = p.lines.some((l) => l.y0 < b.y1 && l.y1 > b.y0 && l.x1 < b.x0 && l.x1 - l.x0 > p.width * 0.25);
        if (b.x0 > p.width * 0.45 && beside) right++; else center++;
      }
      const rules = horizontalRules(r, textBoxes(p), p.width * 0.5).filter((x) => inBody(x.y));
      answerLines += stackedRules(rules, p.lines);
      frames += emptyFrames(rules, p.lines, figs);
      blanks += blankGaps(p, figs);
    });
    const captions = lines.some((l) => /^(?:figure|fig\.|abbildung|abb\.|figura)\s*\d+\s*[:.–—-]/i.test(l.text));
    if (right + center) out.figures = { place: right > center ? "right" : "center", caption: captions };
    // Des lignes où l'on répond : une pile d'au moins trois traits réguliers, sans texte entre eux. Un
    // filet sous un titre, un tableau, l'axe d'une figure n'en sont pas. Elles l'emportent sur les
    // blancs vus dans le texte (un cadre a aussi ses traits : il reste un cadre).
    if (answerLines >= 3 && seen.answerSpace !== "box") out.answerSpace = "lines";
    // Des cadres vides dessinés sous les questions : on répond dedans.
    else if (frames >= 2) out.answerSpace = "box";
    // Aucun trait de réponse ni blanc à remplir (un blanc qu'occupe une figure n'en est pas un) dans
    // un examen rédigé à exercices numérotés : on répond sur une copie à part. Jamais « lines » par défaut.
    else if (written && seen.answerSpace !== "box" && seen.answerSpace !== "lines" && (seen.answerSpace !== "blank" || blanks < 2)) out.answerSpace = "none";
  } else if (written && !seen.answerSpace && out.page?.cover === false) {
    // Sans l'image des pages : un examen rédigé sans garde où le texte ne montre aucune ligne à remplir.
    out.answerSpace = "none";
  }
  return out;
}

/**
 * Nombre de traits qui forment des lignes de réponse : des piles d'au moins trois traits de même
 * étendue, régulièrement espacés (8 à 45 pt), sans ligne de texte entre deux traits voisins.
 */
function stackedRules(rules: { y: number; x0: number; x1: number }[], text: Line[]): number {
  const sorted = [...rules].sort((a, b) => a.y - b.y);
  let total = 0, run = 1;
  const close = () => { if (run >= 3) total += run; run = 1; };
  for (let k = 1; k < sorted.length; k++) {
    const [a, b] = [sorted[k - 1], sorted[k]];
    const dy = b.y - a.y;
    const same = Math.abs(a.x0 - b.x0) < 10 && Math.abs(a.x1 - b.x1) < 10 && dy >= 8 && dy <= 45;
    const between = text.some((l) => (l.y0 + l.y1) / 2 > a.y && (l.y0 + l.y1) / 2 < b.y && l.x1 > a.x0 && l.x0 < a.x1);
    if (same && !between) run++; else close();
  }
  close();
  return total;
}

/**
 * Cadres vides : deux traits de même étendue, plus loin l'un de l'autre qu'une ligne de réponse
 * (45 pt à la moitié de la page), sans texte ni figure dessinée entre eux. Un tableau a du texte
 * entre ses filets.
 */
function emptyFrames(rules: { y: number; x0: number; x1: number }[], text: Line[], figs: { x0: number; x1: number; y0: number; y1: number }[]): number {
  const sorted = [...rules].sort((a, b) => a.y - b.y);
  let n = 0;
  for (let k = 1; k < sorted.length; k++) {
    const [a, b] = [sorted[k - 1], sorted[k]];
    const dy = b.y - a.y;
    if (Math.abs(a.x0 - b.x0) >= 10 || Math.abs(a.x1 - b.x1) >= 10 || dy <= 45 || dy > 420) continue;
    const inside = (y0: number, y1: number, x0: number, x1: number) => (y0 + y1) / 2 > a.y && (y0 + y1) / 2 < b.y && x1 > a.x0 && x0 < a.x1;
    // Une figure dessinée dans le cadre le remplit ; la boîte qui englobe le cadre lui-même, non.
    const within = (f: { y0: number; y1: number }) => f.y0 > a.y + 3 && f.y1 < b.y - 3;
    if (text.some((l) => inside(l.y0, l.y1, l.x0, l.x1)) || figs.some((f) => within(f) && inside(f.y0, f.y1, f.x0, f.x1))) continue;
    n++;
    k++; // le bas de ce cadre n'est pas le haut du suivant
  }
  return n;
}

/** Grands blancs du corps d'une page (plus de 60 pt entre deux lignes) qu'aucune figure n'occupe. */
function blankGaps(p: Page, figs: { y0: number; y1: number }[]): number {
  const body = p.lines.filter((l) => l.y0 > p.height * BAND && l.y1 < p.height * (1 - BAND)).sort((a, b) => a.y0 - b.y0);
  let n = 0;
  for (let i = 1; i < body.length; i++) {
    const [top, bottom] = [body[i - 1].y1, body[i].y0];
    if (bottom - top > 60 && !figs.some((f) => f.y1 > top && f.y0 < bottom)) n++;
  }
  return n;
}
