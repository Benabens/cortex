import { TEX_ARG } from "@/lib/subq-titles";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { assertTexSafe, findTexHazards, TexHazardError } from "@/lib/tex-guard";
import { TEX_SYMBOLS, texMathSymbols } from "@/lib/tex-symbols";
import { currentCourse } from "@/db/client";
import { DEFAULT_COURSE } from "@/lib/courses";
import type { ExamQuestion, ExamSpec } from "@/lib/exam";
import { examsDir } from "@/lib/paths";
import { reportAnswerKeyPdfFailure, reportDegraded } from "@/lib/failure-report";
import { defaultLayout, examLayout, examPdf, type ExamLayout } from "@/lib/exam-layout";
import { layoutExercise } from "@/lib/exam-layout-body";
import { epflLongDate } from "@/lib/exam-layout-epfl";
import { courseTemplate, courseWords, pointsText } from "@/lib/exam-template";
import { qrText, texEscape } from "@/lib/tex-escape";
import { markdownListsTex, wrapBareFormulas, wrapBareFormulasTex } from "@/lib/tex-rich";
import { formulaHtml } from "@/lib/math-html";
import { markRightToLeft, rightToLeftScripts, unmarkRightToLeft } from "@/lib/tex-bidi";

const LATEX_DIR = path.join(process.cwd(), "latex");

const CAT_ORDER = ["Networking", "OS", "C", "Project"];
const catRank = (c?: string) => {
  const i = CAT_ORDER.indexOf(c ?? "");
  return i < 0 ? CAT_ORDER.length : i;
};
const qPoints = (q: ExamQuestion) => q.points ?? 10;

/** Ordre des exercices dans l'examen (tri stable par catégorie) : indices dans `questions`. */
export function examOrder(questions: { category?: string }[]): number[] {
  return questions.map((_, i) => i).sort((a, b) => catRank(questions[a].category) - catRank(questions[b].category));
}
const inExamOrder = <T extends { category?: string }>(qs: T[]): T[] => examOrder(qs).map((i) => qs[i]);

export { qrText, texEscape };

/**
 * \examinode et \examstates ouvrent déjà leur propre center+tikzpicture : si le
 * générateur les emballe dans un tikzpicture (et/ou un center) manuel, l'imbrication
 * de tikzpicture est fatale à la compilation → on déballe la figure.
 */
function unwrapLockedFigures(t: string): string {
  const FIG = String.raw`\\(?:examinode|examstates)\b`;
  return t
    // Un modèle peut oublier de doubler l'antislash dans son JSON : `\begin` devient alors
    // U+0008 + "egin" et `\frac` U+000C + "rac" après JSON.parse, ce que TeX refuse comme
    // « invalid character ». Ces contrôles n'ont aucun emploi légitime dans un source LaTeX.
    .replace(/\u0008/g, String.raw`\b`)
    .replace(/\u000c/g, String.raw`\f`)
    .replace(new RegExp(String.raw`\\begin\{tikzpicture\}(?:\[[^\]]*\])?\s*(${FIG})\s*\\end\{tikzpicture\}`, "g"), "$1")
    .replace(new RegExp(String.raw`\\begin\{center\}\s*(${FIG})\s*\\end\{center\}`, "g"), "$1")
    // glyphes Unicode que le modèle émet parfois et que pdflatex ne connaît pas (vécu : corrigé
    // exam-14 cassé par ✓/✗). Translittération minimale — amssymb est dans le préambule.
    .replace(/[✓✔]/g, String.raw`\ensuremath{\checkmark}`)
    .replace(/[✗✘✕]/g, String.raw`\ensuremath{\times}`);
}


