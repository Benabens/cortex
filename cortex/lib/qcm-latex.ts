import type { ExamQuestion } from "@/lib/exam";
import { compileExamPdf, copyExamLogo } from "@/lib/exam-latex";
import { examDurationMin } from "@/lib/exam-format";
import { examLayout, examPdf, type ExamLayout, type ExamPdf } from "@/lib/exam-layout";
import { choicesTex, openHeadTex, qcmHeadTex } from "@/lib/exam-layout-tex";
import { esc } from "@/lib/tex-escape";
import { formulaOrText, formulasOrText, markdownListsTex, texText, wrapBareFormulasTex } from "@/lib/tex-rich";
import { assertTexSafe } from "@/lib/tex-guard";
import { getFormatProfile } from "@/lib/format";
import { resolveExamFormat } from "@/lib/exam-format";
import { examsDir } from "@/lib/paths";
import { reportAnswerKeyPdfFailure } from "@/lib/failure-report";
import type { QcmItem } from "@/lib/qcm";
import fs from "node:fs";
import path from "node:path";

/**
 * Rendu PDF d'un examen QCM + partie ouverte, au LOOK d'un vrai final du cours (ici CS-233 :
 * garde EPFL/lecturer/SCIPER, « First part: multiple/single choice » avec cases à cocher, points
 * par question, puis partie ouverte avec espace de réponse). Générique (course-aware via getCourse).
 * NE TOUCHE PAS au rendu CS-202 (fichier séparé, réutilise seulement preamble + compileExamPdf).
 */
const LATEX_DIR = path.join(process.cwd(), "latex");

/** Les QCM de l'énoncé sur deux colonnes, comme l'annale ; le corrigé (explications) garde la pleine largeur. */
function inColumns(items: string[], two: boolean): string[] {
  return two ? [String.raw`\begin{multicols}{2}`, ...items, String.raw`\end{multicols}`] : items;
}

function renderQcmItem(q: QcmItem, n: number, points: number, withKey: boolean, pdf: ExamPdf): string {
  const L = pdf.qcm;
  const opts = q.options.map((o, k) => {
    const correct = withKey && (q.correct ?? []).includes(k);
    // Corrigé : l'idée fausse visée, SOUS l'option, en retrait et en drapeau (examen #16, 16/11 :
    // poussée à droite de l'option par \hfill, elle débordait ou se coupait en fragments entre
    // deux lignes justifiées dès que l'option ou la note étaient longues).
    const note = withKey && !correct && q.misconceptions?.[k]?.trim()
      ? String.raw`\nopagebreak{\raggedright\leftskip=1.7em\footnotesize\itshape\color{gray}${L.misconception}${texText(q.misconceptions[k].trim())}\par}`
      : "";
    return { text: texText(o), correct, note };
  });
  // figure rendue (PNG déjà dans examsDir, à côté du .tex compilé).
  const fig = q.figureFile
    ? String.raw`\begin{center}\includegraphics[width=0.52\linewidth]{${q.figureFile}}\end{center}`
    : "";
  return [
    qcmHeadTex(pdf.layout, L, n, q.type, points, esc(q.topic)),
    fig,
    `\\noindent ${texText(q.stem.replace(/^\s*\((SCQ|MCQ)\)\s*/i, ""))}\\par\\smallskip`,
    choicesTex(pdf.layout, opts),
    withKey && q.explanation ? String.raw`\par{\footnotesize\color{${L.color}}\textbf{${L.solution}} ${texText(q.explanation, String.raw`\newline `)}}\par` : "",
  ].filter(Boolean).join("\n");
}

/**
 * Un nœud TikZ dont le texte contient « \\\\ » exige align= ; la figure peut redéfinir
 * « every node » et écraser un réglage global (examen 2 de CS-290) : on l'ajoute donc à
 * chaque nœud qui n'en a pas (sans effet sur un texte d'une ligne). Seulement DANS les
 * figures tikzpicture : ailleurs, « node[i] » est du code ou du texte. Des options
 * imbriquées (label={[red]…}) sont laissées telles quelles.
 */
