import type { SubqLabel } from "@/lib/exam-layout";
/**
 * NUMÉROS DES SOUS-QUESTIONS (11/12/2026) : `\subq{N.k}`, où N est la place de l'exercice dans
 * l'examen et k le rang de la sous-question, quoi qu'ait écrit le modèle. Il rédige chaque
 * exercice sans connaître sa place finale (lots générés à part, tri par catégorie) : prod du
 * 11/12, CS-202, l'exercice 4 portait 1.1, 1.2… et l'exercice 5 portait 6.1, 6.2…
 *
 * Appliqué une fois, à l'enregistrement (lib/exam persistExam / persistExercise), sur l'énoncé ET
 * le corrigé avec la même table : le corrigé garde le lien avec ses sous-questions (contrôle de
 * complétude, lib/verify-arith). Hors `\subq{…}`, une étiquette n'est réécrite que là où elle cite
 * une sous-question (« Question 1.2 », « questions 1.5 et 1.6 », `\textbf{1.2}`, « (1.2) », début
 * de ligne) : un nombre du texte (« 1.2 ms », une coordonnée TikZ `(0,-1.1)`) ne bouge pas, ni un
 * renvoi d'équation (« éq. (1.5) », `\eqref{…}`).
 *
 * FIGURES (27/12/2026, PHYS-114 job 23) : chaque exercice numérotait ses figures à partir de 1,
 * l'exercice 3 portait « Figure 1 », déjà prise par l'exercice 1. Les figures que l'exercice
 * DESSINE (légende `\figcaption{Figure N: …}`) prennent le numéro suivant de l'examen, et ses
 * renvois suivent. Un renvoi à une figure qu'il ne dessine pas (figure partagée de CS-202,
 * « refer to Figure 1 ») reste tel quel : rien n'est deviné.
 */

const SUBQ = /\\subq\{\s*(\d+)\s*\.\s*(\d+)\s*\}/g;
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Un mot, majuscule ou minuscule à l'initiale (« Questions », « questions ») ; le reste tel quel. */
const initialCase = (w: string) => `[${w[0].toUpperCase()}${w[0]}]${w.slice(1)}`;

/**
 * Mots qui annoncent un renvoi à une sous-question, par langue (singulier et pluriel). Une langue
 * de plus = une ligne de plus. « Q » seulement en majuscule : « q 1.5 » peut être une charge.
 */
const SUBQ_WORDS = [
  /* fr */ "sous-questions?", "questions?", "parties", "partie",
  /* en */ "sub-?questions?", "parts?",
  /* de */ "teilaufgaben?", "teilfragen?", "aufgaben?", "fragen?", "teile?",
  /* it */ "sottodomand[ae]", "domand[ae]", "quesit[oi]", "part[ei]",
  /* es */ "subpreguntas?", "preguntas?", "apartados?", "partes?",
].map(initialCase).concat("Q").join("|");

/** Mots au pluriel : eux seuls annoncent une LISTE (« questions 1.5 et 1.6 ») ; « question 1.2, 1.5 m » garde son 1.5. */
const SUBQ_MANY = /^(?:sous-questions|questions|parties|sub-?questions|parts|teilaufgaben|teilfragen|aufgaben|fragen|teile|sottodomande|domande|quesiti|parti|subpreguntas|preguntas|apartados|partes)$/i;

/** Mots d'une figure : ceux d'une légende ou d'un renvoi au singulier, et ceux qui en citent plusieurs. */
const FIG_ONE = String.raw`figures?|figs?\.|figuras?|figuren|figur|abbildungen|abbildung|abb\.`;
const FIG_MANY = /^(?:figures|figs\.|figuras|figuren|abbildungen)$/i;

/** Liaisons d'une liste de renvois (« 1.5 et 1.6 », « 1.2, 1.3 and 1.4 », « 2.1--2.3 », « 1.5 à 1.7 »). */
const JOIN = String.raw`(?:\s*[,;/&]\s*|\s*(?:-{1,3}|–|—)\s*|\s+(?:et|and|und|e|y|ou|or|oder|o|à|au|to|through|bis|al|a)\s+)+`;