/** Code verbatim : ses guillemets sont du code, jamais touchés. */
const VERBATIM_SPAN = /\\begin\{(lstlisting|verbatim|Verbatim|minted|alltt)\}[\s\S]*?\\end\{\1\}|\\lstinline\s*(?:\[[^\]]*\])?\{[^{}]*\}|\\lstinline\s*\[[^\]]*\]([^a-zA-Z\s{[])[\s\S]*?\2|\\(?:verb|lstinline)\*?([^a-zA-Z\s{[])[\s\S]*?\3/g;

/**
 * Guillemets « » tapés en UTF-8 (ou venus de \og … \fg) en macros sûres. Sous tectonic, la police
 * T1 du préambule met U+00AB et U+00BB sur les cases de « ń » et « ż » : PHYS-114, 01/01/2027,
 * « ń … ż » dans le PDF. `\guillemotleft` et `\guillemotright` ont leur glyphe en T1 comme avec
 * les polices Unicode ; l'espace insécable du français suit (ou précède) le guillemet. Un texte
 * sans guillemet reste identique à l'octet près ; le code verbatim n'est pas touché.
 */
export function safeGuillemets(t: string): string {
  if (!/[«»]|\\(?:og|fg)(?![a-zA-Z])/.test(t)) return t;
  const fix = (x: string) => x
    // \og et \fg de babel-french (absent du préambule) : leur forme sûre tout de suite, sans compilation ratée.
    .replace(/\\og(?![a-zA-Z])(?:\{\})?\s*/g, "«").replace(/\s*\\fg(?![a-zA-Z])(?:\{\})?/g, "»")
    .replace(/«(?:[ \t\u00a0\u202f]|~)*/g, String.raw`\guillemotleft{}~`)
    .replace(/(?:[ \t\u00a0\u202f]|~)*»/g, String.raw`~\guillemotright{}`);
  let out = "";
  let last = 0;
  for (const m of t.matchAll(VERBATIM_SPAN)) {
    out += fix(t.slice(last, m.index!)) + m[0];
    last = m.index! + m[0].length;
  }
  return out + fix(t.slice(last));
}

/** `safeGuillemets` pour tout cours sauf cs-202, dont la sortie reste identique à l'octet. */
function quotes(t: string): string {
  return currentCourse() === DEFAULT_COURSE ? t : safeGuillemets(t);
}

/** Fin de l'argument `{…}` qui s'ouvre à `open` (accolades équilibrées, `\{` ignoré) ; -1 si non fermé. */
function closingBrace(t: string, open: number): number {
  let depth = 0;
  for (let i = open; i < t.length; i++) {
    const ch = t[i];
    if (ch === "\\") { i++; continue; }
    if (ch === "{") depth++;
    else if (ch === "}" && --depth === 0) return i;
  }
  return -1;
}

/**
 * Retire l'encadré `\callout{… FOR ALL STUDENTS …}` : il distingue les sections IN et SC de
 * CS-202 et n'a aucun sens ailleurs (prod du 13/11 : en anglais dans un examen en français).
 */
export function dropSectionCallouts(t: string): string {
  let out = "";
  let from = 0;
  for (let at = t.indexOf(String.raw`\callout{`); at >= 0; at = t.indexOf(String.raw`\callout{`, from)) {
    const end = closingBrace(t, at + String.raw`\callout`.length);
    if (end < 0) break;
    if (/FOR\s+ALL\s+STUDENTS/i.test(t.slice(at, end))) {
      out += t.slice(from, at);
      from = end + 1;
    } else {
      out += t.slice(from, end + 1);
      from = end + 1;
    }
  }
  return out + t.slice(from);
}

/**
 * Sous-questions numérotées d'après la question qui les porte. Le modèle écrit `\subq{1.1}`
 * sans connaître la place finale de son exercice (lots générés à part, tri par catégorie) :
 * prod du 13/11, sous-questions 1.1–1.5 sous la question 2.
 */
function renumberSubquestions(t: string, question: number): string {
  return t.replace(/\\subq\{\s*\d+\s*\.\s*(\d+)\s*\}/g, (_m, sub: string) => String.raw`\subq{${question}.${sub}}`);
}

/**
 * Indicatrice écrite en `\indic` (défini par latex/generic.tex) : `\mathbb{1}` d'amssymb rend un
 * glyphe cassé (prod du 13/11 : 𝟙[z>0] affiché comme ⊮), `\mathbbm` exige un paquet absent et
 * 𝟙 (U+1D7D9) n'existe pas dans les polices du PDF. Le groupe `{\indic}` garde un indice
 * (`\mathbb{1}_{z>0}`) accroché au symbole.
 */
function indicatorTex(t: string): string {
  return t
    .replace(/\\math(?:bbm|bb|ds)\s*(?:\{\s*1\s*\}|1(?![0-9]))/g, String.raw`{\indic}`)
    .replace(/\u{1D7D9}/gu, String.raw`\ensuremath{\indic}`);
}

/**
 * LaTeX du modèle pour un cours HORS CS-202, avant rendu (puces Markdown en vraies listes compris). CS-202 garde son texte tel quel
 * (empreinte canonique byte-identique, invariant n° 1).
 */
function courseTex(t: string, question: number): string {
  if (currentCourse() === DEFAULT_COURSE) return t;
  return markdownListsTex(indicatorTex(renumberSubquestions(dropSectionCallouts(t), question)));
}

/**
 * Construit le source .tex complet à partir d'un ExamSpec (corrigé en annexe optionnel). Une mise
 * en page d'annale (lib/exam-layout) réétiquette ses sous-questions, légendes, figures et
 * indications (lib/exam-layout-body) ; sans garde, le corrigé suit chaque exercice, son énoncé
 * redonné avec les points des sous-questions que l'énoncé cache.
 */
export async function renderExamTex(spec: ExamSpec, dateLabel: string, includeSolutions = true, layout?: ExamLayout): Promise<string> {
  const pdf = examPdf(layout ?? (await examLayout()));
  const qs = inExamOrder(spec.questions);
  let preamble = pdf.preamble(fs.readFileSync(path.join(LATEX_DIR, "preamble.tex"), "utf8"));
  const figPath = path.join(LATEX_DIR, "figures.tex");
  if (fs.existsSync(figPath)) preamble += "\n" + fs.readFileSync(figPath, "utf8");

  const parts = qs.map((q, i) => {
    const statement = unwrapLockedFigures(courseTex((q as any).statement_tex ?? "", i + 1));
    const solution = unwrapLockedFigures(courseTex((q as any).solution_tex ?? "", i + 1));
    return pdf.layout.source === "epfl" ? { statement, solution } : layoutExercise(pdf.layout, statement, solution, i + 1);
  });
  const head = (q: ExamQuestion, i: number) => String.raw`\examq{${i + 1}}{${texEscape(q.concept)}}{${qPoints(q)}}`;
  const keyAfter = pdf.layout.exercise.keyAfter && !!pdf.written.keyHead;

  const body = qs
    .map((q, i) =>
      [
        head(q, i),
        // l'énoncé contient lui-même les grilles de réponse (\packetgrid, \statesim, …) par sous-question
        parts[i].statement,
        ...(keyAfter && includeSolutions ? [pdf.written.keyHead!, parts[i].solution] : []),
      ].join("\n")
    )
    .join("\n\n");

  const solutions = [
    String.raw`\clearpage{\Large\textbf{${pdf.written.solutionsTitle}}}\par\vspace{6pt}\hrule\medskip`,
    ...qs.map((q, i) =>
      [
        pdf.written.solutionHead(i + 1, texEscape(q.concept), qPoints(q)),
        parts[i].solution,
      ].join("\n")
    ),
  ].join("\n\n");
  // Points cachés dans l'énoncé (\subq de l'annale) : le corrigé les montre (lib/exam-layout-pdf).
  const keyFlag = includeSolutions && pdf.layout.source !== "epfl" && !(pdf.layout.subq.title && pdf.layout.subq.points) ? String.raw`\ifdefined\cortexkeytrue\cortexkeytrue\fi` : "";

  return [
    preamble,
    ...pdf.chrome("written", dateLabel),
    String.raw`\begin{document}`,
    keyFlag,
    quotes(await pdf.cover({ form: "written", dateLabel, questions: qs, specDurationMin: spec.duration_min ?? null })),
    quotes(body),
    includeSolutions && !keyAfter ? quotes(solutions) : "",
    String.raw`\end{document}`,
  ].filter(Boolean).join("\n");
}

// ---------------- Compilation ----------------
/** Variables que le compilateur garde du serveur : binaires TeX, cache tectonic, polices, locale. */
const TEX_ENV_KEYS = new Set(["PATH", "HOME", "USER", "LOGNAME", "LANG", "LC_ALL", "LC_CTYPE", "TMPDIR", "TMP", "TEMP", "XDG_CACHE_HOME", "XDG_DATA_HOME", "XDG_CONFIG_HOME", "SOURCE_DATE_EPOCH"]);
const TEX_ENV_PREFIXES = ["TECTONIC_", "TEXMF", "FONTCONFIG_"];

/**
 * Environnement du compilateur LaTeX : la liste ci-dessus seulement, rien d'autre du serveur (clés
 * d'API, jetons, URL de base). Le source compilé porte du texte du modèle ; si une primitive passait
 * la garde, elle ne trouverait aucun secret à lire (relecture des menaces du 27/12/2026, S-5).
 * HOME reste celui du serveur : le cache de bundles de tectonic y vit (compilation hors ligne).
 */
export function texEnv(from: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env = {} as NodeJS.ProcessEnv; // les types de Next exigent NODE_ENV : absent ici, exprès
  for (const [k, v] of Object.entries(from)) {
    if (v !== undefined && (TEX_ENV_KEYS.has(k) || TEX_ENV_PREFIXES.some((p) => k.startsWith(p)))) env[k] = v;
  }
  return env;
}

function spawnP(bin: string, args: string[], cwd: string, timeoutMs: number): Promise<{ code: number | null; err: string }> {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(bin, args, { cwd, env: texEnv() });
    } catch (e: any) {
      return reject(Object.assign(new Error(String(e?.message ?? e)), { enoent: e?.code === "ENOENT" }));
    }
    let err = "";
    const t = setTimeout(() => { child.kill("SIGKILL"); reject(new Error("Compilation LaTeX : timeout.")); }, timeoutMs);
    child.on("error", (e: any) => { clearTimeout(t); reject(Object.assign(new Error(String(e?.message ?? e)), { enoent: e?.code === "ENOENT" })); });
    child.stderr.on("data", (d) => (err += d));
    child.stdout.on("data", () => {});
    child.on("close", (code) => { clearTimeout(t); resolve({ code, err }); });
  });
}

function texCandidates(): { bin: string; kind: "tectonic" | "pdflatex" }[] {
  const home = os.homedir();
  const c: { bin: string; kind: "tectonic" | "pdflatex" }[] = [];
  if (process.env.CORTEX_TEX_BIN) c.push({ bin: process.env.CORTEX_TEX_BIN, kind: process.env.CORTEX_TEX_BIN.includes("tectonic") ? "tectonic" : "pdflatex" });
  for (const p of ["tectonic", "/opt/homebrew/bin/tectonic", "/usr/local/bin/tectonic", path.join(home, ".cargo/bin/tectonic"), path.join(home, ".local/bin/tectonic")])
    c.push({ bin: p, kind: "tectonic" });
  for (const p of ["pdflatex", "/Library/TeX/texbin/pdflatex", "/usr/bin/pdflatex", "/usr/local/bin/pdflatex", "/opt/homebrew/bin/pdflatex"])
    c.push({ bin: p, kind: "pdflatex" });
  return c;
}

/** Compile <base>.tex (déjà écrit dans examsDir()) en <base>.pdf. Renvoie le nom du PDF ou throw. */
/** Un moteur LaTeX (tectonic ou pdflatex) est-il disponible ? (pré-check). */
export function texAvailable(): boolean {
  for (const { bin } of texCandidates()) {
    if (bin.includes("/")) { try { if (fs.existsSync(bin)) return true; } catch {} }
    else if (texAvailableOnPath(bin)) return true;
  }
  return false;
}

function texAvailableOnPath(bin: string): boolean {
  for (const d of (process.env.PATH ?? "").split(path.delimiter)) {
    try { if (d && fs.existsSync(path.join(d, bin))) return true; } catch {}
  }
  return false;
}

/** Le binaire tectonic supporte-t-il `--untrusted` ? (sondé une fois par binaire) */
const _untrusted = new Map<string, boolean>();
export function tectonicSupportsUntrusted(bin: string): boolean {
  const known = _untrusted.get(bin);
  if (known !== undefined) return known;
  let ok = false;
  try {
    const r = spawnSync(bin, ["--help"], { encoding: "utf8", timeout: 10_000, env: texEnv() });
    ok = /--untrusted/.test(`${r.stdout ?? ""}${r.stderr ?? ""}`);
  } catch { ok = false; }
  _untrusted.set(bin, ok);
  return ok;
}

/**
 * Arguments de tectonic. `--untrusted` désactive les fonctions connues comme
 * dangereuses (shell-escape) — le source a déjà passé lib/tex-guard, ceci est
 * la seconde barrière. Un tectonic qui ne le connaît pas (vieille version) n'est
 * jamais lancé sur un source (compileOnce passe au moteur suivant) ; le cas
 * `untrustedSupported: false` ne sert plus qu'au diagnostic des tests.
 */
export function tectonicArgs(tex: string, opts: { untrustedSupported: boolean }): string[] {
  return [...(opts.untrustedSupported ? ["--untrusted"] : []), "--chatter", "minimal", "--keep-logs", tex];
}

/** Encadré qui remplace une figure générée qui ne compilait pas. */
const DROPPED_FIGURE = "\\fbox{\\parbox{0.8\\linewidth}{\\centering\\small Figure retirée : elle ne se compilait pas.}}";

/**
 * Le document sans la figure (tikzpicture) qui contient la ligne `line` (1-based), remplacée par un
 * encadré ; null si la ligne n'est dans aucune figure. Banc moteur du 04/11/2026 (CS-202) : un nœud
 * d'arbre de processus généré (« Missing \endgroup inserted ») faisait tomber énoncé et corrigé.
 */
export function dropFailingFigure(tex: string, line: number): string | null {
  const lines = tex.split("\n");
  const at = line - 1;
  let begin = -1;
  for (let i = Math.min(at, lines.length - 1); i >= 0; i--) {
    if (/\\end\{tikzpicture\}/.test(lines[i]) && i < at) break;
    if (/\\begin\{tikzpicture\}/.test(lines[i])) { begin = i; break; }
  }
  if (begin < 0) return null;
  let end = -1;
  for (let i = Math.max(at, begin); i < lines.length; i++) if (/\\end\{tikzpicture\}/.test(lines[i])) { end = i; break; }
  if (end < 0) return null;
  // Seulement une figure qui occupe ses propres lignes : retirer une ligne de texte où une figure
  // est en ligne ôterait du contenu (le repli en texte simple de l'appelant s'en charge).
  if (end === begin || !/^\\begin\{tikzpicture\}(\[[^\]]*\])?$/.test(lines[begin].trim()) || lines[end].trim() !== "\\end{tikzpicture}") return null;
  return [...lines.slice(0, begin), DROPPED_FIGURE, ...lines.slice(end + 1)].join("\n");
}