export function alignTikzNodes(tex: string): string {
  const inNode = (fig: string) => fig
    .replace(/(\\?\bnode)\[(?![^\[\]]*\balign\s*=)([^\[\]]*)\](?!\])/g, (_m, kw: string, opts: string) => `${kw}[${opts.trim() ? `${opts}, ` : ""}align=center]`)
    .replace(/(\\?\bnode)(?=\s*(?:\(|\{|at\b))/g, "$1[align=center]");
  return tex.replace(/\\begin\{tikzpicture\}[\s\S]*?\\end\{tikzpicture\}/g, inNode);
}

function renderOpen(q: ExamQuestion, n: number, withSol: boolean, defaultPts: number, pdf: ExamPdf): string {
  const L = pdf.qcm;
  // les énoncés ouverts (architecte ML) sont déjà en LaTeX (corps) — on les insère tels quels,
  // précédés d'un en-tête. Si pas de \subq dedans, on ajoute un espace de réponse.
  const stmt = alignTikzNodes(markdownListsTex((q.statement_tex ?? "").trim()));
  const hasSpace = /\\rulelines|\\diskgrid|\\statesim|\\packetgrid|\\forwardgrid/.test(stmt);
  return [
    (n > 1 || L.pageBeforeFirstOpen ? String.raw`\clearpage` : String.raw`\par\vspace{8pt}`) + openHeadTex(pdf.layout, L, n, esc(q.concept), q.points ?? defaultPts),
    stmt,
    hasSpace ? "" : String.raw`\vspace{4pt}\rulelines{8}`,
    withSol ? String.raw`\par\medskip{\textbf{\color{${L.color}}${L.openSolution}}}\par\smallskip` + "\n" + alignTikzNodes(markdownListsTex(q.solution_tex ?? "")) : "",
  ].filter(Boolean).join("\n");
}

export type QcmExamData = { items: QcmItem[]; open: ExamQuestion[]; qcmPoints?: number };

/**
 * Les questions OUVERTES arrivent en LaTeX libre (architecte) : deux tournures courantes
 * faisaient échouer tout le PDF (examens 1 et 2 de CS-290, 01/11/2026 — seuls les .tex
 * existaient) : \captionof sans paquet, et « \\ » dans un nœud TikZ sans align. Ajouté au
 * préambule QCM seulement (le préambule commun fixe le .tex de CS-202, invariant), sans
 * nouveau paquet : le cache tectonic de l'image n'est préchauffé que pour le commun.
 */
const OPEN_TEX_COMPAT = String.raw`\providecommand{\captionof}[2]{\par\smallskip{\small\itshape #2}\par}
\tikzset{every node/.append style={align=center}}`;

/**
 * Document complet autour de `body` : préambule commun (figé par CS-202) + figures et compat
 * des ouvertes, puis l'en-tête et le pied de la mise en page (le préambule est écrit pour CS-202).
 */
export function examDocument(body: string[], dateLabel: string, pdf: ExamPdf): string {
  let preamble = pdf.preamble(fs.readFileSync(path.join(LATEX_DIR, "preamble.tex"), "utf8"));
  const figPath = path.join(LATEX_DIR, "figures.tex");
  if (fs.existsSync(figPath)) preamble += "\n" + fs.readFileSync(figPath, "utf8");
  preamble += "\n" + OPEN_TEX_COMPAT;
  return [preamble, ...pdf.chrome("qcm", dateLabel), String.raw`\begin{document}`, ...body, String.raw`\end{document}`].join("\n");
}

export { copyExamLogo, esc };

/**
 * Durée affichée d'un examen QCM, en minutes, ou null : celle des annales, sinon celle du format
 * déclaré ou du cours (lib/exam-format). Examen #16 (16/11) : un profil sans durée l'enregistre à 0,
 * que `?? 180` laissait passer — « Duration: 0 minutes », « You have 0 minutes ». Inconnue, la
 * mention est retirée plutôt qu'inventée.
 */
export async function qcmDurationMin(detected: number | null | undefined): Promise<number | null> {
  if (detected && detected > 0) return detected;
  const declared = (await resolveExamFormat().catch(() => null))?.durationMin;
  return declared && declared > 0 ? declared : null;
}

/**
 * Points des QCM d'un examen généré recalés sur le total que l'annale ÉCRIT (lib/exam-scale), quand
 * l'examen a sa composition (autant de QCM et d'ouvertes) : les QCM se partagent ce total moins les
 * ouvertes, au prorata des points par type de la détection, en demi-points (plus forts restes).
 * MATH-203 : 12 × 3,67 + 20 annonçaient 64 points sur la garde d'un examen calqué sur un final de 62.
 * null (points inchangés) : total inconnu, autre composition, ou ouvertes qui le dépassent déjà. Les
 * ouvertes gardent leurs points : leur corrigé les détaille par sous-question.
 */
export function fitQcmPoints(itemPts: number[], openPts: number, nOpen: number, fmt: { totalPoints?: number | null; questionCount: number | null; openCount: number | null } | null): number[] | null {
  const total = fmt?.totalPoints;
  const n = itemPts.length;
  if (!total || !n || n !== fmt.questionCount || nOpen !== (fmt.openCount ?? 0)) return null;
  const halves = (total - openPts) * 2;
  if (!Number.isInteger(halves) || halves < n) return null;
  const weight = itemPts.reduce((s, p) => s + p, 0);
  const exact = itemPts.map((p) => (weight > 0 ? (p * halves) / weight : halves / n));
  const out = exact.map((x) => Math.max(1, Math.floor(x)));
  let left = halves - out.reduce((s, x) => s + x, 0);
  const byRest = exact.map((x, i) => ({ i, r: x - Math.floor(x) })).sort((a, b) => b.r - a.r || a.i - b.i);
  for (let k = 0; left > 0; k = (k + 1) % n, left--) out[byRest[k].i]++;
  for (let k = n - 1; left < 0; k = (k + n - 1) % n) if (out[byRest[k].i] > 1) { out[byRest[k].i]--; left++; }
  return out.map((h) => h / 2);
}

/** Source .tex complet de l'examen QCM (+ ouvert), corrigé optionnel. */
export async function renderQcmExamTex(data: QcmExamData, dateLabel: string, includeSolutions: boolean, layout?: ExamLayout): Promise<string> {
  const pdf = examPdf(layout ?? (await examLayout()));

  const fmt = await getFormatProfile();
  const dur = await examDurationMin();
  // Barème CALÉ sur le format détecté : chaque type (scq/mcq) vaut ses points_each réels
  // (ex. CS-233 : scq 3 pts, mcq 4 pts), les ouvertes leurs ~17 pts. Repli 2/15 si non détecté.
  const ptsOf = (t: "scq" | "mcq"): number => {
    if (data.qcmPoints) return data.qcmPoints; // override explicite éventuel
    const q = (fmt?.question_types ?? []).find((x) => x.type === t);
    return q && q.points_each > 0 ? q.points_each : 2;
  };
  const openDefault = (fmt?.question_types ?? []).find((x) => x.type === "open")?.points_each || 15;
  const openPts = data.open.reduce((s, q) => s + (q.points ?? openDefault), 0);
  const modelPts = data.items.map((q) => ptsOf(q.type === "mcq" ? "mcq" : "scq"));
  // Composition de l'annale : le total qu'elle écrit, pas l'addition des points par type du modèle.
  const fitted = data.qcmPoints ? null : fitQcmPoints(modelPts, openPts, data.open.length, await resolveExamFormat().catch(() => null));
  const itemPts = fitted ?? modelPts;
  const qcmTotal = itemPts.reduce((s, p) => s + p, 0);
  const totalPts = qcmTotal + openPts;

  // drill ciblé « 0 QCM + N ouvertes » : pas de partie QCM vide. Si les deux parties existent on
  // garde « First/Second part » ; sinon on n'affiche que la partie présente.
  const hasQcm = data.items.length > 0;
  const hasOpen = data.open.length > 0;
  const L = pdf.qcm;
  const firstPart = hasQcm
    ? [
        String.raw`\par\noindent{\large\textbf{${L.qcmPart(hasOpen)} \hfill [${L.points(qcmTotal)}]}}\par\vspace{3pt}\hrule\vspace{8pt}`,
        ...inColumns(data.items.map((q, i) => renderQcmItem(q, i + 1, itemPts[i], includeSolutions, pdf)), pdf.layout.questions.columns === 2 && !includeSolutions),
      ].join("\n")
    : "";

  const secondPart = hasOpen
    ? [
        hasQcm ? String.raw`\clearpage` : "",
        String.raw`\par\noindent{\large\textbf{${L.openPart(hasQcm)} \hfill [${L.points(openPts)}]}}\par\vspace{3pt}\hrule`,
        ...data.open.map((q, i) => renderOpen(q, i + 1, includeSolutions, openDefault, pdf)),
      ].filter(Boolean).join("\n")
    : "";

  const cover = await pdf.cover({ form: "qcm", dateLabel, nQcm: data.items.length, nOpen: data.open.length, totalPts, durationMin: dur, points: [...itemPts, ...data.open.map((q) => q.points ?? openDefault)] });
  return examDocument([cover, firstPart, secondPart], dateLabel, pdf);
}

/**
 * Morceaux d'un LaTeX libre lus avant le texte : code (environnement littéral, \verb), dont un « $ »
 * n'ouvre rien ; environnements d'équation ; maths en display ; en ligne, avec la règle du « $ » de
 * lib/tex-rich (« 5$ et 6$ » reste un montant).
 */
// groupes nommés : par le constructeur, la cible ES2017 de tsconfig refuse ceux d'un littéral
const OPEN_PIECES = new RegExp(String.raw`\\begin\{(?<code>lstlisting|verbatim\*?|Verbatim|minted|comment)\}(?:\[[^\]]*\]|\{[^}]*\})*(?<codeBody>[\s\S]*?)\\end\{\k<code>\}|\\verb(?<v>[^a-zA-Z\s])(?<verb>[\s\S]*?)\k<v>|\\begin\{(?<env>equation|align|gather|multline|eqnarray|displaymath|math)(?<star>\*?)\}(?<envBody>[\s\S]*?)\\end\{\k<env>\k<star>\}|\$\$(?<dollars>[\s\S]+?)\$\$|\\\[(?<brackets>[\s\S]+?)\\\]|\\\((?<parens>[\s\S]+?)\\\)|(?<!\\)\$(?=\S)(?<inline>(?:\\.|[^$\\\n])*?\S)\$(?!\d)`, "g");

/** Un environnement d'équation, ligne par ligne : sans « & », étiquette ni numéro, chaque ligne en display. */
function equationLines(body: string): string {
  return body.replace(/\\(?:label|tag)\{[^}]*\}|\\(?:nonumber|notag)\b/g, "").split(/\\\\(?:\[[^\]]*\])?/)
    .map((l) => l.replace(/&/g, " ").replace(/\s+/g, " ").trim()).filter(Boolean)
    .map((l) => formulaOrText(l, true, l)).join("\n\n");
}