/** Mots d'un renvoi d'équation : « (1.5) » derrière eux est une équation, jamais une sous-question. */
const EQUATION_BEFORE = String.raw`(?<!(?<!\p{L})(?:${["[ÉEée]q", "[ÉEée]qs", "eqn", "[ÉEée]quations?", "gl", "gleichung(?:en)?", "ec", "ecuaci[óo]n(?:es)?", "equazion[ei]", "formule", "formula"]
  .map((w) => (w.startsWith("[") ? w : initialCase(w))).join("|")})\.?\s*~?\s*)`;

/** Étiquettes numériques des `\subq` d'un énoncé, dans l'ordre, sans doublon (« 6.1 », « 6.2 »…). */
function labels(statement: string): string[] {
  const out: string[] = [];
  for (const m of statement.matchAll(SUBQ)) {
    const l = `${m[1]}.${m[2]}`;
    if (!out.includes(l)) out.push(l);
  }
  return out;
}

/** Table ancienne étiquette → `N.k` pour l'exercice n° `n`. Vide si tout est déjà juste. */
export function subquestionMap(statement: string, n: number): Map<string, string> {
  const map = new Map(labels(statement ?? "").map((l, k) => [l, `${n}.${k + 1}`] as const));
  return [...map].every(([from, to]) => from === to) ? new Map() : map;
}

/**
 * ZONES INTOUCHABLES d'un texte (PHYS-114, 01/01/2027) : un renvoi n'y est jamais réécrit. « (1.1) »
 * d'un `\draw … circle (1.1);` devenait « circle (a) » (« Unknown function a », PDF perdu), et avant
 * #217 « circle (3.1) » quand l'exercice passait de la place 1 à la 3 : une figure fausse, sans erreur.
 *  - "hard" : dessin (tikzpicture, circuitikz, pgfpicture, `\tikz …;`), formule ($…$, $$…$$, \[…\],
 *    \(…\), equation/align/gather…), code ou verbatim (verbatim, lstlisting, minted… et `\verb`),
 *    options `[…]` d'une commande ou d'un environnement ;
 *  - "node" : le texte d'un nœud TikZ (`node … {…}`), où seul un renvoi derrière un mot de renvoi
 *    (« question 1.1 ») est réécrit ; ses formules restent "hard".
 */
type Span = { from: number; to: number; kind: "hard" | "node" | "in-node" };

const DRAW_ENVS = ["tikzpicture", "circuitikz", "pgfpicture"];
const MATH_ENVS = ["equation", "align", "alignat", "flalign", "gather", "multline", "eqnarray", "displaymath", "math", "split"];
const CODE_ENVS = ["verbatim", "Verbatim", "BVerbatim", "lstlisting", "minted", "comment", "alltt"];

/** Fin (exclue) de l'environnement `env` ouvert juste avant `from`, imbrications comprises ; la fin du texte s'il n'est pas fermé. */
function envClose(t: string, env: string, from: number): number {
  const re = new RegExp(String.raw`\\(begin|end)\{${escape(env)}\}`, "g");
  re.lastIndex = from;
  let depth = 1;
  for (let m = re.exec(t); m; m = re.exec(t)) if ((m[1] === "begin" ? ++depth : --depth) === 0) return m.index + m[0].length;
  return t.length;
}

/** Fin (exclue) du groupe ouvert en `open` (`{` ou `[`), `\` échappant le caractère suivant ; la fin du texte s'il n'est pas fermé. */
function groupClose(t: string, open: number): number {
  const [o, c] = t[open] === "[" ? ["[", "]"] : ["{", "}"];
  let depth = 0;
  for (let i = open; i < t.length; i++) {
    if (t[i] === "\\") { i++; continue; }
    if (t[i] === o) depth++;
    else if (t[i] === c && --depth === 0) return i + 1;
  }
  return t.length;
}