/** Macros de babel-french que le modèle écrit, que le préambule (sans babel) ne définit pas. */
const FRENCH_MACROS: [RegExp, string][] = [
  // Pas « » en UTF-8 : la police T1 du préambule les imprime « ń » et « ż » (cf. safeGuillemets).
  [/\\og(\{\})?\s*/g, String.raw`\guillemotleft{}~`],
  [/\s*\\fg(\{\})?/g, String.raw`~\guillemotright{}`],
  [/\\iere(\{\})?/g, "\\textsuperscript{re}"],
  [/\\ier(\{\})?/g, "\\textsuperscript{er}"],
  [/\\ieme(\{\})?/g, "\\textsuperscript{e}"],
  [/\\up\{([^{}]*)\}/g, "\\textsuperscript{$1}"],
  [/\\nombre\{([^{}]*)\}/g, "$1"],
  [/\\bsc\{([^{}]*)\}/g, "\\textsc{$1}"],
];
const FRENCH_MACRO = /\\(og|fg|iere|ier|ieme|up|nombre|bsc)(?![a-zA-Z])/;

/**
 * Le document où les macros de babel-french sont remplacées par leur équivalent, si la ligne
 * fautive en contient une ; null sinon. Banc moteur du 04/11/2026 (synth-written12) : « \og » non
 * défini, ligne 375 : douze exercices livrés sans PDF. Le préambule partagé reste intact (le rendu
 * de CS-202 est épinglé octet pour octet).
 */
export function repairFrenchMacros(tex: string, line: number): string | null {
  if (!FRENCH_MACRO.test(tex.split("\n")[line - 1] ?? "")) return null;
  return FRENCH_MACROS.reduce((t, [re, to]) => t.replace(re, to), tex);
}

const TEXTTT = /\\texttt\{[^{}]*\}/g;
const BARE_UNDERSCORE = /(?<!\\)_/;

/**
 * Le document où les « _ » nus de \texttt{…} sont échappés, si la ligne fautive en contient un ;
 * null sinon. Hors maths, « _ » arrête LaTeX (« Missing $ inserted ») : banc moteur du 15/11/2026
 * (cs-202-ecrit), \texttt{lseek(fd2, -2, SEEK_CUR)}, cinq exercices livrés sans PDF.
 */
export function repairTextttUnderscores(tex: string, line: number): string | null {
  const codes = (tex.split("\n")[line - 1] ?? "").match(TEXTTT) ?? [];
  if (!codes.some((c) => BARE_UNDERSCORE.test(c))) return null;
  return tex.replace(TEXTTT, (c) => c.replace(new RegExp(BARE_UNDERSCORE, "g"), "\\_"));
}

const BARE_PERCENT = /(?<!\\)%/;

/**
 * Le document où les « % » nus de \texttt{…} sont échappés, s'il y en a ; null sinon. Le « % » met la
 * fin de la ligne en commentaire, \texttt ne se ferme plus et l'erreur tombe en fin de fichier (« File
 * ended while scanning use of \texttt ») : la ligne fautive ne le désigne pas. Banc exam-cout du
 * 17/11/2026 (cs-202-ecrit), \texttt{printf("%s", p17->msg);} : examen livré sans PDF.
 */
export function repairTextttPercents(tex: string): string | null {
  if (!(tex.match(TEXTTT) ?? []).some((c) => BARE_PERCENT.test(c))) return null;
  return tex.replace(TEXTTT, (c) => c.replace(new RegExp(BARE_PERCENT, "g"), "\\%"));
}

/** Point médian d'écriture inclusive tapé en \cdot (mode maths) : « étudiant\cdot es », « chacun\cdot e ». */
const INCLUSIVE_CDOT = /(?<=\p{L})\\cdot\s*(?=(?:e|es|ne|nes|le|les|rice|rices|euse|euses|s)(?!\p{L}))/gu;
const INLINE_MATH = /(\$[^$]*\$)/;

/**
 * Le document où l'écriture inclusive en \cdot hors maths devient un point médian de texte, si la ligne
 * fautive en contient ; null sinon (« Missing $ inserted »). Les maths en ligne ($p \cdot e$) restent
 * telles quelles. Banc exam-cout du 17/11/2026 (cs-202-ecrit) : « trois étudiant\cdot es », examen sans PDF.
 */
export function repairInclusiveCdot(tex: string, line: number): string | null {
  const outsideMath = (l: string) => l.split(INLINE_MATH).filter((_, i) => i % 2 === 0).join(" ");
  if (!new RegExp(INCLUSIVE_CDOT).test(outsideMath(tex.split("\n")[line - 1] ?? ""))) return null;
  return tex.split("\n").map((l) => l.split(INLINE_MATH).map((part, i) => (i % 2 ? part : part.replace(INCLUSIVE_CDOT, "\\textperiodcentered{}"))).join("")).join("\n");
}

/** Code verbatim (listings, verbatim, \verb, \lstinline) : un « \n » y est du code, jamais touché. */
const VERBATIM = /(\\begin\{(lstlisting|verbatim|Verbatim|minted)\}[\s\S]*?\\end\{\2\}|\\(?:verb|lstinline)(\S)[\s\S]*?\3)/;
/** Les vraies macros en \n… (LaTeX, amssymb) : tout autre « \n » suivi de lettres est un retour à la ligne tapé. */
const N_MACROS = new Set(("newline newpage noindent nobreak nolinebreak nopagebreak normalsize normalfont normalcolor nonumber " +
  "null number numexpr numberwithin newcommand newenvironment newtheorem newlength newcounter newblock nocite nolimits " +
  "nointerlineskip nonfrenchspacing nameref nu ne neq neg not notin ni nmid nabla natural nearrow nwarrow nexists " +
  "nleq ngeq nless ngtr nsim ncong nsubset nsubseteq nsupseteq nparallel nvdash nleftarrow nrightarrow nleftrightarrow " +
  "node needspace newif newsavebox newcolumntype newgeometry nobreakspace nolinkurl nopar numberline nicefrac nombre " +
  "num numlist numrange").split(" "));