/** Texte hors maths d'un LaTeX libre : environnements et commandes retirés, leur texte gardé. */
function plainText(tex: string): string {
  return esc(tex
    .replace(/\\(?:begin|end)\{[^}]*\}(?:\[[^\]]*\])?(?:\{[^}]*\})?/g, " ")
    .replace(/\\\\(?:\[[^\]]*\])?/g, "\n")
    .replace(/\\[a-zA-Z@]+\*?(?:\[[^\]]*\])?/g, " ")
    .replace(/\\([%$&#_{}])/g, "$1")
    .replace(/[{}]/g, "")
    .replace(/[ \t]+/g, " "));
}

/**
 * LaTeX libre d'une question ouverte → texte simple échappé (repli quand il casse la
 * compilation) : figures TikZ remplacées par une mention, environnements et commandes
 * retirés, leur texte gardé, paragraphes conservés. Les formules, délimitées ou sans
 * délimiteurs (lib/tex-rich), restent composées si elles sont sûres, sinon leur source
 * s'imprime : jamais effacées (signalé le 22/11/2026).
 */
export function plainOpenTex(tex: string): string {
  const text = plainWithFormulas((tex ?? "").replace(/\\begin\{tikzpicture\}[\s\S]*?\\end\{tikzpicture\}/g, " [figure : voir l'examen dans l'app] "), true);
  return text.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean).join("\n\n");
}

