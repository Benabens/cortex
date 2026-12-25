/**
 * BARÈME IMPRIMÉ D'UNE ANNALE, LU PAR LE CODE (aucun appel modèle).
 *
 * MATH-203 (23/12/2026) : la détection du format (un modèle) annonçait 64 points pour un final de
 * 62 (42 de QCM + 20), une addition jamais recoupée avec l'énoncé. Or l'énoncé écrit ses points :
 * « Question 1 : (5 points) », « Question 13: This question is worth 3 points. », « 1. [2 points] »,
 * « Question 11 (cette question est notée sur 5 points) », « Total: 77 ». Ce module les lit et rend
 * le total quand il est sûr, rien sinon : un total faux est pire qu'aucun total.
 *
 * Le texte est celui de l'ingestion (lib/sources : une page par passage, blancs écrasés, plus aucun
 * saut de ligne) : les en-têtes se cherchent dans le texte à plat, pas en début de ligne. Un en-tête
 * est « Question 3 », « Exercice 2 », « Problem 4 »…, avec sa majuscule (« la question 4 » est un
 * renvoi), numérotés à la suite depuis 1 (un « Question 2 » hors de la suite ne compte pas ; une
 * question 1 de plus n'ouvre une nouvelle suite que derrière une partie écrite, « Partie B », sinon
 * plus aucune somme n'est sûre), ou « 3. [4 points] » (numéro suivi de son barème). Le barème d'un en-tête est celui qui le suit tout de suite, avec son
 * unité (« (5 points) », « (/5) ») : jamais un nombre nu (« Exercice 1. (1) »), un nombre de l'énoncé
 * (« 3 points A, B, C », « on place 4 points distincts »), ni une consigne (« une réponse fausse
 * retire 1 point »). « Total : 4 exercices » n'est pas un total de points.
 *
 * Verdict : un total imprimé unique et une somme des questions égale → ce total ; un total imprimé
 * seul → lui ; une somme seule (toutes les questions notées, au moins deux) → elle. Deux totaux
 * imprimés différents, une somme qui contredit le total imprimé, des questions notées et d'autres
 * pas sans total imprimé, deux familles d'en-têtes notées sans total pour trancher → null.
 */

const AMOUNT = String.raw`(\d{1,3}(?:[.,]\d{1,2})?)`;
const UNIT = String.raw`(?:points?|pts?\.?|marks?|punkte?|pkt\.?|p\.|puntos?|punti|punten)(?![\p{L}])`;
/**
 * Après un barème sans parenthèses, ce qui ouvre l'énoncé plutôt qu'une question : un mot en
 * minuscule (« 3 points distincts ») ou des lettres capitales seules (« 3 points A, B, C »,
 * « 3 points ABC », « 3 points (A, B, C) »). Une sous-question « a) », « A) », « I. » ou un mot à
 * majuscule (« 2 pts Calculer ») suit un vrai barème. Sans drapeau i : la casse compte.
 */
const GEOMETRY_AFTER = /^\s*,?\s*\(?\s*(?:\p{Ll}{2,}|\p{Lu}{1,3}(?![\p{L}).]))/u;
/**
 * Après un total sans unité, un mot en minuscule (« Total : 4 sujets ») ou un nom de question
 * (« 20 QCM », « 4 Aufgaben ») compte des questions, pas des points. Un en-tête de page en
 * capitales (« Total: 77 MATH-203 ») n'annule pas le total.
 */
const COUNTED_AFTER = /^\s*(?:\p{Ll}|(?:QCM|MCQ|Aufgaben?|Fragen?|Ex\.|Exos?|Items?|Tasks?|Ejercicios?|Esercizi|Opgaven?)(?![\p{L}]))/u;
/**
 * « Partie B », « PART II », « Teil 2 » juste avant une question 1 : une nouvelle suite. Titre à
 * majuscule seulement (« voir la partie 2 » dans un énoncé n'en ouvre pas), dans les
 * `PART_REACH` caractères qui précèdent la question 1 (un sous-titre de partie peut suivre).
 */
const PART_HEAD = /(?<![\p{L}])(?:Parties?|PARTIES?|Parts?|PARTS?|Teil|TEIL|Sections?|SECTIONS?|Partes?|PARTES?|Deel|DEEL)\s+(?:[A-Z]|[IVX]{1,4}|\d{1,2})(?![\p{L}\d])/u;
const PART_REACH = 80;

