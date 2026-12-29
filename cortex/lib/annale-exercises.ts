/**
 * ANNALES LUES EXERCICE PAR EXERCICE pour la carte d'examen (lib/program, analyse résumée).
 *
 * Avant (23/12/2026) : 16 000 caractères d'annales remplis dans l'ordre des sources, corrigés
 * compris. Un long corrigé passé avant son énoncé mangeait le budget : la fin de l'épreuve (son
 * dernier exercice, 25 points sur 100) et les épreuves suivantes n'étaient jamais lues, et le
 * modèle donnait à leur notion le petit poids d'une notion « pas encore tombée ».
 *
 * Désormais : chaque épreuve a sa part du budget, chaque exercice d'une épreuve a sa part de
 * celle-ci (son en-tête et son début d'abord), sous un repère `[A1-E4 · 25 pts]`. Le modèle rend,
 * pour chaque notion, les repères des exercices qu'elle couvre ; le POIDS se calcule ici, sans
 * modèle : barème lu dans l'énoncé (parts égales sans barème), part égale par épreuve, et les
 * épreuves du genre de l'examen préparé (lib/exam-format `examGenreOf` : déclaré, sinon un final
 * dès que le cours en a) pèsent plus.
 * Module pur : aucune base, aucun modèle.
 */

import { bareMark, headingMark } from "@/lib/exam-scale";
import type { AnnalesGenre } from "@/lib/exam-format";

/** Séparateur des fenêtres de `spreadSample`. */
const GAP = " […] ";

/**
 * `n` caractères au plus, pris sur TOUT le texte (quatre fenêtres réparties), pas seulement son
 * début : le début d'une séance, c'est sa page de titre et la présentation des enseignants (job 13
 * de HUM-285, 13/11 : notions des diapos d'introduction, séances de Leroy absentes).
 */
export function spreadSample(text: string, n: number, windows = 4): string {
  if (text.length <= n) return text;
  const w = Math.floor((n - (windows - 1) * GAP.length) / windows);
  if (w < 20) return text.slice(0, Math.max(0, n)).trim();
  const parts: string[] = [];
  for (let k = 0; k < windows; k++) {
    const at = Math.floor(((text.length - w) * k) / Math.max(1, windows - 1));
    parts.push(text.slice(at, at + w).trim());
  }
  return parts.join(GAP);
}

/** Genre d'une épreuve : le même que celui de l'examen préparé (lib/exam-format). */
export type AnnaleKind = AnnalesGenre;

/** Genre d'une épreuve d'après le type de sa source (`sources.type`). */
export const annaleKind = (type: string | null | undefined): AnnaleKind => (type === "midterm" ? "midterm" : "final");

/** Repère d'un exercice dans le prompt : « A2-E4 » = 2e épreuve, 4e exercice. */
export const exerciseMark = (annale: number, exercise: number) => `A${annale}-E${exercise}`;

/** Le repère que cite le modèle, tel qu'il l'a recopié (« [A2-E4 · 25 pts] », « A2-E4 ») ; null sinon. */
export function parseMark(x: unknown): string | null {
  const m = /A(\d{1,3})-E(\d{1,3})/.exec(String(x ?? ""));
  return m ? exerciseMark(Number(m[1]), Number(m[2])) : null;
}

export type AnnaleExercise = { n: number; points: number | null; text: string };

/**
 * Lignes d'en-tête d'exercice, par famille, de la plus grosse unité à la plus fine. Un numéro de section peut
 * précéder le titre : « 1 Exercice 1 (25 points) », tel que unpdf lit un \section{Exercice 1} de LaTeX
 * (PHYS-114, partiel 2026 : aucun exercice reconnu, pdftotext en trouvait 3). Après un tel numéro, le mot du
 * titre prend une majuscule : « 2 exercices 2 au choix » est une phrase de consignes.
 */
