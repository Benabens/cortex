import { currentCourse } from "@/db/client";
import { getCourse, type CourseConfig } from "@/lib/courses";
import type { ExamQuestion } from "@/lib/exam";
import { durationOf, formatContextFor } from "@/lib/exam-format";
import { shapePreamble } from "@/lib/exam-preamble";
import type { CoverFacts, ExamForm, ExamLayout, ExamPdf, IdField, PageSlot, Slots } from "@/lib/exam-layout";
import { headNumber } from "@/lib/exam-layout-tex";
import { courseTitle, courseWords, durationText, examKindText, genericPreamble, localBlockLabels, localDate, localQcmLabels, localWrittenLabels, pointsText, solutionColor, type CoverWords } from "@/lib/exam-template";
import { texEscape } from "@/lib/tex-escape";

/**
 * ADAPTATEUR PARAMÉTRIQUE de la mise en page (lib/exam-layout) : garde, en-tête et pied,
 * numérotation, police et espaces de réponse que décrit l'`ExamLayout`, sans aucune marque
 * d'établissement, corrigés en bleu foncé, dans la langue de l'examen. Le défaut neutre
 * (NEUTRAL_LAYOUT) redonne le gabarit neutre de #116 à l'octet près (empreintes de
 * tests/exam-layout) ; une mise en page relevée dans l'annale en change ce qu'elle a vu.
 */
const qPoints = (q: ExamQuestion) => q.points ?? 10;

/** Dernière page, pour « 3/5 » : une étiquette posée en fin de document (tectonic recompile jusqu'à stabilité). */
const LAST_PAGE = "cortex-last-page";

/** Contenu d'une case, précédé de `\small` (collé à une macro, séparé d'un texte). */
function slotTex(s: Exclude<PageSlot, "none">, c: CourseConfig, w: CoverWords): string {
  switch (s) {
    case "course": return ` ${courseTitle(c)}`;
    case "examKind": return ` ${texEscape(examKindText(c, w))}`;
    case "page": return String.raw`\thepage`;
    case "pageOfTotal": return String.raw`\thepage/\pageref{${LAST_PAGE}}`;
    case "date": return String.raw`\FOOTDATE`;
  }
}

/** `bold` : l'en-tête (ou le pied) de l'annale est en gras, à la taille du texte ; `extra` : du texte après une case (la mention d'examen blanc). */
function slotsTex(side: "head" | "foot", s: Slots, c: CourseConfig, w: CoverWords, bold = false, extra: Partial<Record<"L" | "C" | "R", string>> = {}): string[] {
  const font = bold ? String.raw`\bfseries` : String.raw`\small`;
  return ([["L", s.left], ["C", s.center], ["R", s.right]] as const)
    .filter((x) => x[1] !== "none" || extra[x[0]])
    .map(([k, v]) => String.raw`\fancy${side}[${k}]{${font}${v === "none" ? " " : slotTex(v, c, w)}${extra[k] ?? ""}}`);
}

/**
 * La mention d'examen blanc et la date de génération (`\FOOTDATE`), toujours dans l'en-tête d'un
 * examen à la mise en page d'une annale : il ne doit jamais pouvoir passer pour l'épreuve
 * officielle (les cases de l'annale ne portent ni enseignant, ni logo, ni date d'épreuve : le
 * relevé n'en garde que la nature). Après le titre du cours s'il y est, sinon dans la première case
 * libre (centre, gauche, droite), sinon après la case de gauche.
 */
function mockMention(h: Slots, w: CoverWords): Partial<Record<"L" | "C" | "R", string>> {
  const slots = [["L", h.left], ["C", h.center], ["R", h.right]] as const;
  const dated = slots.some(([, v]) => v === "date");
  const text = dated ? w.mockExam : String.raw`${w.mockExam}, \FOOTDATE`;
  const course = slots.find(([, v]) => v === "course");
  if (course) return { [course[0]]: ` -- ${text}` };
  const free = (["C", "L", "R"] as const).find((k) => slots.find(([x]) => x === k)![1] === "none");
  return free ? { [free]: text } : { L: ` -- ${text}` };
}