/** En-têtes d'exercice ou de question, par famille (le numéro est le groupe 1). */
const HEAD_FAMILIES: RegExp[] = [
  new RegExp(String.raw`(?<![\p{L}\d])(?:exercices?|exercises?|probl[eè]mes?|problems?|aufgaben?|ejercicios?|esercizi[oi]?|opgaven?|tasks?)\s*(?:n[°o]\.?\s*)?(\d{1,2})(?![\p{L}\d]|[.,]\d)`, "giu"),
  new RegExp(String.raw`(?<![\p{L}\d])(?:questions?|fragen?|preguntas?|domande?|domanda|vragen?|vraag)\s*(?:n[°o]\.?\s*)?(\d{1,2})(?![\p{L}\d]|[.,]\d)`, "giu"),
];
/** Un en-tête s'écrit avec une majuscule : « la question 4 », « voir l'exercice 1 » sont des renvois. */
const isHeading = (m: RegExpExecArray | RegExpMatchArray) => /^\p{Lu}/u.test(m[0]);
/** « 3. [4 points] » : un numéro suivi tout de suite de son barème (examens numérotés sans mot). */
const NUMBERED_MARK = new RegExp(String.raw`(?<![\p{L}\d.,/])(\d{1,2})\s*[.)]\s*[(\[]\s*${AMOUNT}\s*${UNIT}\s*[)\]]`, "giu");

// Le barème qui suit un en-tête (fenêtre `HEAD_WINDOW`), dans l'ordre de préférence.
/**
 * « (5 points) », « [4 pts] », « (/5) », « [/5 pts] » : collé à l'en-tête (« : », « — »). L'unité
 * est obligatoire, sauf derrière « / » : « Exercice 1. (1) » ou « Exercise 2 (12) » (renvoi
 * d'équation) ne sont pas des barèmes.
 */
const BRACKET_MARK = new RegExp(String.raw`^\s*[:.—–-]?\s*[(\[]\s*(?:\/\s*${AMOUNT}\s*(?:${UNIT})?|${AMOUNT}\s*${UNIT})\s*[)\]]`, "iu");
/** « Question 3 — 2 pts », « Question 4 : /7 » ; la forme avec unité passe par `GEOMETRY_AFTER` (groupe 2). */
const BARE_MARK = new RegExp(String.raw`^\s*[:.—–-]?\s*(?:\/\s*${AMOUNT}(?![\d/])|${AMOUNT}\s*${UNIT})`, "iu");
/**
 * « This question is worth 3 points », « (cette question est notée sur 5 points) » : la question
 * (ou l'exercice) est le sujet de la phrase. « Une bonne réponse vaut 1 point » ou « out of 4 marks »
 * dans une consigne ne la notent pas ; « for » non plus (« find the line for 4 points »).
 */
const PHRASE_MARK = new RegExp(String.raw`(?<![\p{L}])(?:questions?|exercices?|exercises?|probl[eè]mes?|problems?|aufgaben?|this|it|cette|celle-ci|ce)(?![\p{L}])[^.?!:]{0,30}?(?:worth|not[ée]e?s?\s+sur|vaut|valant|compte\s+pour|out\s+of)\s+${AMOUNT}\s*${UNIT}`, "iu");
/**
 * « Exercice 4 : Ondes (25 points) », « Exercise 2 — Optics [20 pts] » : un court titre (sans
 * parenthèse, crochet, chiffre ni fin de phrase : une phrase d'énoncé ou une sous-question « Question 1 »
 * n'est pas un titre), puis le barème entre
 * parenthèses AVEC son unité (jamais « (a) », « f(x) », « (1) »).
 */
const TITLE = String.raw`^\s*[:.—–-]?[^()\[\]\n.?!;:…\d]{1,60}?`;
const TITLED_MARK = new RegExp(String.raw`${TITLE}[(\[]\s*${AMOUNT}\s*${UNIT}\s*[)\]]`, "iu");
/** « Exercice 4 – Ondes – 25 points » : le titre, un tiret, le barème sans parenthèses (`GEOMETRY_AFTER` le contrôle). */
const TITLED_DASH_MARK = new RegExp(String.raw`${TITLE}\s[—–]\s*${AMOUNT}\s*${UNIT}`, "iu");

/**
 * Règles du barème qui suit un en-tête, dans l'ordre de préférence. `open` : le barème est écrit
 * sans parenthèses, unité comprise ; il peut alors ouvrir l'énoncé (« 3 points A, B, C »).
 */
const MARK_AFTER_HEAD: { re: RegExp; open: (hit: RegExpExecArray) => boolean }[] = [
  { re: BRACKET_MARK, open: () => false },
  // Groupe 2 = la forme « N unité » (le groupe 1 est « /N »).
  { re: BARE_MARK, open: (hit) => hit[2] !== undefined },
  { re: PHRASE_MARK, open: () => false },
  { re: TITLED_MARK, open: () => false },
  { re: TITLED_DASH_MARK, open: () => true },
];
const HEAD_WINDOW = 80;