const LEAD = String.raw`^[\s#*>•\-–—|]*(?<sec>\d{1,2}(?:\.\d{1,2})*[.)]?\s+)?`;
const NUM = String.raw`\s*(?:n[°o]\.?\s*)?(?<num>\d{1,2}|[IVX]{1,5})(?![\p{L}\d])`;
const FAMILIES: RegExp[] = [
  new RegExp(`${LEAD}(?<kw>exercices?|exercises?|exos?|probl[eè]mes?|problems?|aufgaben?|ejercicios?|esercizi[oi]?|opgaven?|opdracht(?:en)?|tasks?)${NUM}`, "iu"),
  new RegExp(`${LEAD}(?<kw>questions?|fragen?|preguntas?|domande?|domanda|vragen?|vraag)${NUM}`, "iu"),
  // Question numérotée sans mot-clé, barème entre crochets ou parenthèses juste après : « 16. [5 points] Consider… »
  // (final retranscrit de MATH-203, 27/12/2026 : aucun exercice reconnu, l'épreuve lue d'un bloc). Le barème
  // est exigé : une énumération « 1. Montrer… 2. En déduire… » n'est pas une suite d'exercices.
  new RegExp(String.raw`^[\s#*>•\-–—|]*(?<num>\d{1,2})[.)]\s*(?=[(\[]\s*\d{1,3}(?:[.,]\d{1,2})?\s*(?:points?|pts?|marks?|punkte?|pkt|puntos?|punti|punten)\.?\s*[)\]])`, "iu"),
];

