import type { ExamLayout } from "@/lib/exam-layout";
import { citesFigure, relabelSubquestions } from "@/lib/subq-numbers";
import { subqLists } from "@/lib/subq-lists";
import { questionsOutOfTitles, TEX_ARG } from "@/lib/subq-titles";

/**
 * LE CORPS D'UN EXERCICE ÉCRIT selon la mise en page de l'annale (lib/exam-layout) : ce que les
 * macros seules ne peuvent pas faire, au rendu, sans toucher au contenu enregistré ni au modèle.
 *  - étiquettes des sous-questions (« 3.2 » → « b) »), renvois compris (lib/subq-numbers) ;
 *  - titres de sous-question que l'annale n'imprime pas : une question écrite à leur place est
 *    gardée dans le texte (lib/subq-titles) ;
 *  - légendes : sans légende dans l'annale, « Figure n : … » disparaît, sauf si l'exercice y
 *    renvoie (« voir Figure 2 ») : il reste alors « Figure 2 », pour que le renvoi ait sa cible ;
 *  - figure à droite : la figure centrée et le paragraphe qui la précède (ou la suit) côte à côte ;
 *  - « Indications : » en gras en tête de son paragraphe.
 * Le défaut (NEUTRAL_LAYOUT) ne change rien, à l'octet près. Pur : tests/exam-layout-derniere.
 */
export function layoutExercise(layout: ExamLayout, statement: string, solution: string, n: number): { statement: string; solution: string } {
  let { statement: st, solution: so } = relabelSubquestions(statement, solution, n, layout.subq.label);
  if (!layout.subq.title) st = questionsOutOfTitles(st);
  [st, so] = [subqLists(st, layout.subq), subqLists(so, layout.subq)];
  if (!layout.figures.caption) [st, so] = withoutCaptions(st, so);
  if (layout.figures.place === "right") st = figuresRight(st, !layout.subq.title);
  if (layout.hints) st = hintsTex(st);
  return { statement: st, solution: so };
}

/** Indice de l'accolade fermante qui répond à l'ouvrante en `open`, ou -1. */
function closing(t: string, open: number): number {
  let depth = 0;
  for (let i = open; i < t.length; i++) {
    if (t[i] === "\\") { i++; continue; }
    if (t[i] === "{") depth++;
    else if (t[i] === "}" && --depth === 0) return i;
  }
  return -1;
}

