import type { ExamLayout, SubqLabel } from "@/lib/exam-layout";

/**
 * LISTES DANS UNE SOUS-QUESTION, au rendu (lib/exam-layout-body), déterministe, pour toutes les
 * annales à sous-questions étiquetées a), (a) ou i). Le modèle écrit souvent
 * `\subq{1.1}{…}{8} \begin{enumerate}[label=\alph*)] \item … \end{enumerate}` ; la sous-question
 * s'imprimant « a) », on lisait « a) » seul sur sa ligne, puis « a) b) c) » (PHYS-114, 01/01/2027).
 *  - une liste dans une sous-question passe au niveau suivant : a) → i), ii)… ; (a) → (i), (ii)… ;
 *    i) → a), b)… (jamais deux niveaux du même style) ;
 *  - une étiquette n'est jamais seule sur sa ligne : une liste qui suit directement l'étiquette
 *    (sans titre) commence sur sa ligne, ses éléments suivants alignés dessous.
 * Numérotation « N.k » (le défaut, CS-202 compris) : rien ne change, à l'octet près.
 */
export function subqLists(t: string, subq: ExamLayout["subq"]): string {
  if (subq.label === "N.k" || !/\\begin\{enumerate\}/.test(t)) return t;
  const level = NEXT[subq.label];
  let out = "";
  let last = 0;
  for (const s of subqSpans(t)) {
    out += t.slice(last, s.bodyAt);
    out += inSubq(t.slice(s.bodyAt, s.end), level, subq.title ? null : BOX[subq.label]);
    last = s.end;
  }
  return out + t.slice(last);
}

type Level = { style: "roman" | "alph"; open: string; close: string };
/** Le niveau d'une liste dans une sous-question de chaque style. */
const NEXT: Record<Exclude<SubqLabel, "N.k">, Level> = {
  "a)": { style: "roman", open: "", close: ")" },
  "(a)": { style: "roman", open: "(", close: ")" },
  "i)": { style: "alph", open: "", close: ")" },
};
/** Largeur de la case de l'étiquette de sous-question (lib/exam-layout-pdf, sous-question sans titre). */
const BOX: Record<Exclude<SubqLabel, "N.k">, string> = { "a)": "3em", "(a)": "3em", "i)": "3.6em" };

/** Fin (exclue) de l'argument `{…}` qui commence en `at` (espaces sautés, accolades équilibrées) ; -1 sinon. */
function argEnd(t: string, at: number): number {
  while (/\s/.test(t[at] ?? "")) at++;
  if (t[at] !== "{") return -1;
  let depth = 0;
  for (let i = at; i < t.length; i++) {
    if (t[i] === "\\") { i++; continue; }
    if (t[i] === "{") depth++;
    else if (t[i] === "}" && --depth === 0) return i + 1;
  }
  return -1;
}

/** Chaque sous-question : où commence son corps (après `\subq{…}{…}{…}`, titre à accolades compris) et où il finit (la suivante, ou la fin). */
function subqSpans(t: string): { bodyAt: number; end: number }[] {
  const heads: { at: number; bodyAt: number }[] = [];
  for (const m of t.matchAll(/\\subq(?![a-zA-Z])/g)) {
    let end = m.index! + m[0].length;
    for (let k = 0; k < 3 && end >= 0; k++) end = argEnd(t, end);
    if (end >= 0) heads.push({ at: m.index!, bodyAt: end });
  }
  return heads.map((h, i) => ({ bodyAt: h.bodyAt, end: i + 1 < heads.length ? heads[i + 1].at : t.length }));
}

const ROMANS = ["i", "ii", "iii", "iv", "v", "vi", "vii", "viii", "ix", "x", "xi", "xii", "xiii", "xiv", "xv"];
const LETTERS = "abcdefghijklmnopqrstuvwxyz";

/** Étiquette du k-ième élément (0 d'abord) au niveau `lv`. */
function itemLabel(lv: Level, k: number): string {
  const core = lv.style === "roman" ? ROMANS[k] ?? String(k + 1) : LETTERS[k] ?? String(k + 1);
  return `${lv.open}${core}${lv.close}`;
}

/** Option `label=` d'enumitem au niveau `lv`. */
const labelOption = (lv: Level) => `label=${lv.open}\\${lv.style}*${lv.close}`;

/** Fin (exclue) de l'environnement enumerate ouvert en `from` (juste après son `\begin{enumerate}`) ; -1 sinon. */
function enumerateEnd(t: string, from: number): number {
  const re = /\\(begin|end)\{enumerate\}/g;
  re.lastIndex = from;
  let depth = 1;
  for (let m = re.exec(t); m; m = re.exec(t)) if ((m[1] === "begin" ? ++depth : --depth) === 0) return m.index + m[0].length;
  return -1;
}