/** Macros en \n… que le document définit lui-même (préambule partagé : \nrowsnum, \nrowsblank…). */
const definedNMacros = (tex: string) => new Set([...tex.matchAll(/\\(?:(?:re)?newcommand\*?\{?|def|let|newlength\{?|newif)\\(n[A-Za-z]+)/g)].map((m) => m[1]));
/** « \n » littéral (le nom de macro qui suit n'en est pas une : « \nIl », « \na) », « \n\n »). */
const LITERAL_NEWLINE = /\\n([A-Za-z]*)/g;
const newlineOrMacroIn = (defined: Set<string>) => (m: string, name: string) => (name && (N_MACROS.has(`n${name}`) || defined.has(`n${name}`)) ? m : `\n${name}`);

/**
 * Le document où les « \n » littéraux deviennent des retours à la ligne (dans \texttt : « \n » écrit), si la
 * ligne fautive en contient ; null sinon. Un « \n » échappé deux fois dans le JSON arrive en macro inconnue
 * (« Undefined control sequence ») : banc exam-cout du 17/11/2026 (cs-202-ecrit), 3 examens sur 8 sans PDF.
 */
export function repairLiteralNewlines(tex: string, line: number): string | null {
  const newlineOrMacro = newlineOrMacroIn(definedNMacros(tex));
  const literal = [...(tex.split("\n")[line - 1] ?? "").matchAll(LITERAL_NEWLINE)].some(([m, name]) => newlineOrMacro(m, name) !== m);
  if (!literal) return null;
  const parts = tex.split(VERBATIM);
  // split avec groupes : [texte, bloc, nom d'environnement, délimiteur, texte, …]
  return parts.map((part, i) => {
    if (i % 4 !== 0 || part === undefined) return i % 4 === 1 ? part : "";
    return part
      .replace(TEXTTT, (c) => c.replace(LITERAL_NEWLINE, (m, name: string) => (newlineOrMacro(m, name) === m ? m : `\\textbackslash{}n${name}`)))
      .replace(LITERAL_NEWLINE, newlineOrMacro);
  }).join("");
}

const CANCEL = /\\(?:x|b)?cancel(?:to)?\{/;

/**
 * Le document avec le paquet cancel chargé, s'il emploie \cancel, \xcancel, \bcancel ou \cancelto sans
 * lui ; null sinon. Banc exam-cout du 17/11/2026 (cs-202-ecrit) : \xcancel{non utilisée} dans un tableau.
 */
/**
 * « Missing $ inserted » : une formule écrite hors des maths (« x_{t+1} converge », « \frac{a}{b} »
 * dans une phrase). Ses formules sans délimiteurs, reconnues comme dans le texte des QCM
 * (lib/tex-rich), passent entre $…$ sur la ligne fautive ; sinon toute la question ouverte
 * partait en texte simple, formules effacées (signalé le 22/11/2026).
 */
export function repairBareFormulas(tex: string, line: number, log: string): string | null {
  if (!/Missing \$ inserted/.test(log)) return null;
  const lines = tex.split("\n");
  const fixed = lines[line - 1] === undefined ? null : wrapBareFormulas(lines[line - 1]);
  if (fixed === null) return null;
  lines[line - 1] = fixed;
  return lines.join("\n");
}

export function repairCancelPackage(tex: string): string | null {
  if (!CANCEL.test(tex) || /\\usepackage(\[[^\]]*\])?\{[^}]*\bcancel\b[^}]*\}/.test(tex) || !BEGIN_DOCUMENT.test(tex)) return null;
  return tex.replace(BEGIN_DOCUMENT, "\\usepackage{cancel}\n\\begin{document}");
}

/** \begin{document} en début de ligne : le préambule partagé le cite aussi dans un commentaire. */
const BEGIN_DOCUMENT = /^\\begin\{document\}/m;
/** Police Unicode déjà chargée (withUnicodeFonts, ou un repli d'une compilation précédente). */
const FONTSPEC = /\\usepackage(\[[^\]]*\])?\{fontspec\}/;

/** Caractères que les polices CJK du bundle couvrent (chinois, kana japonais, ponctuation pleine chasse). */
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\u3000-\u303F\uFF00-\uFFEF]/u;
/** Hangul : xeCJK le traite comme du CJK, mais Fandol n'en a pas les glyphes (latex/hangul-fonts.tex). */
const HANGUL = /\p{Script=Hangul}/u;

/**
 * Blocs de polices de latex/, dans l'ordre de chargement, chacun avec les écritures qui le demandent.
 * Le Dockerfile les préchauffe tous dans le cache tectonic (compilation hors ligne).
 */
const FONT_BLOCKS: { file: string; needed: (printed: string) => boolean }[] = [
  { file: "unicode-fonts.tex", needed: () => true },
  { file: "cjk-fonts.tex", needed: (p) => CJK.test(p) || HANGUL.test(p) },
  { file: "hangul-fonts.tex", needed: (p) => HANGUL.test(p) },
  { file: "rtl.tex", needed: (p) => rightToLeftScripts(p).hebrew || rightToLeftScripts(p).arabic },
  { file: "hebrew-fonts.tex", needed: (p) => rightToLeftScripts(p).hebrew },
  { file: "arabic-fonts.tex", needed: (p) => rightToLeftScripts(p).arabic },
];

/**
 * Le document avec une police Unicode s'il imprime une écriture au-delà de Latin-1 (cyrillique, grec,
 * chinois, coréen, hébreu, arabe…) : le préambule (T1 + Latin Modern) n'en a pas les glyphes, ils
 * sortaient blancs ou étaient effacés en amont. L'hébreu et l'arabe sont en plus balisés pour se lire
 * de droite à gauche (lib/tex-bidi). Seul tectonic (XeTeX) sait charger ces polices ; un document en
 * Latin-1 ne change pas (empreintes des PDF existants, CS-202 compris).
 */
export function withUnicodeFonts(tex: string): string {
  if (FONTSPEC.test(tex) || !BEGIN_DOCUMENT.test(tex)) return tex;
  const printed = tex.replace(/(^|[^\\])%.*$/gm, "$1"); // les commentaires ne s'impriment pas
  if (!/[^\x00-\xFF]/u.test(printed)) return tex;
  const blocks = FONT_BLOCKS.filter((b) => b.needed(printed)).map((b) => fontBlock(b.file));
  // Le préambule aussi : en-tête et pied de page (nom du cours, cf. layoutChrome) y sont définis,
  // et ne s'impriment qu'au fil des pages, une fois les macros des blocs chargées.
  const rtl = rightToLeftScripts(printed);
  const marked = rtl.hebrew || rtl.arabic ? markRightToLeft(tex) : tex;
  const at = BEGIN_DOCUMENT.exec(marked)!.index;
  return `${marked.slice(0, at)}${blocks.join("")}${marked.slice(at)}`;
}

const fontBlock = (f: string) => fs.readFileSync(path.join(LATEX_DIR, f), "utf8");

/** Le source sans les polices ni le balisage bidi de `withUnicodeFonts` : pdflatex ne les lit pas (il imprime ces lettres en blanc). */
export function withoutUnicodeFonts(tex: string): string {
  return unmarkRightToLeft([...FONT_BLOCKS].reverse().map((b) => fontBlock(b.file)).reduce((t, b) => t.split(b).join(""), tex));
}

/** Ligne fautive d'une compilation : « error: x.tex:648: … » (tectonic) ou « l.648 » (journal pdflatex). */
export function failingLine(text: string): number | null {
  // Les avertissements (« warning: x.tex:85: Underfull… ») précèdent l'erreur : seule la ligne « error: » compte.
  const m = /^error: [^\n]*?\.tex:(\d+):/m.exec(text) ?? /^l\.(\d+)/m.exec(text);
  return m ? Number(m[1]) : null;
}

export async function compileExamPdf(base: string): Promise<string> {
  // Une figure générée qui ne compile pas est retirée (encadré), des macros de babel-french sont
  // remplacées, les « _ » et « % » nus de \texttt échappés, l'écriture inclusive en \cdot hors maths
  // remise en texte, les « \n » littéraux remis en retours à la ligne, une formule hors maths mise
  // entre dollars, le paquet cancel chargé, puis on
  // recompile (6 fois au plus : un même examen cumule plusieurs de ces défauts).
  for (let attempt = 0; ; attempt++) {
    try {
      return await compileOnce(base);
    } catch (e) {
      const texAbs = path.join(examsDir(), `${base}.tex`);
      const log = `${(e as { raw?: string }).raw ?? ""}\n${readLog(base)}`;
      const line = failingLine(log);
      const src = attempt < 6 && fs.existsSync(texAbs) ? fs.readFileSync(texAbs, "utf8") : null;
      const atLine = src && line ? dropFailingFigure(src, line) ?? repairFrenchMacros(src, line) ?? repairTextttUnderscores(src, line) ?? repairInclusiveCdot(src, line) ?? repairLiteralNewlines(src, line) ?? repairBareFormulas(src, line, log) : null;
      // « % » nu dans \texttt (l'erreur tombe en fin de fichier) et paquet cancel manquant (l'erreur
      // est signalée dans la macro qui l'emploie) : la ligne fautive ne les désigne pas.
      const fixed = atLine ?? (src ? repairTextttPercents(src) ?? repairCancelPackage(src) : null);
      if (!fixed) throw publicCompileError(base, e as Error & { detail?: string }, line);
      // La garde ne lisait que le premier état du fichier (S-4) : une réparation retire du texte et
      // peut recoller deux morceaux (« \in\nombre{}put » → « \input »). Tout motif dangereux qu'elle
      // ajoute fait refuser le source, avant toute réécriture ou compilation. (Delta plutôt
      // qu'assertTexSafe : les appelants de prod ont gardé le source d'origine, donc delta = garde
      // complète ; les sources de test et de scripts, non gardés, gardent leurs réparations.)
      const before = new Set(findTexHazards(src!));
      const added = findTexHazards(fixed).filter((h) => !before.has(h));
      if (added.length) {
        console.error(`[latex] ${base}.tex : réparation refusée, elle ajoutait ${added.join(", ")}`);
        throw new TexHazardError(added);
      }
      fs.writeFileSync(texAbs, fixed);
    }
  }
}