/** Maths composées, code gardé tel quel, le reste en texte simple ; `bare` : formules sans délimiteurs d'abord mises entre $…$. */
function plainWithFormulas(src: string, bare: boolean): string {
  let out = "";
  let last = 0;
  const rest = (t: string) => (bare ? plainWithFormulas(wrapBareFormulasTex(t), false) : plainText(t));
  for (const m of src.matchAll(OPEN_PIECES)) {
    const g = m.groups!;
    const code = g.codeBody ?? g.verb;
    const display = g.dollars ?? g.brackets;
    out += rest(src.slice(last, m.index));
    if (code !== undefined) out += esc(code.trim());
    else if (g.envBody !== undefined) out += `\n\n${equationLines(g.envBody)}\n\n`;
    else out += formulaOrText(display ?? g.parens ?? g.inline, display !== undefined, m[0]);
    last = m.index + m[0].length;
  }
  return out + rest(src.slice(last));
}

/**
 * Écrit énoncé + corrigé .tex et compile les 2 PDF. Le garde passe AVANT toute écriture
 * (lib/tex-guard). Un refus du garde ou un échec de compilation n'est jamais silencieux
 * ni fatal tant qu'un repli existe : les questions ouvertes (LaTeX libre, la cause
 * habituelle) passent en texte simple ; un corrigé qui ne compile pas a le même repli,
 * pour rester cohérent avec l'énoncé. `file` vide : aucun .tex sûr n'a pu être écrit.
 */