/** Mots d'un tableau de barème (« Total », « points »…), sans énoncé. */
const SCORE_WORDS = /(?<!\p{L})(?:total|totaux|summe|gesamt|points?|pts?|punkte?|marks?|bar[eè]me|notes?|score)(?!\p{L})/giu;
/** Ce qu'une ligne de tableau garde après son titre : un barème, au plus. */
const isScoreRow = (segment: string) =>
  segment.replace(/^[\s#*>•\-–—|\d.)]*\p{L}+\.?\s*(?:n[°o]\.?\s*)?(?:\d{1,2}|[IVX]{1,5})/u, "").replace(SCORE_WORDS, "").replace(/[^\p{L}]+/gu, "").length < 3;

/**
 * Combien de titres de tête forment un TABLEAU DE BARÈME de page de garde (« Exercice 1 /25 », « Exercice 2 /25 »,
 * « Total /100 », un par ligne) et non des exercices : ceux avant la première relance à 1, quand aucun n'a
 * d'énoncé (rien qu'un barème entre lui et le suivant). 0 sinon. Recollé sur une ligne, ce tableau ne coupait rien ;
 * en lignes, il donnait des exercices fantômes (barème sans énoncé) et faisait de l'épreuve sa « partie B ».
 * Partagé par les deux découpeurs (ici et lib/method/exercises).
 */
export function scoreTableLength(heads: { n: number; text: string }[]): number {
  const restart = heads.findIndex((h, k) => k > 0 && h.n === 1);
  return restart > 0 && heads.slice(0, restart).every((h) => isScoreRow(h.text)) ? restart : 0;
}

const ROMAN: Record<string, number> = { I: 1, V: 5, X: 10 };
function numberOf(s: string): number {
  if (/^\d+$/.test(s)) return Number(s);
  const r = s.toUpperCase();
  let n = 0;
  for (let k = 0; k < r.length; k++) {
    const v = ROMAN[r[k]] ?? 0;
    n += v < (ROMAN[r[k + 1]] ?? 0) ? -v : v;
  }
  return n;
}

/**
 * Les exercices d'un énoncé, d'après ses en-têtes numérotés en début de ligne (« Exercice 4 »,
 * « Problem II », « Aufgabe 3 », « Question 2 »), numérotés à la suite (1, 2, 3… : une mention
 * « voir l'exercice 2 » plus loin ne coupe rien ; une numérotation qui repart à 1, une partie B,
 * ouvre une nouvelle série). La famille la plus grosse qui donne au moins deux exercices
 * l'emporte : des « Question 1, 2 » DANS chaque « Exercice » ne le découpent pas.
 * Rien de reconnu : [] (l'épreuve se lit alors d'un bloc). La page de garde avant le 1er exercice
 * est laissée de côté (consignes, barème global).
 */
export function splitExercises(text: string): AnnaleExercise[] {
  const lines = text.split("\n");
  for (const re of FAMILIES) {
    const heads: { line: number; n: number; rest: string }[] = [];
    for (let i = 0; i < lines.length; i++) {
      const m = re.exec(lines[i]);
      if (!m?.groups || (m.groups.sec && !/^\p{Lu}/u.test(m.groups.kw))) continue;
      const n = numberOf(m.groups.num);
      const last = heads[heads.length - 1]?.n;
      // Relance à 1 (partie B) : après une suite d'au moins deux titres, jamais juste après un titre n° 1.
      if (last === undefined ? n >= 1 && n <= 2 : n === last + 1 || (n === 1 && heads.length >= 2 && last !== 1)) heads.push({ line: i, n, rest: lines[i].slice(m.index + m[0].length) });
    }
    const bodyOf = (k: number) => lines.slice(heads[k].line, heads[k + 1]?.line ?? lines.length).join("\n").trim();
    heads.splice(0, scoreTableLength(heads.map((h, k) => ({ n: h.n, text: bodyOf(k) }))));
    if (heads.length < 2) continue;
    return heads.map((h, k) => {
      const body = bodyOf(k);
      // Le barème qui suit l'en-tête sur sa ligne, ou SEUL sur la ligne suivante (« (25 points) »),
      // lu par le lecteur unique de lib/exam-scale ; jamais celui d'une sous-question ni un nombre
      // de l'énoncé (« 4 points distincts »).
      return { n: h.n, points: headingMark(h.rest) ?? bareMark(lines[h.line + 1] ?? ""), text: body };
    });
  }
  return [];
}

/**
 * `budget` caractères partagés entre des textes de longueurs `lengths` : chacun reçoit une part
 * égale, un texte plus court que sa part rend le reste aux autres.
 */
export function fairBudgets(lengths: number[], budget: number): number[] {
  const out = new Array<number>(lengths.length).fill(0);
  const order = lengths.map((len, i) => ({ i, len })).sort((x, y) => x.len - y.len);
  let left = Math.max(0, budget);
  order.forEach(({ i, len }, k) => {
    const share = Math.floor(left / (order.length - k));
    out[i] = Math.min(len, share);
    left -= out[i];
  });
  return out;
}

/** Les textes ramenés à leur part de `budget` (`fairBudgets`), chacun échantillonné sur toute sa longueur. */
export function fairSamples(texts: string[], budget: number): string[] {
  const parts = fairBudgets(texts.map((t) => t.length), budget);
  return texts.map((t, i) => spreadSample(t, parts[i]));
}

/** `title` : le nom lisible de l'épreuve, pour dire à l'étudiant laquelle est lue d'un bloc ou quel exercice n'a pas de notion. */
export type AnnaleForWeights = { id: string; kind: AnnaleKind; title?: string; exercises: { id: string; points: number | null }[] };

/** Un repère d'exercice (« A2-E3 ») dit à l'étudiant : « Final 2024 #3 » ; le repère tel quel si l'épreuve est inconnue. */
export function exerciseName(mark: string, annales: AnnaleForWeights[]): string {
  const m = /^A(\d+)-E(\d+)$/.exec(mark);
  const a = m ? annales.find((x) => x.id === `A${m[1]}`) : undefined;
  return a?.title && m ? `${a.title} #${m[2]}` : mark;
}

/**
 * Part (en %) de chaque exercice dans l'examen préparé. Chaque épreuve a une part égale de son
 * genre ; quand le cours a des finals ET des partiels, ceux du genre préparé (`prepared`) en
 * prennent les trois quarts. Dans une épreuve : le barème donné, un exercice sans barème valant la
 * moyenne des autres (parts égales s'il n'y en a aucun).
 */
export function exerciseShares(annales: AnnaleForWeights[], prepared: AnnaleKind): Map<string, number> {
  const out = new Map<string, number>();
  const withExos = annales.filter((a) => a.exercises.length);
  const kinds = new Set(withExos.map((a) => a.kind));
  const poolOf = (k: AnnaleKind) => (kinds.size < 2 ? 1 : k === prepared ? 0.75 : 0.25);
  for (const a of withExos) {
    const sameKind = withExos.filter((b) => b.kind === a.kind).length;
    const examShare = (100 * poolOf(a.kind)) / sameKind;
    const known = a.exercises.map((e) => e.points).filter((p): p is number => p != null && p > 0);
    const mean = known.length ? known.reduce((s, p) => s + p, 0) / known.length : 1;
    const pts = a.exercises.map((e) => (e.points != null && e.points > 0 ? e.points : mean));
    const sum = pts.reduce((s, p) => s + p, 0);
    a.exercises.forEach((e, k) => out.set(e.id, (examShare * pts[k]) / sum));
  }
  return out;
}

/** Poids rendu à une notion qu'aucun exercice d'annale ne porte (au programme, pas encore tombée)… */
export const UNSEEN_WEIGHT_MAX = 3;
/** … et à toutes ces notions ensemble : les annales gardent l'essentiel du poids. */
export const UNSEEN_TOTAL_MAX = 20;
/**
 * … et jamais moins que ceci : une notion au programme que le modèle dit à 0 (thème de la dernière
 * série, jamais tombé) ne disparaît pas des priorités. Ramené avec les autres sous UNSEEN_TOTAL_MAX.
 */
export const UNSEEN_WEIGHT_MIN = 0.5;
/** Plus petit poids affiché (au dixième) : même ramenée sous le plafond d'ensemble, une notion n'arrive jamais à 0. */
const SHOWN_MIN = 0.1;

export type TopicWeights = { weights: { weight: number; count: number }[]; uncited: string[] };

/**
 * Poids (%) et nombre d'exercices de chaque notion, d'après les repères d'exercice que le modèle
 * lui a rattachés. Un exercice rattaché à plusieurs notions partage sa part entre elles ; une
 * notion sans exercice garde le poids du modèle, plafonné (UNSEEN_WEIGHT_MAX chacune,
 * UNSEEN_TOTAL_MAX ensemble) ; les notions tombées se partagent le reste, à proportion de leurs
 * exercices. `uncited` : les repères qu'aucune notion ne cite (leur part revient aux autres, à
 * signaler). null quand aucun repère connu n'est cité (réponse sans repères, annales sans
 * exercices reconnus) : le poids du modèle reste.
 */
export function topicWeights(topics: { exercises?: unknown; modelWeight: number }[], shares: Map<string, number>): TopicWeights | null {
  const ids = topics.map((t) => [...new Set((Array.isArray(t.exercises) ? t.exercises : []).map(parseMark).filter((x): x is string => !!x && shares.has(x)))]);
  if (!ids.some((l) => l.length)) return null;
  const citedBy = new Map<string, number>();
  for (const l of ids) for (const x of l) citedBy.set(x, (citedBy.get(x) ?? 0) + 1);
  const modelSum = topics.reduce((s, t) => s + Math.max(0, t.modelWeight || 0), 0) || 1;
  const raw = ids.map((l) => l.reduce((s, x) => s + shares.get(x)! / citedBy.get(x)!, 0));
  const balanced = balanceWeights(topics.map((t, k) => (ids[k].length ? { fallen: raw[k] } : { unseen: (100 * Math.max(0, t.modelWeight || 0)) / modelSum })));
  return {
    weights: balanced.map((weight, k) => ({ weight, count: ids[k].length })),
    uncited: [...shares.keys()].filter((x) => !citedBy.has(x)),
  };
}

/**
 * Part de l'examen (en %) que doivent porter les exercices découpés ET rattachés à une notion pour que les
 * poids se calculent ; en dessous, le modèle garde les siens (`annaleTopicWeights`).
 */
export const MIN_CITED_SHARE = 50;

export type AnnaleWeightsVerdict = {
  /** Poids calculés ; null : trop peu d'exercices découpés et cités, les poids du modèle restent. */
  weights: TopicWeights | null;
  /** Part de l'examen (%) portée par des exercices découpés et rattachés à au moins une notion. */
  citedShare: number;
  /** Les épreuves sans exercice reconnu (« A2 ») : lues d'un bloc, leur part ne va à aucune notion. */
  blocks: string[];
};

/**
 * Poids des notions d'après les annales, avec deux garde-fous (PHYS-114, 26/12/2026 : chaque épreuve lue d'un
 * bloc, rangé sous sa première notion, donnait 50 à 77 % à une seule notion) :
 * - une épreuve sans exercice reconnu (un seul bloc) ne donne sa part à aucune notion : les poids se
 *   calculent sur les épreuves découpées (`exerciseShares`), une notion qui ne cite qu'un bloc est « pas
 *   encore tombée » ;
 * - quand les exercices découpés et cités portent moins de MIN_CITED_SHARE % de l'examen, aucun poids n'est
 *   calculé (`weights: null`) : concentrer tout le poids sur les quelques notions citées serait pire que
 *   l'estimation du modèle, qui a lu toutes les épreuves. À signaler dans l'étape du job.
 */
export function annaleTopicWeights(topics: { exercises?: unknown; modelWeight: number }[], annales: AnnaleForWeights[], prepared: AnnaleKind): AnnaleWeightsVerdict {
  const blocks = annales.filter((a) => a.exercises.length === 1).map((a) => a.id);
  const split = annales.filter((a) => a.exercises.length > 1);
  const all = exerciseShares(annales, prepared);
  const splitIds = new Set(split.flatMap((a) => a.exercises.map((e) => e.id)));
  const cited = new Set(topics.flatMap((t) => (Array.isArray(t.exercises) ? t.exercises : []).map(parseMark).filter((x): x is string => !!x && splitIds.has(x))));
  const citedShare = [...cited].reduce((s, x) => s + (all.get(x) ?? 0), 0);
  if (citedShare < MIN_CITED_SHARE) return { weights: null, citedShare, blocks };
  return { weights: topicWeights(topics, exerciseShares(split, prepared)), citedShare, blocks };
}

/**
 * Poids finals (%, au dixième) : chaque notion jamais tombée garde le sien, borné
 * (UNSEEN_WEIGHT_MIN à UNSEEN_WEIGHT_MAX chacune, UNSEEN_TOTAL_MAX ensemble) ; les notions tombées
 * se partagent le reste à proportion de `fallen`. Sans notion tombée, les poids donnés (chacun au
 * moins UNSEEN_WEIGHT_MIN) sont seulement ramenés à 100.
 */
export function balanceWeights(rows: ({ fallen: number } | { unseen: number })[]): number[] {
  const round = (w: number) => Math.round(w * 10) / 10;
  const unseen = (r: { fallen: number } | { unseen: number }) => ("unseen" in r ? Math.max(UNSEEN_WEIGHT_MIN, r.unseen || 0) : 0);
  const fallenSum = rows.reduce((s, r) => s + ("fallen" in r ? Math.max(0, r.fallen) : 0), 0);
  if (!(fallenSum > 0)) {
    const sum = rows.reduce((s, r) => s + unseen(r), 0) || 1;
    return rows.map((r) => ("unseen" in r ? Math.max(SHOWN_MIN, round(unseen(r) * 100 / sum)) : 0));
  }
  const capped = rows.map((r) => ("unseen" in r ? Math.min(UNSEEN_WEIGHT_MAX, unseen(r)) : 0));
  const cappedSum = capped.reduce((s, w) => s + w, 0);
  const scale = cappedSum > UNSEEN_TOTAL_MAX ? UNSEEN_TOTAL_MAX / cappedSum : 1;
  const rest = 100 - cappedSum * scale;
  return rows.map((r, k) => ("fallen" in r ? round((Math.max(0, r.fallen) / fallenSum) * rest) : Math.max(SHOWN_MIN, round(capped[k] * scale))));
}