/**
 * L'erreur qui sort du module : elle finit dans l'interface (repli HTML, étapes du job, route
 * « Régénérer le PDF »). Le journal LaTeX cite le texte de la ligne fautive, donc celui d'un
 * fichier lu par un source piégé (audit du 14/11/2026, 🔴 1) : il reste dans les logs serveur
 * et dans le .log du dossier ; l'utilisateur ne reçoit que la nature de la panne et la ligne.
 */
function publicCompileError(base: string, e: Error & { detail?: string }, line: number | null): Error {
  if (!e.detail) return e; // aucun moteur, délai dépassé : rien du journal dans le message
  console.error(`[latex] ${base}.tex non compilé :`, e.detail);
  // La nature de la panne voyage à côté du message (Sentry, avertissement du PDF), jamais dedans
  const { kind, command } = texFailure(readLog(base) || e.detail);
  return Object.assign(new Error(`Échec compilation LaTeX${line ? ` (ligne ${line} du source)` : ""}.`), { texKind: kind, texCommand: command });
}

/** En-têtes « ! … » de TeX repris tels quels ; tout autre (un \errmessage peut citer du texte) devient « autre erreur TeX ». */
const TEX_KINDS = new Set([
  "Undefined control sequence", "Missing $ inserted", "Missing { inserted", "Missing } inserted", "Extra }, or forgotten $",
  "Extra }, or forgotten \\right", "Missing \\right. inserted", "Extra \\right", "Limit controls must follow a math operator",
  "Double superscript", "Double subscript", "Misplaced alignment tab character &", "Missing number, treated as zero",
  "Illegal unit of measure (pt inserted)", "Display math should end with $$", "Argument of \\frac has an extra }",
  "Bad math environment delimiter", "Text line contains an invalid character", "TeX capacity exceeded, sorry",
  "Missing \\endcsname inserted", "Misplaced \\cr", "Misplaced \\noalign",
]);

/**
 * Nature d'un échec TeX, sans rien du texte de la ligne fautive : l'en-tête « ! … » s'il est dans
 * TEX_KINDS, et pour une commande inconnue son nom, lu au bout de la ligne « l.N » (TeX la coupe
 * juste après). C'est ce qui manquait au repli « formules en texte » du 02/12/2026 : la cause était perdue.
 */
export function texFailure(log: string): { kind?: string; command?: string } {
  const head = /^! (.+?)\.?$/m.exec(log)?.[1]?.trim();
  const kind = head ? (TEX_KINDS.has(head) ? head : "autre erreur TeX") : undefined;
  const at = kind === "Undefined control sequence" ? /^l\.\d+ .*?(\\[A-Za-z@]{1,40})$/m.exec(log)?.[1] : undefined;
  return { ...(kind ? { kind } : {}), ...(at ? { command: at } : {}) };
}

async function compileOnce(base: string): Promise<string> {
  const tex = `${base}.tex`;
  const pdf = `${base}.pdf`;
  const pdfAbs = path.join(examsDir(), pdf);
  let raw = "";
  let lastErr = "Aucun moteur LaTeX trouvé (installe tectonic : brew install tectonic).";
  let detail = ""; // journal ou stderr du moteur : jamais dans le message (cf. publicCompileError)
  for (const { bin, kind } of texCandidates()) {
    try {
      // Le source de ce moteur : polices Unicode pour tectonic, aucune pour pdflatex.
      const texAbs = path.join(examsDir(), tex);
      const src = fs.existsSync(texAbs) ? fs.readFileSync(texAbs, "utf8") : null;
      const forEngine = src === null ? null : kind === "tectonic" ? withUnicodeFonts(src) : withoutUnicodeFonts(src);
      if (forEngine !== null && forEngine !== src) fs.writeFileSync(texAbs, forEngine);
      if (kind === "tectonic") {
        if (!tectonicSupportsUntrusted(bin)) {
          // Refus plutôt que compilation sans seconde barrière (S-5) : un binaire absent répond
          // aussi « non » à la sonde, d'où le message seulement s'il existe.
          if (bin.includes("/") ? fs.existsSync(bin) : texAvailableOnPath(bin)) {
            lastErr = `${bin} ne connaît pas --untrusted (version trop ancienne) : compilation refusée, mets tectonic à jour.`;
            console.error(`[latex] ${lastErr}`);
          }
          continue;
        }
        const r = await spawnP(bin, tectonicArgs(tex, { untrustedSupported: true }), examsDir(), 240_000);
        if (r.code === 0 && fs.existsSync(pdfAbs)) return pdf;
        raw = r.err ?? "";
        detail = tailLog(base) || r.err || `tectonic code ${r.code}`;
      } else {
        // pdflatex : 2 passes (header/page refs)
        // -no-shell-escape explicite : ne dépend pas du texmf.cnf de la machine (S-5).
        const a = ["-no-shell-escape", "-interaction=nonstopmode", "-halt-on-error", tex];
        const r1 = await spawnP(bin, a, examsDir(), 120_000);
        if (r1.code === 0) await spawnP(bin, a, examsDir(), 120_000);
        if (fs.existsSync(pdfAbs) && r1.code === 0) return pdf;
        detail = tailLog(base) || `pdflatex code ${r1.code}`;
      }
    } catch (e: any) {
      if (e?.enoent) continue; // binaire absent → essaie le suivant
      lastErr = String(e?.message ?? e);
      detail = "";
    }
  }
  throw Object.assign(new Error(`Échec compilation LaTeX.${detail ? "" : ` ${lastErr}`}`), { raw, detail });
}

function readLog(base: string): string {
  const log = path.join(examsDir(), `${base}.log`);
  return fs.existsSync(log) ? fs.readFileSync(log, "utf8") : "";
}

/** Bruit du paquet qrcode, pris pour des erreurs (« Error-correction level increased from M to Q »). */
const QR_NOISE = /Error-correction level|errorblock|error block|Splitting off block/i;

function tailLog(base: string): string {
  const lines = readLog(base).split("\n").filter((l) => /^!|error|Undefined|Runaway/i.test(l) && !QR_NOISE.test(l));
  return lines.slice(0, 8).join(" | ").slice(0, 800);
}

// ---------------- Repli HTML LISIBLE (quand la compilation LaTeX échoue) ----------------

/** Accent LaTeX du texte → accent combinant (forme NFC ensuite). */
const TEX_ACCENTS: Record<string, string> = { "'": "\u0301", "`": "\u0300", "^": "\u0302", '"': "\u0308", "~": "\u0303", "=": "\u0304", ".": "\u0307" };

const escHtml = (s: string) => (s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Remplace \cmd{...} (accolades ÉQUILIBRÉES, contenu nestable) par wrap(contenu). */
function replaceBalanced(src: string, cmd: string, wrap: (inner: string) => string): string {
  const needle = cmd + "{";
  let out = "";
  let i = 0;
  for (;;) {
    const k = src.indexOf(needle, i);
    if (k < 0) return out + src.slice(i);
    out += src.slice(i, k);
    let depth = 0;
    let end = -1;
    for (let p = k + cmd.length; p < src.length; p++) {
      if (src[p] === "{") depth++;
      else if (src[p] === "}" && --depth === 0) { end = p; break; }
    }
    if (end < 0) return out + src.slice(k);
    out += wrap(src.slice(k + cmd.length + 1, end));
    i = end + 1;
  }
}

const CIRCLED = "⓪①②③④⑤⑥⑦⑧⑨";

/** Groupe {…} équilibré qui s'ouvre en src[i] (espaces sautés) ; null s'il n'y en a pas ou s'il n'est pas fermé. */
function readGroup(src: string, i: number): { inner: string; end: number } | null {
  while (src[i] === " " || src[i] === "\n" || src[i] === "\t") i++;
  if (src[i] !== "{") return null;
  let depth = 0;
  for (let p = i; p < src.length; p++) {
    if (src[p] === "\\") { p++; continue; } // \{ et \} échappés
    if (src[p] === "{") depth++;
    else if (src[p] === "}" && --depth === 0) return { inner: src.slice(i + 1, p), end: p + 1 };
  }
  return null;
}

/**
 * Découpe un corps de tableau au niveau supérieur, sur `&` (cellules) ou `\\` (lignes) : jamais
 * dans des accolades, des maths $…$ ou un environnement imbriqué (pmatrix, tabular…), ni sur `\&`.
 */
function splitTop(src: string, sep: "&" | "\\\\"): string[] {
  const parts: string[] = [];
  let braces = 0, envs = 0, math = false, start = 0;
  const top = () => braces === 0 && envs === 0 && !math;
  for (let p = 0; p < src.length; p++) {
    const c = src[p];
    if (c === "\\") {
      if (src.startsWith("\\begin{", p)) envs++;
      else if (src.startsWith("\\end{", p)) envs = Math.max(0, envs - 1);
      else if (sep === "\\\\" && src[p + 1] === "\\" && top()) { parts.push(src.slice(start, p)); start = p + 2; }
      p++; // commande, ou caractère échappé (\&, \$, \{)
      continue;
    }
    if (c === "{") braces++;
    else if (c === "}") braces = Math.max(0, braces - 1);
    else if (c === "$") math = !math;
    else if (c === "&" && sep === "&" && top()) { parts.push(src.slice(start, p)); start = p + 1; }
  }
  parts.push(src.slice(start));
  return parts;
}

/** Remplace chaque environnement tabular (fin appariée, imbrications comprises) par render(corps). */
function replaceTabulars(src: string, render: (body: string) => string): string {
  const OPEN = "\\begin{tabular}", CLOSE = "\\end{tabular}";
  let out = "";
  let i = 0;
  for (;;) {
    const k = src.indexOf(OPEN, i);
    if (k < 0) return out + src.slice(i);
    let p = k + OPEN.length;
    const pos = /^\[[^\]]*\]/.exec(src.slice(p)); // [t], [b]…
    if (pos) p += pos[0].length;
    const cols = readGroup(src, p); // {|c|p{3cm}|…}
    if (!cols) return out + src.slice(i);
    let depth = 1, q = cols.end, end = -1;
    while (end < 0) {
      const o = src.indexOf(OPEN, q), c = src.indexOf(CLOSE, q);
      if (c < 0) break;
      if (o >= 0 && o < c) { depth++; q = o + OPEN.length; }
      else if (--depth === 0) end = c;
      else q = c + CLOSE.length;
    }
    if (end < 0) return out + src.slice(i);
    out += src.slice(i, k) + render(src.slice(cols.end, end));
    i = end + CLOSE.length;
  }
}