/** Le nombre d'une règle qui a trouvé un barème (premier groupe posé). */
const amountOf = (hit: RegExpExecArray) => num(hit[1] ?? hit[2]);

/**
 * LE lecteur du barème d'une question ou d'un exercice (aussi celui de lib/annale-exercises, ligne
 * par ligne) : `rest` = ce qui suit le numéro de l'en-tête (« (5 points) », « (/5) », « : /7 »,
 * « — 2 pts », « This question is worth 3 points », « : Ondes (25 points) »). null : l'en-tête
 * n'écrit pas de barème ; jamais un nombre nu (« (1) »), ni un nombre de l'énoncé (« 3 points A, B, C »,
 * « Géométrie – 3 points A, B, C », « on place 4 points distincts »).
 */
export function headingMark(rest: string): number | null {
  for (const { re, open } of MARK_AFTER_HEAD) {
    const hit = re.exec(rest);
    if (!hit) continue;
    // Un barème sans parenthèses suivi de l'énoncé (« 3 points A, B, C ») n'en est pas un ; un
    // barème qui finit sa phrase (« 2 pts. calculer ») n'ouvre pas l'énoncé.
    if (open(hit) && !hit[0].endsWith(".") && GEOMETRY_AFTER.test(rest.slice(hit[0].length))) continue;
    if (plausibleMark(amountOf(hit))) return amountOf(hit);
  }
  return null;
}

/** Une ligne qui n'est QU'un barème, unité comprise (« (25 points) », « [/25] », « 25 marks ») : celui de l'en-tête au-dessus. */
const MARK_ONLY_LINE = new RegExp(String.raw`^\s*[(\[]?\s*(?:${AMOUNT}\s*${UNIT}|\/\s*${AMOUNT})\s*[)\]]?\s*$`, "iu");
export function bareMark(line: string): number | null {
  const m = MARK_ONLY_LINE.exec(line);
  return m && plausibleMark(amountOf(m)) ? amountOf(m) : null;
}

/**
 * « Total : 62 points », « TOTAL /10 », « Total: 77 ». Sans unité, « Total : 4 exercices » compte
 * des exercices : les noms comptés ici, et `COUNTED_AFTER`, l'excluent (groupe 2 = l'unité).
 */
const TOTAL_LINE = new RegExp(String.raw`(?<![\p{L}-])total\s*(?:des\s+points|points|général)?\s*[:=]?\s*(?:\/\s*)?${AMOUNT}(?:(\s*${UNIT})|(?!\s*(?:questions?|pages?|exerci[cs]es?|probl[eè]mes?|problems?|sujets?|parties|parts|min\b|minutes|heures?|hours?|h\b|%|\/|[.,]\d|\d)))`, "giu");
/** Totaux imprimés : `TOTAL_LINE`, « 62 points au total », « total de 62 points ». */
const PRINTED_TOTALS: RegExp[] = [
  TOTAL_LINE,
  new RegExp(String.raw`${AMOUNT}\s*${UNIT}\s+(?:au\s+total|in\s+total|en\s+tout)`, "giu"),
  new RegExp(String.raw`(?:total\s+(?:de|of)|sur\s+un\s+total\s+de|out\s+of\s+a\s+total\s+of)\s+${AMOUNT}\s*${UNIT}`, "giu"),
];

const num = (s: string) => Number(s.replace(",", "."));
/** Un barème plausible pour une question, un total plausible pour une épreuve. */
const plausibleMark = (v: number) => v > 0 && v <= 200;
const plausibleTotal = (v: number) => v > 0 && v <= 10_000;

export type PrintedScale = {
  /** Le total sûr, ou null (rien de lisible, ou désaccord). */
  total: number | null;
  /** Le total que l'épreuve imprime, s'il est unique. */
  printed: number | null;
  /** La somme des barèmes par question, quand toutes les questions d'une famille sont notées. */
  sum: number | null;
  /** Questions dont le barème a été lu. */
  marks: number;
};

/** `broken` : la numérotation repart à 1 sans partie écrite pour l'expliquer (renvoi ou partie non lue). */
type Family = { heads: number; marked: number[]; broken: boolean };

/** Entre la fin d'un en-tête numéroté et le « 1 » suivant, une partie est-elle annoncée ? */
const restartsInPart = (text: string, from: number, to: number) => PART_HEAD.test(text.slice(Math.max(from, to - PART_REACH), to));

/**
 * Une question 1 de plus après une suite : une nouvelle suite derrière une partie écrite (« part »),
 * sinon un renvoi ou une partie illisible (« broken » : plus aucune somme n'est sûre).
 */
function restartOf(text: string, prevEnd: number, at: number): "part" | "broken" {
  return restartsInPart(text, prevEnd, at) ? "part" : "broken";
}