/** Espace de réponse (`\rulelines{n}` du préambule) : lignes, cadre, blanc de même hauteur, ou rien. */
function answerSpaceTex(layout: ExamLayout): string[] {
  // Rien à remplir, mais la fin du paragraphe : le texte qui suit (énoncé intercalé) ne se colle pas à la sous-question.
  // Tous les espaces de réponse du préambule : lignes, « Réponses » suivi d'un blanc, blanc seul.
  if (layout.answerSpace === "none") return [String.raw`\renewcommand{\rulelines}[1]{\par\smallskip}`, String.raw`\renewcommand{\ansspace}[1]{\par\smallskip}`, String.raw`\renewcommand{\ansplain}[1]{\par\smallskip}`];
  if (layout.answerSpace === "box") return [String.raw`\renewcommand{\rulelines}[1]{\par\smallskip\noindent\fbox{\parbox[t][\dimexpr 6.7mm*#1\relax]{\dimexpr\linewidth-2\fboxsep-2\fboxrule\relax}{\mbox{}}}\par\smallskip}`];
  if (layout.answerSpace === "blank") return [String.raw`\renewcommand{\rulelines}[1]{\par\vspace{\dimexpr 6.7mm*#1\relax}}`];
  return [];
}

/** Points dans un titre d'exercice écrit (`#3`) : à droite par défaut ; dans la ligne, hors du gras. */
function headPoints(layout: ExamLayout, w: CoverWords): { right: string; inline: string } {
  if (layout.points === "none") return { right: "", inline: "" };
  if (layout.points === "inline") return { right: "", inline: ` (#3 ${w.points})` };
  return { right: String.raw` \hfill [#3 ${w.points}]`, inline: "" };
}

/**
 * En-tête, pied de page et macros, à placer APRÈS le préambule commun (qui porte le gabarit de
 * cs-202) : il efface son en-tête et son pied (`\fancyhf{}` en tête du bloc), coupe la marge, rend
 * le logo vide et le rouge des corrigés bleu foncé (une macro du modèle qui les citerait compile
 * encore), puis pose les titres de question, la police, l'espace de réponse et les cases de
 * l'en-tête et du pied.
 */
export function layoutChrome(layout: ExamLayout, c: CourseConfig, w: CoverWords): string {
  const n = layout.numbering.style === "roman" ? String.raw`\Roman{exq}` : "#1";
  const prefix = layout.numbering.prefix ?? w.question;
  // Sans mot : « 3. Titre » (« 3 -- Titre » se lisait comme une soustraction), cf. headNumber.
  const head = !prefix ? `${n}.~` : `${prefix.length === 1 ? `${prefix}${n}` : `${prefix} ${n}`}${String.raw` \quad-- `}`;
  const pts = headPoints(layout, w);
  const usesLastPage = [layout.header, layout.footer].some((s) => [s.left, s.center, s.right].includes("pageOfTotal"));
  const annale = layout.source === "annale";
  return [
    String.raw`\pagestyle{fancy}\fancyhf{}`,
    String.raw`\examchromefalse`,
    String.raw`\renewcommand{\epfllogo}[1][30]{}`,
    String.raw`\definecolor{solution}{HTML}{1F4E9A}`,
    String.raw`\colorlet{epflred}{solution}`,
    ...(layout.font.family === "sans" ? [String.raw`\renewcommand{\familydefault}{\sfdefault}`] : []),
    examqTex(layout, head, pts),
    subqTex(layout, w, pts),
    String.raw`\renewcommand{\ansspace}[1]{\par\medskip\noindent\textbf{${w.answers}}\par\vspace*{#1}}`,
    ...answerSpaceTex(layout),
    ...(layout.figures.place === "right" ? [FIT_MACRO] : []),
    String.raw`\renewcommand{\headrulewidth}{${layout.band.headRule ? "0.4pt" : "0pt"}}\renewcommand{\footrulewidth}{${layout.band.footRule ? "0.4pt" : "0pt"}}`,
    ...slotsTex("head", layout.header, c, w, layout.band.bold, annale ? mockMention(layout.header, w) : {}),
    ...slotsTex("foot", layout.footer, c, w, layout.band.footBold),
    ...(usesLastPage ? [String.raw`\AtEndDocument{\label{${LAST_PAGE}}}`] : []),
  ].join("\n");
}