export function protectedSpans(t: string): Span[] {
  const out: Span[] = [];
  const envs = new RegExp(String.raw`\\begin\{(${[...DRAW_ENVS, ...MATH_ENVS, ...CODE_ENVS].map((e) => `${e}\\*?`).join("|")})\}`, "y");
  for (let i = 0; i < t.length; ) {
    const c = t[i];
    if (c === "\\") {
      envs.lastIndex = i;
      const env = envs.exec(t);
      if (env) {
        const name = env[1];
        const to = envClose(t, name, i + env[0].length);
        out.push({ from: i, to, kind: "hard" });
        if (DRAW_ENVS.includes(name.replace(/\*$/, ""))) out.push(...nodeTexts(t, i, to));
        i = to;
        continue;
      }
      const two = t.slice(i, i + 2);
      if (two === "\\[" || two === "\\(") {
        const end = t.indexOf(two === "\\[" ? "\\]" : "\\)", i + 2);
        const to = end < 0 ? t.length : end + 2;
        out.push({ from: i, to, kind: "hard" });
        i = to;
        continue;
      }
      const verb = /^\\(?:verb|lstinline)\*?([^a-zA-Z\s{*])/.exec(t.slice(i, i + 12));
      if (verb) {
        const end = t.indexOf(verb[1], i + verb[0].length);
        const to = end < 0 ? t.length : end + 1;
        out.push({ from: i, to, kind: "hard" });
        i = to;
        continue;
      }
      const tikz = /^\\tikz(?![a-zA-Z])/.exec(t.slice(i, i + 6));
      if (tikz) {
        let to = t.indexOf(";", i);
        const brace = /^\s*(?:\[[^\]]*\]\s*)?\{/.exec(t.slice(i + 5));
        if (brace) to = groupClose(t, i + 5 + brace[0].length - 1) - 1;
        to = to < 0 ? t.length : to + 1;
        out.push({ from: i, to, kind: "hard" }, ...nodeTexts(t, i, to));
        i = to;
        continue;
      }
      // Une commande : ses options `[…]` (après son nom, ou après le `{…}` d'un \begin).
      const cmd = /^\\(?:begin\{[^{}]*\}|[a-zA-Z@]+\*?)\s*/.exec(t.slice(i, i + 80));
      if (cmd) {
        let j = i + cmd[0].length;
        while (t[j] === "[") {
          const to = groupClose(t, j);
          out.push({ from: j, to, kind: "hard" });
          j = to;
        }
        i = Math.max(j, i + 1);
        continue;
      }
      i += 2;
      continue;
    }
    if (c === "$") {
      const dbl = t[i + 1] === "$";
      let j = i + (dbl ? 2 : 1);
      for (; j < t.length; j++) {
        if (t[j] === "\\") { j++; continue; }
        if (t[j] === "$") break;
      }
      const to = Math.min(t.length, j + (dbl ? 2 : 1));
      out.push({ from: i, to, kind: "hard" });
      i = to;
      continue;
    }
    i++;
  }
  return out;
}

/** Texte des nœuds d'un dessin (`node[…] (nom) at (x,y) {texte}`), entre `from` et `to`. */
function nodeTexts(t: string, from: number, to: number): Span[] {
  const out: Span[] = [];
  const node = /\bnode\b\s*(?:\[[^\]]*\]\s*)?(?:\([^()]*\)\s*)?(?:at\s*\([^()]*\)\s*)?\{/g;
  node.lastIndex = from;
  for (let m = node.exec(t); m && m.index < to; m = node.exec(t)) {
    const open = m.index + m[0].length - 1;
    const close = Math.min(to, groupClose(t, open));
    out.push({ from: open, to: close, kind: "node" });
    // Les formules, codes et options du texte du nœud restent intouchables.
    for (const s of protectedSpans(t.slice(open + 1, close - 1))) out.push({ from: open + 1 + s.from, to: open + 1 + s.to, kind: "in-node" });
  }
  return out;
}

/** Ce qu'autorise la position `at` : tout (prose), un renvoi derrière un mot seulement (texte d'un nœud TikZ), rien. */
function zoneAt(spans: Span[], at: number): "free" | "node" | "hard" {
  const inside = (k: Span["kind"]) => spans.some((s) => s.kind === k && at >= s.from && at < s.to);
  if (inside("in-node")) return "hard";
  if (inside("node")) return "node";
  return inside("hard") ? "hard" : "free";
}

/** Après une étiquette en tête de ligne : pas une unité (« 1.2 kg », « 1.5~m », « 2.0\\,\\mathrm{s} ») — c'est alors une valeur. */
const NOT_A_VALUE = String.raw`(?!\s*~?\s*(?:\\,\s*)?(?:[a-zµΩ]{1,3}|\\(?:mathrm|text|si|SI|unit)\b)(?!\p{L}))`;

/**
 * Devant « (1.2) » : ni une lettre, un chiffre ou une fermante collés (`f(1.2)`, `x^(1.2)`), ni un
 * opérateur (`= (1.2)`) — c'est alors une valeur, pas un renvoi. Dans le doute, rien ne change.
 */
const NOT_AN_ARGUMENT = String.raw`(?<![\p{L}\d)\]}=+*/^_<>|'])(?<![=+*/^<>]\s+)`;

/**
 * Un résultat et la question qui le donne, sans le mot « question » (« la charge q trouvée en 2.3 », « found in
 * 2.3 ») : PHYS-114, 01/01/2027, resté 2.3 dans l'exercice 4. Jamais devant une unité (« obtenu en 2.3 s »).
 */
const RESULT_IN = String.raw`(?<!\p{L})(?:(?:[Tt]rouv|[Oo]bten|[Cc]alcul|[Dd]étermin|[Éé]tabl|[Dd]émontr|[Ee]xprim)\p{L}*\s+(?:en|au)|(?:[Ff]ound|[Oo]btained|[Dd]erived|[Cc]omputed|[Cc]alculated|[Dd]etermined)\s+in)\s+`;

/** `inParens` : ce qu'une citation entre parenthèses devient (« (1.2) » → « (b) » et non « (b)) »). */
function rewrite(text: string, map: Map<string, string>, inParens: (to: string) => string = (to) => `(${to})`): string {
  if (!text || !map.size) return text;
  const alt = [...map.keys()].sort((a, b) => b.length - a.length).map(escape).join("|");
  const one = new RegExp(String.raw`(?<![\d.])(?:${alt})(?!\d)`, "g");
  // 1) les en-têtes \subq{…} (espaces tolérés dans l'étiquette du modèle)
  let t = text.replace(SUBQ, (m, a: string, b: string) => {
    const to = map.get(`${a}.${b}`);
    return to ? String.raw`\subq{${to}}` : m;
  });
  // 2) les citations, en une passe (une étiquette déjà réécrite n'est jamais relue) : après un mot
  // de renvoi, toute la liste qui suit (« questions 1.5 et 1.6 ») ; en tête de ligne ou en gras,
  // l'étiquette seule ; entre parenthèses, sauf derrière un mot d'équation.
  const label = String.raw`(?:${alt})(?!\d)`;
  const cite = new RegExp(
    String.raw`(\b(?:${SUBQ_WORDS})\s*\.?\s*~?\s*)(${label}(?:${JOIN}${label})*)` +
      String.raw`|(\\textbf\{\s*|\\paragraph\{\s*|\\emph\{\s*|^[ \t]*(?:\\item(?:\[[^\]]*\])?\s*|\\noindent\s*)?)(${label})${NOT_A_VALUE}` +
      String.raw`|${EQUATION_BEFORE}${NOT_AN_ARGUMENT}\((${alt})\)`,
    "gmu",
  );
  const result = new RegExp(String.raw`(${RESULT_IN})(${label})(?![.,]\d)${NOT_A_VALUE}(?!\s*(?:\\,|~|\$|%|°))`, "gu");
  const before = protectedSpans(t);
  t = t.replace(result, (m, lead: string, l: string, at: number) => (zoneAt(before, at + lead.length) === "free" ? `${lead}${map.get(l) ?? l}` : m));
  const spans = protectedSpans(t);
  t = t.replace(cite, (m, word?: string, list?: string, pre?: string, head?: string, paren?: string, ...rest: unknown[]) => {
    const at = rest.find((x) => typeof x === "number") as number;
    // Dessin, formule, code, options : rien ; texte d'un nœud TikZ : un renvoi derrière un mot seulement.
    const zone = zoneAt(spans, at + (word?.length ?? pre?.length ?? 0));
    if (zone === "hard" || (zone === "node" && list === undefined)) return m;
    if (paren !== undefined) return map.has(paren) ? inParens(map.get(paren)!) : `(${paren})`;
    if (list !== undefined) {
      const many = SUBQ_MANY.test((word ?? "").replace(/[\s.~]+$/, ""));
      const cited = many ? list : (new RegExp(`^(?:${alt})`).exec(list)?.[0] ?? list);
      return `${word}${cited.replace(one, (l) => map.get(l) ?? l)}${list.slice(cited.length)}`;
    }
    return `${pre ?? ""}${map.get(head ?? "") ?? head}`;
  });
  return t;
}

/** Énoncé et corrigé d'un exercice, sous-questions renumérotées pour sa place `n` dans l'examen. */
export function numberSubquestions<Q extends { statement_tex: string; solution_tex: string }>(q: Q, n: number): Q {
  const map = subquestionMap(q.statement_tex, n);
  if (!map.size) return q;
  return { ...q, statement_tex: rewrite(q.statement_tex, map), solution_tex: rewrite(q.solution_tex, map) };
}

/** Macros de figure à numéro écrit en dur (latex/figures.tex) : leur numéro n'est jamais redonné. */
const FIXED_FIGURES: [macro: RegExp, n: number][] = [[/\\examtopo\b/, 1]];

/** Numéro de figure : un entier, pas le début d'un décimal ni d'une numérotation « 1.2 ». */
const FIG_NUM = String.raw`\d+(?![\d]|[.,]\d)`;

/** Figures que l'énoncé dessine (sa légende porte leur numéro), dans l'ordre, sans doublon. */
function drawnFigures(statement: string): number[] {
  const caption = new RegExp(
    String.raw`\\(?:fig)?caption\{\s*(?:\\text(?:bf|it)\{|\\emph\{)?\s*(?:${FIG_ONE})\s*~?\s*(${FIG_NUM})` +
      String.raw`|^[ \t]*(?:\\(?:textbf|textit|emph)\{)?\s*(?:${FIG_ONE})\s*~?\s*(${FIG_NUM})\s*\}?\s*[:—–]`,
    "gmiu",
  );
  const out: number[] = [];
  for (const m of (statement ?? "").matchAll(caption)) {
    const n = Number(m[1] ?? m[2]);
    if (!out.includes(n)) out.push(n);
  }
  return out;
}

function rewriteFigures(text: string, map: Map<number, number>): string {
  if (!text || !map.size) return text;
  const ref = new RegExp(String.raw`(?<![\p{L}\\])(${FIG_ONE})(\s*~?\s*)(${FIG_NUM}(?:${JOIN}${FIG_NUM})*)`, "giu");
  const spans = protectedSpans(text);
  return text.replace(ref, (m, word: string, gap: string, list: string, at: number) => {
    if (zoneAt(spans, at) === "hard") return m;
    // Une liste seulement derrière un pluriel (« Figures 1 et 2 ») : « Figure 1 et 2 kg » garde son 2.
    const nums = FIG_MANY.test(word) ? list : (/^\d+/.exec(list)?.[0] ?? list);
    const rest = list.slice(nums.length);
    return `${word}${gap}${nums.replace(/\d+/g, (d) => String(map.get(Number(d)) ?? d))}${rest}`;
  });
}

/**
 * Exercices d'un examen, dans son ordre final : sous-questions numérotées d'après la place de
 * chacun, figures dessinées numérotées à la suite dans tout l'examen, renvois compris (énoncé
 * et corrigé). Un exercice déjà juste revient tel quel (même objet).
 */
export function numberExamQuestions<Q extends { statement_tex: string; solution_tex: string }>(qs: Q[]): Q[] {
  const reserved = new Set<number>();
  for (const q of qs) for (const [macro, n] of FIXED_FIGURES) if (macro.test(q.statement_tex ?? "")) reserved.add(n);
  let next = 1;
  const take = () => {
    while (reserved.has(next)) next++;
    return next++;
  };
  return qs.map((given, i) => {
    const q = numberSubquestions(given, i + 1);
    // Un exercice qui pose la figure à numéro fixe y renvoie par ce numéro : il n'est jamais redonné.
    const own = new Set(FIXED_FIGURES.filter(([macro]) => macro.test(q.statement_tex ?? "")).map(([, n]) => n));
    const map = new Map(drawnFigures(q.statement_tex).filter((n) => !own.has(n)).map((n) => [n, take()] as const));
    if ([...map].every(([from, to]) => from === to)) return q;
    return { ...q, statement_tex: rewriteFigures(q.statement_tex, map), solution_tex: rewriteFigures(q.solution_tex, map) };
  });
}

const LETTERS = "abcdefghijklmnopqrstuvwxyz";
const ROMANS = ["i", "ii", "iii", "iv", "v", "vi", "vii", "viii", "ix", "x", "xi", "xii", "xiii", "xiv", "xv"];

/** Rang `k` (1, 2…) d'une sous-question à la façon de l'annale : « b » ou « ii » ; null hors domaine. */
function subqCore(label: Exclude<SubqLabel, "N.k">, k: number): string | null {
  return (label === "i)" ? ROMANS[k - 1] : LETTERS[k - 1]) ?? null;
}

/**
 * Sous-questions de l'exercice n° `n` étiquetées comme dans l'annale (lib/exam-layout `subq.label`) :
 * `\subq{3.2}` devient `\subq{b)}`, et les renvois suivent (« question 3.2 » → « question b) »,
 * « (3.2) » → « (b) »), énoncé et corrigé avec la même table. Au rendu seulement : le contenu
 * enregistré garde « N.k » (lib/verify-arith, contrôle de complétude). Au-delà de l'alphabet, rien ne change.
 */
export function relabelSubquestions(statement: string, solution: string, n: number, label: SubqLabel): { statement: string; solution: string } {
  if (label === "N.k") return { statement, solution };
  const ks = labels(statement ?? "").filter((l) => l.startsWith(`${n}.`)).map((l) => Number(l.split(".")[1]));
  const map = new Map<string, string>();
  for (const k of ks) {
    const core = subqCore(label, k);
    if (!core) return { statement, solution };
    map.set(`${n}.${k}`, label === "(a)" ? `(${core})` : `${core})`);
  }
  const inParens = (to: string) => `(${to.replace(/[()]/g, "")})`;
  const other = (t: string) => relabelOtherExercises(t, n, label);
  return { statement: other(rewrite(statement, map, inParens)), solution: other(rewrite(solution, map, inParens)) };
}

/**
 * Renvois, derrière un mot de renvoi (« question 1.2 », « questions 1.2 et 1.3 »), aux sous-questions
 * d'un AUTRE exercice : « 1.2 » n'existe plus nulle part, elle s'appelle « b) » dans l'exercice 1 →
 * « question 1 b) ». Seulement derrière un mot de renvoi : ailleurs, « 1.2 » peut être une valeur.
 */
function relabelOtherExercises(text: string, n: number, label: Exclude<SubqLabel, "N.k">): string {
  if (!text) return text;
  const ref = String.raw`\d+\.\d+(?![\d.])`;
  const cite = new RegExp(String.raw`(\b(?:${SUBQ_WORDS})\s*\.?\s*~?\s*)(${ref}(?:${JOIN}${ref})*)`, "gu");
  const to = (l: string) => {
    const [m, k] = l.split(".").map(Number);
    const core = m !== n ? subqCore(label, k) : null;
    return core ? `${m}${label === "(a)" ? `(${core})` : `~${core})`}` : l;
  };
  const spans = protectedSpans(text);
  return text.replace(cite, (m, word: string, list: string, at: number) => {
    if (zoneAt(spans, at + word.length) === "hard") return m;
    const many = SUBQ_MANY.test(word.replace(/[\s.~]+$/, ""));
    const cited = many ? list : (new RegExp(`^${ref}`).exec(list)?.[0] ?? list);
    return `${word}${cited.replace(new RegExp(ref, "g"), to)}${list.slice(cited.length)}`;
  });
}

/** L'exercice renvoie à sa figure n° `fig` (« Figure 2 », « Fig.~2 », « figures 1 et 2 ») hors de la légende `caption`. */
export function citesFigure(text: string, fig: number, caption: string): boolean {
  const rest = text.split(caption).join(" ");
  const ref = new RegExp(String.raw`(?<![\p{L}\\])(?:${FIG_ONE})\s*~?\s*(${FIG_NUM}(?:${JOIN}${FIG_NUM})*)`, "giu");
  for (const m of rest.matchAll(ref)) if ((m[1].match(/\d+/g) ?? []).map(Number).includes(fig)) return true;
  return false;
}
