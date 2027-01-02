/**
 * TITRES DES SOUS-QUESTIONS quand l'annale n'en imprime pas (« a) Calculez … »), au rendu
 * (lib/exam-layout-body), déterministe. Le contrat est `\subq{1.1}{titre court}{5} énoncé`, mais le
 * modèle met parfois TOUTE la question à la place du titre : `\subq{1.1}{Calculez …}{5}\rulelines{8}`.
 * Le titre n'étant pas imprimé, il ne restait que « a) » (PHYS-114, 01/01/2027 : deux exercices vides).
 *  - la question elle-même (une phrase, un texte long, ou rien d'autre à lire derrière) : elle passe
 *    dans le texte ;
 *  - un vrai titre (« Régime permanent ») devant son énoncé : il disparaît, comme dans l'annale.
 * Invariant : une sous-question n'est jamais imprimée sans texte si son titre en avait un.
 */
/** Un argument LaTeX `{…}`, accolades imbriquées comprises (trois niveaux) ; les échappées ne comptent pas. */
const ATOM = String.raw`\\[\s\S]|[^{}\\]`;
const L1 = String.raw`\{(?:${ATOM})*\}`;
const L2 = String.raw`\{(?:${ATOM}|${L1})*\}`;
export const TEX_ARG = String.raw`\{((?:${ATOM}|${L1}|${L2})*)\}`;

/** Fin du texte d'une sous-question : son espace de réponse ; ce qui suit présente la question d'après. */
const ANSWER_SPACE = /\\(?:rulelines|ansspace|ansplain|packetgrid|diskgrid)\b/;
/** Un titre plus long que ça est une question. */
const TITLE_MAX = 90;

/** Le texte lisible : ni dessin, ni tableau, ni légende, ni commande. */
function readable(t: string): string {
  return t
    .replace(/\\begin\{(tikzpicture|tabular\*?|tabularx|array)\}[\s\S]*?\\end\{\1\}/g, " ")
    .replace(new RegExp(String.raw`\\figcaption\s*${TEX_ARG}`, "g"), " ")
    .replace(/\\(?:begin|end)\{[^{}]*\}(?:\[[^\]]*\])?/g, " ")
    .replace(/\\includegraphics(?:\[[^\]]*\])?\{[^{}]*\}/g, " ")
    .replace(/\\[a-zA-Z]+/g, " ");
}
const hasText = (t: string) => /\p{L}{3,}/u.test(readable(t));

/** Vrai si le « titre » est la question : une phrase, un texte long, ou seul texte de la sous-question. */
function isQuestion(title: string, body: string): boolean {
  if (!/[\p{L}\p{N}]/u.test(title)) return false;
  const plain = title.replace(/\s+/g, " ").trim();
  if (/[.?!:;…]\s*(?:\\fg\s*(?:\{\})?|»|\$|\})*\s*$/.test(plain) || plain.length > TITLE_MAX) return true;
  // Le texte propre à la sous-question : avant l'espace de réponse, sinon ce qui la suit sans ligne vide.
  const space = body.search(ANSWER_SPACE);
  return !hasText(space >= 0 ? body.slice(0, space) : body.split(/\n\s*\n/)[0]);
}

/** Énoncé dont les titres de sous-question ne s'imprimeront pas : les questions passent dans le texte. */
export function questionsOutOfTitles(t: string): string {
  const heads = [...t.matchAll(new RegExp(String.raw`\\subq\s*${TEX_ARG}\s*${TEX_ARG}\s*${TEX_ARG}`, "g"))];
  let out = "";
  let last = 0;
  heads.forEach((m, k) => {
    const end = m.index + m[0].length;
    const [, label, title, points] = m;
    const body = t.slice(end, heads[k + 1]?.index ?? t.length);
    out += t.slice(last, m.index);
    out += isQuestion(title, body) ? String.raw`\subq{${label}}{}{${points}} ${title.trim()}${/^\s*\n/.test(body) ? "" : "\n"}` : m[0];
    last = end;
  });
  return out + t.slice(last);
}