/**
 * Une figure à droite (lib/exam-layout-body) ramenée à la largeur de sa colonne, jamais agrandie. Elle
 * arrive dans un `lrbox`, pas en argument : les `&` d'une matrice TikZ y gardent leur sens.
 */
const FIT_MACRO = [
  String.raw`\newsavebox{\cortexfigbox}\newcommand{\cortexfit}{\ifdim\wd\cortexfigbox>\linewidth\resizebox{\linewidth}{!}{\usebox{\cortexfigbox}}\else\usebox{\cortexfigbox}\fi}`,
  // Largeurs du texte et de la figure, côte à côte. Une figure qu'il faudrait réduire sous 65 % pour tenir à
  // droite (ses étiquettes deviennent illisibles, PHYS-114, 01/01/2027) passe sous le texte, à pleine largeur.
  String.raw`\newlength{\cortextextw}\newlength{\cortexfigw}\newcommand{\cortexgap}{\hfill}`,
  String.raw`\newcommand{\cortexcols}{\ifdim0.36\linewidth<0.65\wd\cortexfigbox\setlength{\cortextextw}{\linewidth}\setlength{\cortexfigw}{\linewidth}\renewcommand{\cortexgap}{\par\medskip\noindent}\else\setlength{\cortextextw}{0.6\linewidth}\setlength{\cortexfigw}{0.36\linewidth}\renewcommand{\cortexgap}{\hfill}\fi}`,
].join("\n");

/**
 * Titre d'exercice (`\examq{n}{concept}{points}`). Défaut : nouvelle page, « Question n -- concept
 * [points] » en grand, filet dessous. Sans concept (« Exercice 1 (25 points) ») : en gras, à la
 * taille du texte, comme dans l'annale. Sans nouvelle page : de quoi ne jamais laisser le titre seul
 * en bas de page.
 */
function examqTex(layout: ExamLayout, head: string, pts: { right: string; inline: string }): string {
  const e = layout.exercise;
  const start = e.newPage ? String.raw`\clearpage\setcounter{exq}{#1}\needspace{3\baselineskip}` : String.raw`\par\bigskip\setcounter{exq}{#1}\needspace{10\baselineskip}`;
  const after = e.rule ? String.raw`\par\vspace{4pt}\hrule\vspace{10pt}` : String.raw`\par\bigskip`;
  if (e.title) return String.raw`\renewcommand{\examq}[3]{${start}{\large\textbf{${head}#2${pts.right}}${pts.inline}}${after}}`;
  // Sans concept : le numéro seul (« Exercice 1 »), sans le séparateur qui annonçait le concept.
  const bare = head.replace(/ \\quad-- $/, "").replace(/\.~$/, ".");
  return String.raw`\renewcommand{\examq}[3]{${start}\noindent\textbf{${bare}${pts.inline}${pts.right}}${after}}`;
}

/**
 * En-tête de sous-question (`\subq{étiquette}{titre}{points}`), l'étiquette déjà à la façon de
 * l'annale (lib/exam-layout-body). Points cachés dans l'énoncé : montrés dans le corrigé
 * (`\ifcortexkey`, posé par le rendu du corrigé). Sans titre : l'étiquette en retrait, l'énoncé à
 * sa suite sur la même ligne, ses lignes suivantes alignées sur lui.
 */