export async function buildQcmArtifact(examId: number, data: QcmExamData, dateLabel: string): Promise<{ file: string; texError?: string; texWarning?: string }> {
  fs.mkdirSync(examsDir(), { recursive: true });
  const base = `qcm-${examId}`;
  copyExamLogo(examPdf(await examLayout()).logo);
  // rendu à chaque compilation : au second repli, les formules du texte simple passent aussi en texte
  const plain = (): QcmExamData => ({ ...data, open: data.open.map((q) => ({ ...q, statement_tex: plainOpenTex(q.statement_tex), solution_tex: plainOpenTex(q.solution_tex) })) });
  const asIs = () => data;
  const write = async (d: QcmExamData, solutions: boolean): Promise<string> => {
    const tex = await renderQcmExamTex(d, dateLabel, solutions);
    assertTexSafe(tex);
    const name = solutions ? `${base}-corrige` : base;
    fs.writeFileSync(path.join(examsDir(), `${name}.tex`), tex);
    return name;
  };
  const why = (e: unknown) => (e as Error).message.slice(0, 200);

  // Chaque étape retente d'abord avec les formules du texte en texte (lib/tex-rich) : une formule
  // qui ne compile pas ne doit pas faire passer les questions ouvertes en texte simple.
  const compile = async (d: () => QcmExamData, solutions: boolean) => {
    const r = await formulasOrText(async () => compileExamPdf(await write(d(), solutions)));
    if (r.asText) formulasAsText = r.cause ?? formulasAsText ?? "";
    return r.value;
  };
  /** Repli « formules en texte » : sa cause TeX (« » si inconnue) ; null sans repli. */
  let formulasAsText: string | null = null;
  let pdf: string;
  let warning: string | undefined;
  try {
    pdf = await compile(asIs, false);
  } catch (e) {
    if (!data.open.length) return { file: fs.existsSync(path.join(examsDir(), `${base}.tex`)) ? `${base}.tex` : "", texError: (e as Error).message };
    try {
      pdf = await compile(plain, false);
      warning = `PDF compilé avec les questions ouvertes en texte simple (leur LaTeX ne passait pas : ${why(e)})`;
    } catch (e2) {
      return { file: fs.existsSync(path.join(examsDir(), `${base}.tex`)) ? `${base}.tex` : "", texError: `${(e as Error).message}, repli en texte simple échoué aussi : ${why(e2)}` };
    }
  }
  // Corrigé : même source que l'énoncé, puis le même repli s'il ne compile pas (examen 2 de
  // CS-290 : « Énoncé » sans « Corrigé »).
  try {
    await compile(warning ? plain : asIs, true);
  } catch (e) {
    try {
      if (warning || !data.open.length) throw e;
      await compile(plain, true);
      warning = `Corrigé compilé avec les questions ouvertes en texte simple (${why(e)})`;
    } catch (e2) {
      warning = `${warning ? `${warning} ; ` : ""}corrigé non compilé : ${why(e2)}`;
      console.error(`[qcm] corrigé #${examId} non compilé :`, (e2 as Error).message);
      reportAnswerKeyPdfFailure();
    }
  }
  if (formulasAsText !== null) warning = `${warning ? `${warning} ; ` : ""}formules imprimées en texte (elles ne compilaient pas${formulasAsText ? ` : ${formulasAsText}` : ""})`;
  return { file: pdf, ...(warning ? { texWarning: warning } : {}) };
}