/** Corps d'un `tabular` → <table> ; chaque cellule est rendue comme le texte courant (renderCell). */
function tabularToHtml(body: string, renderCell: (tex: string) => string): string {
  const rows = splitTop(body.replace(/\\(hline|toprule|midrule|bottomrule)\b|\\cline\{[^}]*\}/g, ""), "\\\\")
    .map((row) => row.replace(/^\s*\[[^\]]*\]/, "").trim()) // « \\[2pt] » : espacement de ligne
    .filter(Boolean);
  if (!rows.length) return "";
  const cell = (c: string) => {
    const multi = /^\\multicolumn\b/.exec(c);
    const span = multi && readGroup(c, multi[0].length);
    const fmt = span && readGroup(c, span.end);
    const content = fmt && readGroup(c, fmt.end);
    return span && content && /^\d+$/.test(span.inner.trim())
      ? `<td colspan="${span.inner.trim()}">${renderCell(content.inner)}</td>`
      : `<td>${renderCell(c)}</td>`;
  };
  const tr = (row: string) => `<tr>${splitTop(row, "&").map((c) => cell(c.trim())).join("")}</tr>`;
  return `<div class="tab"><table><tbody>${rows.map(tr).join("")}</tbody></table></div>`;
}

/**
 * Convertit le LaTeX du modèle en HTML basique LISIBLE. Repli best-effort (PAS un rendu
 * fidèle) : code en <pre>, gras/italique/code inline, listes, sous-questions en titres,
 * notes à la place des figures/grilles. Le vrai rendu reste le PDF.
 * `katex` : formules sûres composées par KaTeX (questions ouvertes de /mock, affichées par
 * `SafeHtml math`) ; sans lui, le rendu <em> d'avant (repli HTML autonome de l'examen écrit).
 */
export function texToHtml(tex: string, { katex = false }: { katex?: boolean } = {}): string {
  return renderTex(tex, 0, katex);
}