/** Options `[…]` qui suivent `\begin{enumerate}` en `at`, crochets imbriqués compris ; "" sans. */
function optionsAt(t: string, at: number): string {
  if (t[at] !== "[") return "";
  let depth = 0;
  for (let i = at; i < t.length; i++) {
    if (t[i] === "\\") { i++; continue; }
    if (t[i] === "[" || t[i] === "{") depth++;
    else if ((t[i] === "]" || t[i] === "}") && --depth === 0) return t.slice(at, i + 1);
  }
  return "";
}

/** `label=…` d'options enumitem, accolades comprises ; null sans. */
function labelOf(options: string): { at: number; end: number } | null {
  const m = /label\s*=\s*/.exec(options);
  if (!m) return null;
  let i = m.index + m[0].length, depth = 0;
  for (; i < options.length; i++) {
    const ch = options[i];
    if (ch === "\\") { i++; continue; }
    if (ch === "{") depth++;
    else if (ch === "}") depth--;
    else if (depth === 0 && (ch === "," || (ch === "]" && i === options.length - 1))) break;
  }
  return { at: m.index, end: i };
}

/** Éléments `\item` de premier niveau d'un contenu de liste : étiquette donnée (`\item[x]`) et texte. */
function items(inner: string): { given: string | null; text: string }[] | null {
  const cuts: { at: number; end: number; given: string | null }[] = [];
  let depth = 0;
  for (let i = 0; i < inner.length; i++) {
    if (inner.startsWith("\\begin{", i)) { depth++; i += 6; continue; }
    if (inner.startsWith("\\end{", i)) { depth--; i += 4; continue; }
    if (inner[i] === "\\" && depth === 0 && /^\\item(?![a-zA-Z])/.test(inner.slice(i, i + 6))) {
      let end = i + 5;
      let given: string | null = null;
      const opt = /^\s*\[/.exec(inner.slice(end));
      if (opt) {
        const o = optionsAt(inner, end + opt[0].length - 1);
        if (o) { given = o.slice(1, -1); end += opt[0].length - 1 + o.length; }
      }
      cuts.push({ at: i, end, given });
      i = end - 1;
      continue;
    }
    if (inner[i] === "\\") i++;
  }
  if (!cuts.length || inner.slice(0, cuts[0].at).trim()) return null;
  return cuts.map((c, k) => ({ given: c.given, text: inner.slice(c.end, k + 1 < cuts.length ? cuts[k + 1].at : inner.length).trim() }));
}

/**
 * Le corps d'une sous-question : chaque liste de premier niveau au niveau suivant ; `box` (sous-question
 * sans titre) : celle qui suit directement l'étiquette commence sur sa ligne.
 */
function inSubq(body: string, lv: Level, box: string | null): string {
  let out = "";
  let last = 0;
  const open = /\\begin\{enumerate\}/g;
  for (let m = open.exec(body); m; m = open.exec(body)) {
    const afterBegin = m.index + m[0].length;
    const end = enumerateEnd(body, afterBegin);
    if (end < 0) break;
    const options = optionsAt(body, afterBegin);
    const innerAt = afterBegin + options.length;
    const inner = body.slice(innerAt, end - String.raw`\end{enumerate}`.length);
    const first = box !== null && body.slice(last, m.index).trim() === "" && last === 0;
    // Une liste imbriquée dans un élément garde son environnement (sinon elle repasserait au premier niveau).
    const list = first && !/\\begin\{enumerate\}/.test(inner) ? items(inner) : null;
    if (list) {
      // Sur la ligne de l'étiquette : « a) i) … », puis « ii) … » aligné sous « i) ».
      const lines = list.map((it, k) => `${it.given ?? itemLabel(lv, k)}~${it.text}`);
      out += body.slice(last, m.index) + lines[0] + lines.slice(1).map((l) => `\n\\par\\noindent\\hangindent=${box}\\hangafter=0 ${l}`).join("") + "\\par\n";
    } else {
      const lab = options ? labelOf(options) : null;
      const opts = lab ? options.slice(0, lab.at) + labelOption(lv) + options.slice(lab.end) : options ? `[${labelOption(lv)},${options.slice(1)}` : `[${labelOption(lv)}]`;
      out += body.slice(last, m.index) + m[0] + opts + inner + String.raw`\end{enumerate}`;
    }
    last = end;
    open.lastIndex = end;
  }
  return out + body.slice(last);
}