function subqTex(layout: ExamLayout, w: CoverWords, pts: { right: string; inline: string }): string {
  const q = layout.subq;
  if (q.title && q.points) return String.raw`\renewcommand{\subq}[3]{\par\medskip\needspace{3\baselineskip}{\textbf{#1 \quad-- #2${pts.right}}${pts.inline}}\par\smallskip}`;
  const keyPts = String.raw`\ifcortexkey\ (#3~${w.points})\fi`;
  const shownPts = q.points ? String.raw`\ (#3~${w.points})` : keyPts;
  // Un vrai \newif : un \if fabriqué par une macro ne se reconnaît pas dans une branche sautée.
  const flag = String.raw`\newif\ifcortexkey`;
  if (q.title) return String.raw`${flag}\renewcommand{\subq}[3]{\par\medskip\needspace{3\baselineskip}\noindent\textbf{#1 #2}${shownPts}\par\smallskip}`;
  // Comme les annales à sous-questions en retrait : les paragraphes d'énoncé partent de la marge, sans alinéa.
  // Une case assez large pour la plus longue étiquette (« viii) » en chiffres romains).
  const box = q.label === "i)" ? "3.6em" : "3em";
  return String.raw`${flag}\setlength{\parindent}{0pt}\renewcommand{\subq}[3]{\par\medskip\needspace{2\baselineskip}\noindent\hangindent=${box}\hangafter=1\makebox[${box}][l]{\hspace{1.4em}#1}${q.points ? String.raw`\textit{(#3~${w.points})}~` : String.raw`\ifcortexkey\textit{(#3~${w.points})}~\fi`}\ignorespaces}`;
}

/** Libellé d'un champ à remplir : celui de l'annale, sinon celui de la langue de l'examen. */
function fieldLabel(f: IdField, w: CoverWords): string {
  if (f.label !== null) return texEscape(f.label);
  return f.kind === "studentId" ? w.idField : w.nameField;
}

/** Champs à remplir de la garde, deux par ligne (le premier large, le second court). */
function idFieldsTex(fields: IdField[], w: CoverWords): string[] {
  const rows: string[] = [];
  // Deux par ligne si les libellés sont courts ; « Candidate number: » et « Desk number: » se
  // coupaient dans la case de droite : un par ligne.
  const short = (f: IdField) => (f.label ?? "").length <= 12;
  for (let i = 0; i < fields.length; i += 1) {
    const [a, b] = [fields[i], short(fields[i]) && fields[i + 1] && short(fields[i + 1]) ? fields[i + 1] : undefined];
    if (b) i += 1;
    rows.push(b
      ? String.raw`\noindent ${fieldLabel(a, w)}~\makebox[0.5\textwidth]{\hrulefill}\hfill ${fieldLabel(b, w)}~\makebox[0.22\textwidth]{\hrulefill}\par\vspace{10pt}`
      : String.raw`\noindent ${fieldLabel(a, w)}~\makebox[0.6\textwidth]{\hrulefill}\par\vspace{10pt}`);
  }
  return rows;
}

/** Tableau des points par question, la dernière ligne vide pour le correcteur (douze questions au plus). */
function pointsTableTex(points: number[], w: CoverWords): string[] {
  if (!points.length || points.length > 12) return [];
  const total = points.reduce((s, p) => s + p, 0);
  return [
    String.raw`\begin{center}\renewcommand{\arraystretch}{1.5}\small`,
    String.raw`\begin{tabular}{|${"c|".repeat(points.length + 1)}}\hline`,
    String.raw`${points.map((_, i) => i + 1).join(" & ")} & \textbf{${w.totalLabel.replace(/\s*:$/, "")}}\\\hline`,
    String.raw`${points.join(" & ")} & ${total}\\\hline`,
    String.raw`${points.map(() => "").join(" & ")} & \\[0.5cm]\hline`,
    String.raw`\end{tabular}\end{center}`,
  ];
}

/**
 * Garde : le cours, son établissement s'il est saisi, la date, les champs à remplir, la durée et le
 * total des points, puis les consignes : la ligne qui dit ce que contient l'examen, puis celles de
 * l'annale quand elle en a, sinon les consignes génériques (`generated`, déjà en LaTeX).
 */
function coverTex(layout: ExamLayout, o: { course: CourseConfig; w: CoverWords; dateTex: string; durationMin: number | null; totalPts: number; generated: string[]; points: number[] }): string {
  const { course: c, w } = o;
  const instructions = layout.cover.instructions.length ? [o.generated[0], ...layout.cover.instructions.map(texEscape)] : o.generated;
  return [
    String.raw`\thispagestyle{empty}`,
    String.raw`\begin{center}`,
    String.raw`{\Large\textbf{${courseTitle(c)}}}\\[6pt]`,
    String.raw`{\large ${texEscape(examKindText(c, w))}}\\[4pt]`,
    ...c.universityLines.map((u) => String.raw`{\small ${texEscape(u)}}\\[2pt]`),
    o.dateTex,
    String.raw`\end{center}`,
    String.raw`\vspace{0.3cm}\noindent\rule{\textwidth}{0.6pt}\par\vspace{10pt}`,
    ...idFieldsTex(layout.cover.idFields, w),
    o.durationMin
      ? String.raw`\noindent\textbf{${w.durationLabel}} ${durationText(o.durationMin, w)}\hfill\textbf{${w.totalLabel}} ${pointsText(o.totalPts, w)}\par\vspace{4pt}`
      : String.raw`\noindent\hfill\textbf{${w.totalLabel}} ${pointsText(o.totalPts, w)}\par\vspace{4pt}`,
    String.raw`\noindent\rule{\textwidth}{0.6pt}`,
    String.raw`\vspace{0.4cm}\par\noindent{\large\textbf{${w.instructions}}}\par\smallskip`,
    String.raw`\begin{enumerate}\setlength{\itemsep}{3pt}`,
    ...instructions.map((i) => String.raw`\item ${i}`),
    String.raw`\end{enumerate}\vspace{0.3cm}`,
    ...(layout.cover.pointsTable ? pointsTableTex(o.points, w) : []),
  ].join("\n");
}

function cover(layout: ExamLayout, f: CoverFacts): string {
  // Sans garde (annale rédigée qui commence par son premier exercice) : rien avant l'exercice 1.
  // Un QCM et des questions composées gardent la leur (la convention de réponse y est écrite).
  if (f.form === "written" && !layout.page.cover) return "";
  const w = courseWords();
  const course = getCourse(currentCourse());
  const dateTex = localDate(f.dateLabel, w);
  if (f.form === "qcm") {
    // Convention traduite : la phrase détectée dans les annales est souvent en anglais.
    const parts = [f.nQcm ? w.qcmCount(f.nQcm) : "", f.nOpen ? w.openCount(f.nOpen) : ""].filter(Boolean).join(` ${w.and} `);
    return coverTex(layout, {
      course, w, dateTex, durationMin: f.durationMin, totalPts: f.totalPts, points: f.points,
      generated: [w.contains(parts, f.totalPts), ...(f.nQcm ? [`${w.qcmConvention} ${w.tick}`] : []), w.onSheet],
    });
  }
  if (f.form === "blocks") {
    return coverTex(layout, {
      course, w, dateTex, durationMin: f.durationMin, totalPts: f.totalPts, points: f.points,
      generated: [w.blocks(f.n, f.totalPts), w.blocksHow, w.onSheet],
    });
  }
  const total = f.questions.reduce((s, q) => s + qPoints(q), 0);
  const fc = formatContextFor(currentCourse());
  return coverTex(layout, {
    course, w, dateTex, durationMin: durationOf(fc), totalPts: total, points: f.questions.map(qPoints),
    generated: [w.exercises(f.questions.length, total), ...(fc.documents ? [w.documents[fc.documents]] : []), w.onSheet, w.readCarefully],
  });
}

function chrome(layout: ExamLayout) {
  return (form: ExamForm, dateLabel: string): string[] => {
    const id = currentCourse();
    const c = getCourse(id);
    const w = courseWords();
    const foot = String.raw`\newcommand{\FOOTDATE}{${localDate(dateLabel, w)}}`;
    if (form !== "written") return [layoutChrome(layout, c, w), foot];
    // Hors registre : le gabarit par défaut du préambule (comportement historique de l'écrit).
    return [genericPreamble(), c.id !== id ? "" : layoutChrome(layout, c, w), foot];
  };
}

/** Le préambule commun (en 11 pt) à la taille et aux colonnes de la mise en page (lib/exam-preamble). */
function preamble(layout: ExamLayout) {
  return (src: string) => shapePreamble(src, { size: layout.font.size, columns: layout.questions.columns, paper: layout.page.paper });
}

/** Le PDF de la mise en page paramétrique `layout`, pour le cours courant. */
export function layoutPdf(layout: ExamLayout): ExamPdf {
  const w = courseWords();
  const color = solutionColor("neutral");
  return {
    layout,
    preamble: preamble(layout),
    chrome: chrome(layout),
    cover: async (f) => cover(layout, f),
    // « Part 1 -- … » : l'espace d'un \quad de l'EPFL se lisait comme un trou (« Part 1    – »).
    qcm: localQcmLabels(w, color, false, " -- "),
    blocks: localBlockLabels(w, color),
    written: localWrittenLabels(w, (n) => headNumber(layout.numbering, n, w.question).num),
    logo: false,
  };
}