function renderTex(tex: string, level: number, katex = false): string {
  let t = tex ?? "";
  const stash: string[] = [];
  // sentinelle impossible dans du LaTeX, survit a escHtml -> zero collision. Une par niveau : le rendu
  // imbriqué d'une cellule de tableau laisse intacts les jetons du niveau parent (code déjà mis de côté).
  const NUL = String.fromCharCode(level);
  const keep = (html: string) => `${NUL}${stash.push(html) - 1}${NUL}`;

  // blocs préservés (code, tableaux) ou remplacés par une note (figures/grilles non rendables en HTML)
  t = t.replace(/\\begin\{lstlisting\}(?:\[[^\]]*\])?\n?([\s\S]*?)\\end\{lstlisting\}/g, (_, c) => keep(`<pre class="code">${escHtml(c.replace(/\s+$/, ""))}</pre>`));
  t = t.replace(/\\begin\{verbatim\}\n?([\s\S]*?)\\end\{verbatim\}/g, (_, c) => keep(`<pre class="code">${escHtml(c.replace(/\s+$/, ""))}</pre>`));
  t = replaceTabulars(t, (body) => keep(tabularToHtml(body, (cell) => renderTex(cell, level + 1, katex))));
  t = t.replace(/\\begin\{tikzpicture\}[\s\S]*?\\end\{tikzpicture\}/g, () => keep(`<div class="fig">⬚ figure TikZ : visible uniquement dans le PDF</div>`));
  t = t.replace(/\\begin\{examproctree\}[\s\S]*?\\end\{examproctree\}/g, () => keep(`<div class="fig">⬚ arbre de processus (fork/exec) : visible uniquement dans le PDF</div>`));
  t = t.replace(/\\tcpladder(\{[^{}]*\}){0,6}/g, () => keep(`<div class="fig">⬚ diagramme TCP en échelle (window/cwnd/ssthresh/état + handshake) : à tracer sur papier</div>`));
  t = t.replace(/\\examtopo\b/g, () => keep(`<div class="fig">⬚ Figure : topologie canonique 2-AS (R1–R4, SW1/SW2, clusters A/B/C/D, B1=DNS, D1=d1.epfl.ch, coûts/débits, cloud Internet)</div>`));
  t = t.replace(/\\examinode\b/g, () => keep(`<div class="fig">⬚ Figure : inode v6 (addr[0..7], single/double-indirect → index → data)</div>`));
  t = t.replace(/\\examstates\b/g, () => keep(`<div class="fig">⬚ Figure : états de processus (Running/Ready/Blocked + transitions)</div>`));
  t = t.replace(/\\(packetgrid|statesim|diskgrid|forwardgrid|rulelines)\{(\d+)\}/g, (_, k, n) => keep(`<div class="grid">✎ grille de réponse (${k}, ${n} lignes) : réponds sur papier</div>`));
  // KaTeX : une formule sûre est mise de côté composée, détachée ou non ; refusée, elle suit le rendu <em> ci-dessous
  const composed = (whole: string, m: string, display: boolean) => {
    const html = katex ? formulaHtml(m, display) : null;
    return html === null ? whole : keep(html);
  };
  // equation/align : une formule détachée par ligne (« \\ »), sans les & d'alignement ; une ligne refusée → tout l'environnement suit le repli
  t = t.replace(/\\begin\{(equation|align|gather|multline|eqnarray|displaymath)(\*?)\}([\s\S]*?)\\end\{\1\2\}/g, (w, _e, _s, m: string) => {
    const lines = m.split(/\\\\(?:\[[^\]]*\])?/).map((l) => l.replace(/(?<!\\)&/g, " ").trim()).filter(Boolean);
    const html = katex && lines.length ? lines.map((l) => formulaHtml(l, true)) : [null];
    return html.every((h) => h !== null) ? keep(html.join("")) : w;
  });
  // formules hors maths et puces Markdown, comme le PDF les compose (lib/tex-rich)
  t = markdownListsTex(wrapBareFormulasTex(t));
  t = t.replace(/\\\$/g, () => keep("$")); // dollar littéral ≠ délimiteur math
  t = t.replace(/\$\$([\s\S]+?)\$\$/g, (w, m: string) => composed(w, m, true));
  t = t.replace(/(?<!\\)\\\[([\s\S]+?)\\\]/g, (w, m: string) => composed(w, m, true));
  // Maths hors ligne ramenées à $…$ : $$…$$, \[…\], \(…\) et equation/align (sans les & d'alignement).
  // « \\[2pt] » (saut de ligne) n'ouvre pas de maths.
  t = t.replace(/\\begin\{(equation|align|gather|multline|eqnarray|displaymath|math)(\*?)\}([\s\S]*?)\\end\{\1\2\}/g, (_, _e, _s, m: string) => `$${m.replace(/(?<!\\)&/g, " ")}$`);
  t = t.replace(/\$\$([\s\S]+?)\$\$/g, (_, m: string) => `$${m}$`);
  t = t.replace(/(?<!\\)\\\[([\s\S]+?)\\\]/g, (_, m: string) => `$${m}$`);
  t = t.replace(/(?<!\\)\\\(([\s\S]+?)\\\)/g, (_, m: string) => `$${m}$`);
  t = t.replace(/\$([^$]+)\$/g, (w, m: string) => composed(w, m, false));
  t = t.replace(/\\([{}])/g, (_, b: string) => keep(b)); // accolades d'ensemble \{1, 2\} : gardées à l'écran (après KaTeX, qui les lit)

  // échappe le texte courant
  t = escHtml(t);
  // accents et guillemets du texte LaTeX (\'e, \^o, \c{c}, ``…'', \og … \fg) : sinon la barre oblique restait à l'écran
  t = t.replace(/\\(['`^"~=.])\s*(?:\{([a-zA-Z])\}|([a-zA-Z]))/g, (_, a: string, x?: string, y?: string) => `${x ?? y}${TEX_ACCENTS[a]}`.normalize("NFC"));
  t = t.replace(/\\c\s*\{([cCsStT])\}/g, (_, l: string) => `${l}\u0327`.normalize("NFC"));
  t = t.replace(/``([\s\S]*?)''/g, "“$1”");
  t = t.replace(/\\og\b(?:\{\})?\s*/g, "« ").replace(/\s*\\fg\b(?:\{\})?/g, " »");
  // ligatures LaTeX des tirets (« --- » → —, « -- » → –), sinon « --- » s'affiche tel quel ;
  // jamais dans les maths ni dans le code (\texttt{i--}, \verb|--x| restent tels quels, comme dans le PDF)
  t = t.replace(/(\$\$[\s\S]*?\$\$|\$[^$]*\$|\\texttt\{[^{}]*\}|\\verb(\S)[\s\S]*?\2)|---|--/g, (m, verbatim) => verbatim ?? (m === "---" ? "—" : "–"));

  // macros inline
  t = t.replace(new RegExp(String.raw`\\subq\{([^{}]*)\}${TEX_ARG}\{([^{}]*)\}`, "g"), `<h3>$1 · $2 <span class="pts">[$3 pts]</span></h3>`);
  for (let pass = 0; pass < 3; pass++) {
    t = replaceBalanced(t, "\\callout", (x) => `<div class="callout">${x}</div>`);
    t = replaceBalanced(t, "\\textbf", (x) => `<b>${x}</b>`);
    t = replaceBalanced(t, "\\textit", (x) => `<i>${x}</i>`);
    t = replaceBalanced(t, "\\emph", (x) => `<i>${x}</i>`);
    t = replaceBalanced(t, "\\texttt", (x) => `<code>${x}</code>`);
    t = replaceBalanced(t, "\\underline", (x) => `<u>${x}</u>`);
    t = replaceBalanced(t, "\\figcaption", (x) => `<p class="caption">${x}</p>`);
  }
  t = t.replace(/\\cn\{(\d)\}/g, (_, d) => CIRCLED[+d] ?? `(${d})`);

  // math inline : $...$ → italique + exposants/indices/symboles basiques
  // (relations, flèches, grec, fonctions, fractions : lib/tex-symbols ; une macro inconnue n'efface plus le symbole)
  t = t.replace(/\$([^$]+)\$/g, (_, m: string) =>
    `<em>${texMathSymbols(m)
      .replace(/\^\{([^}]*)\}/g, "<sup>$1</sup>")
      .replace(/_\{([^}]*)\}/g, "<sub>$1</sub>")
      .replace(/\^([\p{L}\p{N}])/gu, "<sup>$1</sup>")
      .replace(/_([\p{L}\p{N}])/gu, "<sub>$1</sub>")
      .replace(/\\,/g, " ")}</em>`
  );

  // listes & structure
  t = t.replace(/\\begin\{itemize\}(\[[^\]]*\])?/g, "<ul>").replace(/\\end\{itemize\}/g, "</ul>");
  t = t.replace(/\\begin\{enumerate\}(\[[^\]]*\])?/g, "<ol>").replace(/\\end\{enumerate\}/g, "</ol>");
  t = t.replace(/\\item\s*/g, "<li>");
  t = t.replace(/\\begin\{center\}/g, '<div class="center">').replace(/\\end\{center\}/g, "</div>");
  // autre environnement (quote, minipage{…}, cases…) : son contenu reste, son nom ne fuit pas à l'écran
  t = t.replace(/\\begin\{[a-zA-Z]+\*?\}(?:\[[^\]]*\])?(?:\{[^{}]*\})?/g, " ").replace(/\\end\{[a-zA-Z]+\*?\}/g, " ");

  // nettoyage final
  t = t.replace(/\\(hline|cline\{[^}]*\}|hfill|noindent|par\b|smallskip|medskip|bigskip|clearpage|newpage|centering|raggedright)/g, " ");
  t = t.replace(/\\rule\{[^}]*\}\{[^}]*\}/g, "________");
  t = t.replace(/\\(vspace|hspace|needspace)\*?\{[^}]*\}/g, " ");
  t = t.replace(/\\\\(\[[^\]]*\])?/g, "<br>");
  t = t.replace(/\\(quad|qquad|;|,|!)/g, " ");
  t = t.replace(/\\&amp;/g, "&amp;").replace(/\\([%#_])/g, "$1").replace(/\\textbackslash\{?\}?/g, "\\");
  t = t.replace(/~/g, " ");
  t = t.replace(/\\ldots/g, "…");
  // symboles écrits hors maths (\to, \ldots, \S…)
  t = t.replace(/\\([a-zA-Z]+)(?![a-zA-Z])/g, (whole, name: string) => TEX_SYMBOLS[name] ?? whole);
  // macro inconnue : garde l'argument, puis retire les commandes nues et accolades restantes
  for (let pass = 0; pass < 2; pass++) t = t.replace(/\\[a-zA-Z]+\*?\{([^{}]*)\}/g, "$1");
  t = t.replace(/\\[a-zA-Z]+\*?/g, "");
  t = t.replace(/[{}]/g, "");
  t = t.replace(/\n{2,}/g, "<br><br>");

  // blocs préservés réinjectés (un tableau mis de côté peut contenir à son tour des jetons de ce niveau)
  const token = new RegExp(`${NUL}(\\d+)${NUL}`, "g");
  for (let pass = 0; pass < 4 && t.includes(NUL); pass++) t = t.replace(token, (_, i) => stash[+i] ?? "");
  return t;
}

/** Repli HTML LISIBLE si la compilation LaTeX échoue : plus de LaTeX source brut. */
export function htmlFallback(spec: ExamSpec, id: number, dateLabel: string, reason?: string): string {
  const qs = inExamOrder(spec.questions);
  // Titres de l'examen dans sa langue (cs-202 garde son texte) ; l'avertissement reste celui de l'application.
  const w = currentCourse() !== DEFAULT_COURSE ? courseWords() : null;
  const heading = (i: number, q: ExamQuestion) =>
    w
      ? `${escHtml(w.question)} ${i + 1} – ${escHtml(q.concept)} <span class="pts">[${escHtml(pointsText(qPoints(q), w))}]</span>`
      : `Question ${i + 1} : ${escHtml(q.concept)} <span class="pts">[${qPoints(q)} points]</span>`;
  const blocks = qs
    .map(
      (q, i) => `<section>
<h2>${heading(i, q)}</h2>
<div class="stmt">${texToHtml((q as any).statement_tex ?? "")}</div>
<details><summary>${w ? escHtml(w.solution) : "Corrigé"}</summary><div class="sol">${texToHtml((q as any).solution_tex ?? "")}</div></details>
</section>`
    )
    .join("\n");
  return `<!doctype html><meta charset="utf-8"><title>${escHtml(spec.title)}</title>
<style>
body{font:15px/1.55 -apple-system,system-ui,sans-serif;max-width:840px;margin:24px auto;padding:0 16px;color:#1d1d1f}
h1{font-size:21px}h2{font-size:16px;border-top:1px solid #ddd;padding-top:16px;margin-top:22px}h3{font-size:14px;margin:16px 0 4px}
.pts{color:#8a6d3b;font-weight:600;font-size:12px}
pre{white-space:pre-wrap;background:#f6f6f7;padding:10px;border-radius:8px;font-size:12.5px;overflow-x:auto}
code{background:#f2f2f3;padding:1px 5px;border-radius:5px;font-size:.92em}
.fig,.grid{background:#f0f4fa;border:1px dashed #9db4d0;color:#3a5a80;padding:8px 12px;border-radius:8px;margin:10px 0;font-size:13px}
.callout{border:1.5px solid #1d1d1f;padding:8px 14px;margin:12px auto;text-align:center;max-width:85%}
.caption{text-align:center;font-size:12.5px;color:#666;margin:4px 0 12px}
.center{text-align:center}
.tab{overflow-x:auto;margin:10px 0}.tab table{border-collapse:collapse;margin:0 auto}.tab td{border:1px solid #ccc;padding:4px 8px}
.warn{background:#fff3e0;border:1px solid #e0a96d;padding:10px 14px;border-radius:8px;font-size:13.5px}
details{margin:8px 0}summary{cursor:pointer;color:#2563eb;font-size:13px}
.sol{border-left:3px solid #cfe3cf;padding-left:12px;margin-top:6px}
ul,ol{margin:6px 0 6px 22px}
</style>
<h1>${escHtml(spec.title)}</h1>
<p class="warn">⚠️ La compilation LaTeX (PDF) a échoué, rendu HTML lisible de secours (figures/grilles remplacées par des notes).${
    reason ? `<br><b>Erreur LaTeX :</b> <code>${escHtml(reason.slice(0, 300))}</code>` : ""
  }<br>Pour le vrai PDF${courseTemplate() === "epfl" ? " EPFL" : ""} : <code>brew install tectonic</code>, redémarre l'app, régénère.</p>
${blocks}`;
}

/** Rendu d'UN exercice ciblé : page d'exo SANS garde / en-tête EPFL / barème (juste l'énoncé). */
export function renderExerciseLatex(q: ExamQuestion, dateLabel: string, includeSolutions = true): string {
  let preamble = fs.readFileSync(path.join(LATEX_DIR, "preamble.tex"), "utf8");
  const figPath = path.join(LATEX_DIR, "figures.tex");
  if (fs.existsSync(figPath)) preamble += "\n" + fs.readFileSync(figPath, "utf8");
  const pts = qPoints(q);
  // Titres dans la langue de l'examen ; cs-202 garde son texte historique.
  const w = currentCourse() !== DEFAULT_COURSE ? courseWords() : null;
  const sol = includeSolutions
    ? [String.raw`\clearpage{\large\textbf{${w?.solution ?? "Solution"}}}\par\vspace{6pt}\hrule\medskip`, unwrapLockedFigures((q as any).solution_tex ?? "")].join("\n")
    : "";
  return [
    preamble,
    String.raw`\newcommand{\FOOTDATE}{${epflLongDate(dateLabel)}}`,
    String.raw`\examchromefalse\pagestyle{empty}`,
    String.raw`\begin{document}`,
    String.raw`\noindent{\large\textbf{${w?.question ?? "Exercise"} \quad-- ${texEscape(q.concept)} \hfill [${w ? pointsText(pts, w) : `${pts} points`}]}}\par\vspace{4pt}\hrule\vspace{10pt}`,
    quotes(unwrapLockedFigures((q as any).statement_tex ?? "")),
    quotes(sol),
    String.raw`\end{document}`,
  ].join("\n");
}

/** Copie le logo officiel à côté des .tex compilés, quand la mise en page en porte un (`ExamPdf.logo`). */
export function copyExamLogo(logo: boolean): void {
  if (!logo) return;
  for (const ext of ["pdf", "png"]) {
    const src = path.join(LATEX_DIR, `epfl-logo.${ext}`);
    if (fs.existsSync(src)) fs.copyFileSync(src, path.join(examsDir(), `epfl-logo.${ext}`));
  }
}

export type ArtifactResult = { file: string; kind: "pdf" | "html"; texError?: string };

/** Construit l'artefact d'UN exercice ciblé : PDF énoncé (sans corrigé) + PDF corrigé, sans garde. */
export async function buildExerciseArtifact(q: ExamQuestion, id: number, dateLabel: string): Promise<ArtifactResult> {
  fs.mkdirSync(examsDir(), { recursive: true });
  const base = `exam-${id}`;
  copyExamLogo(courseTemplate() === "epfl");
  // Garde AVANT toute écriture : un source piégé (\input d'un fichier du
  // conteneur…) n'est ni écrit ni compilé — l'exercice échoue.
  const texEnonce = renderExerciseLatex(q, dateLabel, false);
  const texCorrige = renderExerciseLatex(q, dateLabel, true);
  assertTexSafe(texEnonce);
  assertTexSafe(texCorrige);
  fs.writeFileSync(path.join(examsDir(), `${base}.tex`), texEnonce);
  fs.writeFileSync(path.join(examsDir(), `${base}-corrige.tex`), texCorrige);
  try {
    const pdf = await compileExamPdf(base);
    try { await compileExamPdf(`${base}-corrige`); } catch (e) {
      console.error(`[exo] corrigé #${id} non compilé :`, (e as Error).message);
      reportAnswerKeyPdfFailure();
    }
    return { file: pdf, kind: "pdf" };
  } catch (e) {
    const msg = (e as Error).message;
    const html = `${base}.html`;
    fs.writeFileSync(path.join(examsDir(), html), htmlFallback({ title: q.concept, questions: [q] } as ExamSpec, id, dateLabel, msg));
    console.error(`[exo] compilation LaTeX échouée pour #${id} → repli HTML lisible :`, msg);
    return { file: html, kind: "html", texError: msg };
  }
}

/**
 * Mises en page essayées pour un examen, dans l'ordre : celle de l'annale ; la même avec ses figures
 * centrées et légendées, telles que le modèle les a écrites ; le gabarit par défaut du cours. PHYS-114
 * (01/01/2027) : une figure mal placée à droite a coûté tout le PDF, alors que le contenu compilait.
 * cs-202 et un cours sans annale relevée n'ont que leur gabarit.
 */
export function layoutAttempts(layout: ExamLayout): ExamLayout[] {
  if (layout.source !== "annale") return [layout];
  return [layout, { ...layout, figures: { place: "center", caption: true } }, defaultLayout()];
}

/** Le source ne compile pas (ligne fautive) : une autre mise en page peut passer. Un moteur absent ou un délai dépassé, non. */
const brokenSource = (e: unknown) => /^Échec compilation LaTeX(?: \(ligne \d+ du source\))?\.$/.test((e as Error)?.message ?? "");

/**
 * Écrit et compile `base` (énoncé ou corrigé) avec la première mise en page qui passe. Chaque repli est
 * tracé, sans contenu de cours ; l'échec rendu est celui de la première. La garde TeX lit chaque source.
 */
async function compileWithFallback(base: string, attempts: ExamLayout[], render: (l: ExamLayout) => Promise<string>): Promise<string> {
  let first: unknown;
  for (const [k, layout] of attempts.entries()) {
    try {
      const tex = await render(layout);
      assertTexSafe(tex);
      copyExamLogo(examPdf(layout).logo);
      fs.writeFileSync(path.join(examsDir(), `${base}.tex`), tex);
      const pdf = await compileExamPdf(base);
      if (k > 0) {
        console.error(`[exam] ${base} : compilé avec la mise en page de repli n° ${k} (${layout.source}), celle de l'annale ne compilait pas`);
        void reportDegraded("exam_layout_fallback", first);
      }
      return pdf;
    } catch (e) {
      first ??= e;
      if (!brokenSource(e)) break;
    }
  }
  throw first;
}

/** Construit les artefacts : PDF examen SEUL (mode mock) + PDF corrigé ; HTML lisible de repli sinon. */
export async function buildExamArtifact(spec: ExamSpec, id: number, dateLabel: string): Promise<ArtifactResult> {
  fs.mkdirSync(examsDir(), { recursive: true });
  const base = `exam-${id}`;
  const attempts = layoutAttempts(await examLayout());
  const render = (solutions: boolean) => (l: ExamLayout) => renderExamTex(spec, dateLabel, solutions, l);
  // 1) examen seul (corrigé caché, mode mock) ; 2) version corrigée
  // Garde AVANT toute écriture (cf. lib/tex-guard) : le rendu lui-même est
  // inchangé, le garde lit, il ne réécrit pas.
  const texCorrige = await render(true)(attempts[0]);
  assertTexSafe(await render(false)(attempts[0]));
  assertTexSafe(texCorrige);
  fs.writeFileSync(path.join(examsDir(), `${base}-corrige.tex`), texCorrige);
  try {
    const pdf = await compileWithFallback(base, attempts, render(false));
    try { await compileWithFallback(`${base}-corrige`, attempts, render(true)); } catch (e) {
      console.error(`[exam] corrigé #${id} non compilé :`, (e as Error).message);
      reportAnswerKeyPdfFailure();
    }
    return { file: pdf, kind: "pdf" };
  } catch (e) {
    const msg = (e as Error).message;
    const html = `${base}.html`;
    fs.writeFileSync(path.join(examsDir(), html), htmlFallback(spec, id, dateLabel, msg));
    console.error(`[exam] compilation LaTeX échouée pour #${id} → repli HTML lisible :`, msg);
    return { file: html, kind: "html", texError: msg };
  }
}