/**
 * En-têtes d'une famille numérotés à la suite, avec le barème qui les suit. La fenêtre s'arrête à
 * l'en-tête suivant : une question sans barème ne prend jamais celui de la suivante.
 */
function wordFamily(text: string, re: RegExp): Family {
  const out: Family = { heads: 0, marked: [], broken: false };
  let last = 0;
  let prevEnd = 0;
  const all = [...text.matchAll(re)];
  for (const [k, m] of all.entries()) {
    if (!isHeading(m)) continue;
    const n = Number(m[1]);
    // « Partie B Question 1 » : une nouvelle suite, additionnée.
    if (n === 1 && last > 0) {
      if (restartOf(text, prevEnd, m.index!) === "part") last = 0;
      else { out.broken = true; continue; }
    }
    if (n !== last + 1) continue;
    prevEnd = m.index! + m[0].length;
    last = n;
    out.heads++;
    const from = m.index! + m[0].length;
    const next = all.slice(k + 1).find(isHeading)?.index ?? Infinity;
    const after = text.slice(from, Math.min(from + HEAD_WINDOW, next));
    const mark = headingMark(after);
    if (mark !== null) out.marked.push(mark);
  }
  return out;
}

/** « 1. [2 points] … 20. [5 points] » : complet seulement sans trou dans la numérotation. */
function numberedFamily(text: string): Family {
  const seen = new Set<number>();
  const order: number[] = [];
  let last = 0;
  let missing = 0;
  let broken = false;
  let prevEnd = 0;
  for (const m of text.matchAll(NUMBERED_MARK)) {
    const n = Number(m[1]);
    const v = num(m[2]);
    if (!plausibleMark(v)) continue;
    if (n === 1 && last > 0) {
      // Comme wordFamily : une nouvelle suite seulement derrière une partie écrite.
      if (restartOf(text, prevEnd, m.index!) === "broken") { broken = true; continue; }
      missing += Math.max(0, ...seen) - last;
      last = 0;
      seen.clear();
    }
    if (n === last + 1) { last = n; order.push(v); prevEnd = m.index! + m[0].length; }
    seen.add(n);
  }
  // Un numéro noté hors de la suite (« 1., 2., 4. ») : une question au moins n'a pas de barème lisible.
  missing += Math.max(0, ...seen) - last;
  return { heads: order.length + missing, marked: order, broken };
}

function printedTotals(text: string): number[] {
  const out = new Set<number>();
  for (const re of PRINTED_TOTALS) for (const m of text.matchAll(re)) {
    if (re === TOTAL_LINE && m[2] === undefined && COUNTED_AFTER.test(text.slice(m.index! + m[0].length))) continue;
    const v = num(m[1]);
    if (plausibleTotal(v)) out.add(v);
  }
  return [...out];
}

/** Le barème que le texte d'UNE épreuve écrit (cf. en-tête). */
export function readPrintedScale(text: string): PrintedScale {
  const flat = text.replace(/\s+/g, " ");
  const totals = printedTotals(flat);
  const printed = totals.length === 1 ? totals[0] : null;
  const families = [...HEAD_FAMILIES.map((re) => wordFamily(flat, re)), numberedFamily(flat)]
    .filter((f) => f.heads >= 2 && f.marked.length > 0);
  const complete = families.filter((f) => !f.broken && f.marked.length === f.heads);
  const sums = complete.map((f) => round(f.marked.reduce((s, p) => s + p, 0)));
  const partial = families.length > complete.length;
  const marks = families.reduce((s, f) => s + f.marked.length, 0);
  const sum = !partial && sums.length === 1 ? sums[0] : null;

  if (totals.length > 1) return { total: null, printed: null, sum, marks };
  if (printed !== null) {
    // Le total imprimé l'emporte, s'il ne contredit pas une somme complète : avec deux familles
    // notées (questions DANS des exercices, ou QCM puis exercices), il doit être l'une des sommes.
    if (!sums.length) return { total: printed, printed, sum: null, marks };
    const all = round(sums.reduce((s, x) => s + x, 0));
    const agrees = sums.length === 1 ? sums[0] === printed : sums.includes(printed) || all === printed;
    return { total: agrees ? printed : null, printed, sum: sums.length === 1 ? sums[0] : agrees ? printed : null, marks };
  }
  return { total: sum, printed: null, sum, marks };
}

/** L'épreuve écrit-elle quelque chose de son barème (un total imprimé, une question notée) ? */
export function saysScale(text: string): boolean {
  return readPrintedScale(text).marks > 0 || printedTotals(text.replace(/\s+/g, " ")).length > 0;
}

const round = (v: number) => Math.round(v * 100) / 100;
