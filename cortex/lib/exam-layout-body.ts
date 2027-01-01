import type { ExamLayout } from "@/lib/exam-layout";
import { citesFigure, relabelSubquestions } from "@/lib/subq-numbers";

/**
 * LE CORPS D'UN EXERCICE ÉCRIT selon la mise en page de l'annale (lib/exam-layout) : ce que les
 * macros seules ne peuvent pas faire, au rendu, sans toucher au contenu enregistré ni au modèle.
 *  - étiquettes des sous-questions (« 3.2 » → « b) »), renvois compris (lib/subq-numbers) ;
 *  - légendes : sans légende dans l'annale, « Figure n : … » disparaît, sauf si l'exercice y
 *    renvoie (« voir Figure 2 ») : il reste alors « Figure 2 », pour que le renvoi ait sa cible ;
 *  - figure à droite : la figure centrée et le paragraphe qui la précède (ou la suit) côte à côte ;
 *  - « Indications : » en gras en tête de son paragraphe.
 * Le défaut (NEUTRAL_LAYOUT) ne change rien, à l'octet près. Pur : tests/exam-layout-derniere.
 */
export function layoutExercise(layout: ExamLayout, statement: string, solution: string, n: number): { statement: string; solution: string } {
  let { statement: st, solution: so } = relabelSubquestions(statement, solution, n, layout.subq.label);
  if (!layout.figures.caption) [st, so] = withoutCaptions(st, so);
  if (layout.figures.place === "right") st = figuresRight(st);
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
 * Une figure centrée : `\begin{center}` + `tikzpicture` (le contrat du modèle) ou `\includegraphics`
 * (+ légende). Les figures verrouillées (`\examinode`, `\examstates`) se centrent elles-mêmes : elles restent.
 */
const FIGURE = /\\begin\{center\}\s*(\\begin\{tikzpicture\}[\s\S]*?\\end\{tikzpicture\}|\\includegraphics\s*(?:\[[^\]]*\])?\s*\{[^{}]*\})\s*\\end\{center\}/g;

/** Un paragraphe qui peut aller à côté d'une figure : du texte suivi, ni liste, ni formule centrée, ni sous-question. */
const SIDE_MIN = 60;
const SIDE_MAX = 900;
const NOT_SIDE = /\\begin\{|\\subq\b|\\\[|\$\$|\\item\b|\\rulelines\b|\\figcaption\b|\\par\b|\n\s*\n/;
const sideable = (t: string) => t.trim().length >= SIDE_MIN && t.trim().length <= SIDE_MAX && !NOT_SIDE.test(t.trim());

/** Ce qui précède une position jusqu'à la dernière coupure (paragraphe, sous-question, environnement, espace de réponse). */
const BEFORE = /(?:^|\n\s*\n|\\par\b|\\end\{[a-zA-Z*]+\}|\\rulelines\{\d+\}|\\subq\{[^{}]*\}\{[^{}]*\}\{[^{}]*\}|\\\])/g;

/**
 * Figures à droite : le paragraphe qui précède la figure (sinon celui qui la suit) à gauche, la
 * figure (ramenée à la largeur de sa colonne, jamais agrandie) et sa légende à droite. Deux
 * minipages : rien ne se chevauche, et le bloc ne se coupe pas entre deux pages. Sans paragraphe qui
 * s'y prête, la figure reste centrée.
 */
function figuresRight(t: string): string {
  let out = "";
  let last = 0;
  for (const m of t.matchAll(FIGURE)) {
    const at = m.index!;
    let end = at + m[0].length;
    // La légende qui suit la figure part avec elle.
    const cap = /^\s*\\figcaption\s*\{/.exec(t.slice(end));
    let caption = "";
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
    const fig = String.raw`\begin{minipage}[t]{0.36\linewidth}\vspace{0pt}\centering\begin{lrbox}{\cortexfigbox}${m[1]}\end{lrbox}\cortexfit${caption ? `\n${caption}` : ""}\end{minipage}`;
    const side = (text: string) => String.raw`\par\medskip\noindent\begin{minipage}[t]{0.6\linewidth}\vspace{0pt}` + `${text.trim()}\n` + String.raw`\end{minipage}\hfill${fig}\par\medskip` + "\n";
    if (sideable(before)) {
      out += head.slice(0, cut) + side(before);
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
 * fermante est loin, et il est déjà en gras.
 */
const SEP = String.raw`\s*(?:~|\\,|\\ )?\s*:`;
const HINT = new RegExp(String.raw`^([ \t]*)(?:\\textbf\{\s*(${HINT_WORDS})${SEP}\s*\}|\\textbf\{\s*(${HINT_WORDS})\s*\}${SEP}|(${HINT_WORDS})${SEP})\s*`, "gmu");

/** « Indications : » en gras, sur sa ligne, en tête du paragraphe d'aide (comme dans l'annale). */
function hintsTex(t: string): string {
  return t.replace(HINT, (_m, pad: string, a?: string, b?: string, c?: string) => {
    const word = (a ?? b ?? c)!;
    const colon = /^(?:indication|aide)/i.test(word) ? "~:" : ":";
    return `${pad}${String.raw`\par\medskip\noindent\textbf{${word}${colon}}\par\noindent `}`;
  });
}