/** Légendes `\figcaption{…}` d'un texte : position, texte entier, contenu. */
function captions(t: string): { at: number; end: number; inner: string }[] {
  const out: { at: number; end: number; inner: string }[] = [];
  for (const m of t.matchAll(/\\figcaption\s*\{/g)) {
    const open = m.index! + m[0].length - 1;
    const end = closing(t, open);
    if (end > 0) out.push({ at: m.index!, end: end + 1, inner: t.slice(open + 1, end) });
  }
  return out;
}

const CAPTION_NUMBER = /^\s*(?:\\text(?:bf|it)\{|\\emph\{)?\s*((?:figure|fig\.|figura|abbildung|abb\.|figuur)\s*~?\s*(\d+))/i;

/** Sans légende : chaque `\figcaption{Figure n : …}` retiré, ou réduit à « Figure n » si l'exercice y renvoie. */
function withoutCaptions(statement: string, solution: string): [string, string] {
  const strip = (t: string, other: string) => {
    let out = t;
    for (const c of captions(t).reverse()) {
      const m = CAPTION_NUMBER.exec(c.inner);
      const whole = t.slice(c.at, c.end);
      const cited = m && citesFigure(`${t}\n${other}`, Number(m[2]), whole);
      out = out.slice(0, c.at) + (cited ? String.raw`\figcaption{${m![1]}}` : "") + out.slice(c.end);
    }
    return out;
  };
  return [strip(statement, solution), strip(solution, statement)];
}

/**
 * Une figure centrée : `\begin{center}` qui ne contient QUE une `tikzpicture` (le contrat du modèle)
 * ou un `\includegraphics`, et au plus sa légende `\figcaption{…}` juste derrière (le modèle l'écrit
 * souvent dans le center). Lu par appariement, jamais par une expression paresseuse : l'ancienne
 * (`\end{tikzpicture}\s*\end{center}`) courait, quand la légende était dans le center, jusqu'à la
 * figure SUIVANTE, et tout l'énoncé entre les deux partait dans la boîte (PHYS-114, 01/01/2027).
 * Tout autre center (deux dessins, un tableau…) n'est pas une figure : il reste tel quel. Les figures
 * verrouillées (`\examinode`, `\examstates`) se centrent elles-mêmes : elles restent.
 */
type Figure = { at: number; end: number; drawing: string; caption: string };

/** Fin (exclue) de l'environnement `env` ouvert en `from` (juste après son `\begin{env}`), imbrications comprises ; -1 sinon. */
function envEnd(t: string, env: string, from: number): number {
  const re = new RegExp(String.raw`\\(begin|end)\{${env}\}`, "g");
  re.lastIndex = from;
  let depth = 1;
  for (let m = re.exec(t); m; m = re.exec(t)) if ((m[1] === "begin" ? ++depth : --depth) === 0) return m.index + m[0].length;
  return -1;
}

function figures(t: string): Figure[] {
  const out: Figure[] = [];
  const open = /\\begin\{center\}/g;
  for (let m = open.exec(t); m; m = open.exec(t)) {
    const end = envEnd(t, "center", m.index + m[0].length);
    if (end < 0) break;
    const inner = t.slice(m.index + m[0].length, end - String.raw`\end{center}`.length);
    const fig = figureInside(inner);
    if (fig) {
      out.push({ at: m.index, end, ...fig });
      open.lastIndex = end;
    }
  }
  return out;
}

/** Le contenu d'un center, s'il est une figure seule : son dessin et sa légende (vide sans légende). */
function figureInside(inner: string): { drawing: string; caption: string } | null {
  const lead = /^\s*/.exec(inner)![0].length;
  let drawing = "";
  const tikz = /^\\begin\{tikzpicture\}/.exec(inner.slice(lead));
  if (tikz) {
    const end = envEnd(inner, "tikzpicture", lead + tikz[0].length);
    if (end < 0) return null;
    drawing = inner.slice(lead, end);
  } else {
    drawing = /^\\includegraphics\s*(?:\[[^\]]*\])?\s*\{[^{}]*\}/.exec(inner.slice(lead))?.[0] ?? "";
    if (!drawing) return null;
  }
  let rest = inner.slice(lead + drawing.length);
  let caption = "";
  const cap = /^\s*\\figcaption\s*\{/.exec(rest);
  if (cap) {
    const close = closing(rest, cap[0].length - 1);
    if (close < 0) return null;
    caption = rest.slice(0, close + 1).trim();
    rest = rest.slice(close + 1);
  }
  // Un second dessin (ou quoi que ce soit d'autre) : pas une figure seule.
  return rest.trim() === "" && !/\\begin\{tikzpicture\}/.test(drawing.slice(1)) ? { drawing, caption } : null;
}

/** Un paragraphe qui peut aller à côté d'une figure : du texte suivi, ni liste, ni formule centrée, ni sous-question. */
const SIDE_MIN = 60;
const SIDE_MAX = 900;
const NOT_SIDE = /\\begin\{|\\subq\b|\\\[|\$\$|\\item\b|\\rulelines\b|\\figcaption\b|\\par\b|\n\s*\n/;
const sideable = (t: string) => t.trim().length >= SIDE_MIN && t.trim().length <= SIDE_MAX && !NOT_SIDE.test(t.trim());

/** Ce qui précède une position jusqu'à la dernière coupure (paragraphe, sous-question, environnement, espace de réponse). */
const SUBQ_HEAD = String.raw`\\subq${TEX_ARG}${TEX_ARG}${TEX_ARG}`;
const BEFORE = new RegExp(String.raw`(?:\n\s*\n|\\par\b|\\end\{[a-zA-Z*]+\}|\\rulelines\{\d+\}|${SUBQ_HEAD}|\\\]|^)`, "g");
const LABEL_END = new RegExp(`${SUBQ_HEAD}$`);

/**
 * Figures à droite : le paragraphe qui précède la figure (sinon celui qui la suit) à gauche, la
 * figure (ramenée à la largeur de sa colonne, jamais agrandie) et sa légende à droite. Deux
 * minipages : rien ne se chevauche, et le bloc ne se coupe pas entre deux pages. Sans paragraphe qui
 * s'y prête, la figure reste centrée.
 */
function figuresRight(t: string, untitled: boolean): string {
  let out = "";
  let last = 0;
  for (const f of figures(t)) {
    if (f.at < last) continue;
    const at = f.at;
    let end = f.end;
    // La légende qui suit la figure part avec elle (celle du center aussi, déjà lue).
    let caption = f.caption;
    const cap = caption ? null : /^\s*\\figcaption\s*\{/.exec(t.slice(end));
    if (cap) {
      const close = closing(t, end + cap[0].length - 1);
      if (close > 0) { caption = t.slice(end, close + 1).trim(); end = close + 1; }
    }
    const head = t.slice(last, at);
    let cut = 0;
    for (const b of head.matchAll(BEFORE)) cut = b.index! + b[0].length;
    const before = head.slice(cut);
    const tail = t.slice(end);
    const after = /^[\s\S]*?(?=\n\s*\n|\\par\b|\\subq\{|\\begin\{|\\end\{|\\item\b|\\rulelines\{|\\\[|$)/.exec(tail)?.[0] ?? "";
    const box = String.raw`\par\medskip\noindent\begin{lrbox}{\cortexfigbox}${f.drawing}\end{lrbox}\cortexcols`;
    const fig = String.raw`\begin{minipage}[t]{\cortexfigw}\vspace{0pt}\centering\cortexfit${caption ? `\n${caption}` : ""}\end{minipage}`;
    const side = (text: string, label = "") => box + String.raw`\begin{minipage}[t]{\cortextextw}\vspace{0pt}` + `${label}${text.trim()}\n` + String.raw`\end{minipage}\cortexgap${fig}\par\medskip` + "\n";
    if (sideable(before)) {
      // L'étiquette d'une sous-question sans titre reste sur la ligne de son texte, jamais seule au-dessus.
      const label = untitled ? LABEL_END.exec(head.slice(0, cut))?.[0] ?? "" : "";
      out += head.slice(0, cut - label.length) + side(before, label);
      last = end;
    } else if (sideable(after)) {
      out += head + side(after);
      last = end + after.length;
    } else {
      out += t.slice(last, end);
      last = end;
    }
  }
  return out + t.slice(last);
}

/** Mots d'un paragraphe d'aide, partagés avec le relevé (lib/exam-layout-survey) : il les reconnaît, le rendu les met en gras. */
export const HINT_WORDS = String.raw`Indications?|Aide|Hints?|Hinweise?|Indicazioni|Indicaciones|Dicas|Aanwijzingen?`;

/**
 * Le mot d'aide en tête de ligne, et son deux-points : « Indications : », « Hint: », `\textbf{Hinweise:}`,
 * `\textbf{Hint}:`. `\textbf{Hint: use …}` (tout le paragraphe en gras) ne s'y prend pas : son accolade
 * fermante est loin, et il est déjà en gras. Un énoncé écrit sur une seule ligne (le modèle le fait
 * souvent) : aussi après une fin de phrase, d'espace de réponse ou d'environnement (`.`, `?`, `!`,
 * `}`, `]`) ; jamais au milieu d'une phrase (« voir les indications : … »).
 */
const SEP = String.raw`\s*(?:~|\\,|\\ )?\s*:`;
const HINT = new RegExp(String.raw`(^[ \t]*|(?<=[.!?}\]])[ \t]+)(?:\\textbf\{\s*(${HINT_WORDS})${SEP}\s*\}|\\textbf\{\s*(${HINT_WORDS})\s*\}${SEP}|(${HINT_WORDS})${SEP})\s*`, "gmu");

/** Vrai si la fin de `before` est dans un groupe `{…}` ouvert ou dans un tableau. */
function nested(before: string): boolean {
  let depth = 0;
  for (let i = 0; i < before.length; i++) {
    if (before[i] === "\\") { i++; continue; }
    if (before[i] === "{") depth++;
    else if (before[i] === "}") depth = Math.max(0, depth - 1);
  }
  const tables = (re: RegExp) => (before.match(re) ?? []).length;
  return depth > 0 || tables(/\\begin\{(?:tabular\*?|tabularx|array|longtable)\}/g) > tables(/\\end\{(?:tabular\*?|tabularx|array|longtable)\}/g);
}

/** « Indications : » en gras, sur sa ligne, en tête du paragraphe d'aide (comme dans l'annale). */
function hintsTex(t: string): string {
  return t.replace(HINT, (m: string, pad: string, a?: string, b?: string, c?: string, at?: number) => {
    // Après une fin de phrase, seulement au niveau du texte : dans un argument (titre de \subq,
    // légende) ou une cellule de tableau, un \par ne compile pas.
    if (!/^[ \t]*$/.test(t.slice(t.lastIndexOf("\n", at! - 1) + 1, at!)) && nested(t.slice(0, at!))) return m;
    const word = (a ?? b ?? c)!;
    const colon = /^(?:indication|aide)/i.test(word) ? "~:" : ":";
    return `${pad}${String.raw`\par\medskip\noindent\textbf{${word}${colon}}\par\nobreak\smallskip\noindent `}`;
  });
}
