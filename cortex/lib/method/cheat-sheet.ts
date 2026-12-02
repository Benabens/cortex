import fs from "node:fs";
import path from "node:path";
import { q } from "@/db/q";
import { compileExamPdf } from "@/lib/exam-latex";
import { shapePreamble } from "@/lib/exam-preamble";
import { examsDir } from "@/lib/paths";
import { storage } from "@/lib/storage";
import { esc, texEscape } from "@/lib/tex-escape";
import { assertTexSafe, TexHazardError } from "@/lib/tex-guard";
import { mathTex } from "@/lib/tex-rich";
import { ExerciseError } from "./exercises";
import { parseMarkdown, type Block, type Inline } from "./md-blocks";

/**
 * LA CHEAT SHEET EN PDF (B23, format 5) — la fiche que l'étudiant a itérée en Markdown, composée par la
 * chaîne LaTeX des examens : préambule du dépôt (10 pt, deux colonnes, forme préchauffée dans l'image),
 * texte échappé, formules validées par `mathTex`, garde `assertTexSafe` avant toute écriture, puis
 * `compileExamPdf`. Aucun modèle n'est appelé (rien de facturé) ; seul le temps de compilation est borné,
 * par cours et par jour. Le PDF `fiche-<id>.pdf` est servi par la route des examens, ligne à l'appui.
 */

export const CHEAT_SHEET_MAX_CHARS = 60_000;
export const CHEAT_SHEETS_PER_DAY = 20;
const LATEX_DIR = path.join(process.cwd(), "latex");

export type CheatSheet = { id: number; title: string; file: string };

/** Le Markdown de la fiche en PDF ; repli sur les formules en texte si une formule casse la compilation. */
export async function renderCheatSheet(markdown: string, title: string, day: string): Promise<CheatSheet> {
  if (markdown.length > CHEAT_SHEET_MAX_CHARS) throw new ExerciseError(413, `A cheat sheet is limited to ${CHEAT_SHEET_MAX_CHARS} characters.`);
  const blocks = parseMarkdown(markdown);
  if (!blocks.length) throw new ExerciseError(400, "The cheat sheet is empty.");
  await q.ensureTable("cheat_sheets");
  const done = await q.get<{ n: number | string }>(`SELECT count(*) n FROM cheat_sheets WHERE substr(created_at, 1, 10) = ?`, day);
  if (Number(done?.n ?? 0) >= CHEAT_SHEETS_PER_DAY) throw new ExerciseError(429, `${CHEAT_SHEETS_PER_DAY} cheat sheets per course and per day at most; try again tomorrow.`);

  const id = await q.insert(`INSERT INTO cheat_sheets (title, created_at) VALUES (?, ?)`, title, `${day} ${new Date().toISOString().slice(11, 19)}`);
  const base = `fiche-${id}`;
  try {
    const file = await storage().withLocalDir([examsDir()], async () => {
      fs.mkdirSync(examsDir(), { recursive: true });
      const build = async (plain: boolean) => {
        const tex = cheatSheetTex(blocks, title, day, plain);
        assertTexSafe(tex); // avant toute écriture : un source refusé n'est ni écrit ni compilé
        fs.writeFileSync(path.join(examsDir(), `${base}.tex`), tex);
        return compileExamPdf(base);
      };
      try {
        return await build(false);
      } catch (e) {
        if (e instanceof TexHazardError) throw e;
        return await build(true); // formules en texte : un PDF lisible vaut mieux que pas de PDF
      }
    });
    await q.run(`UPDATE cheat_sheets SET file = ? WHERE id = ?`, file, id);
    return { id, title, file };
  } catch (e) {
    await q.run(`DELETE FROM cheat_sheets WHERE id = ?`, id);
    if (e instanceof TexHazardError) throw new ExerciseError(400, "The cheat sheet contains LaTeX commands that are not allowed; write it in Markdown, formulas between $…$.");
    throw new ExerciseError(502, `The PDF could not be composed: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/** Les cheat sheets composées du cours COURANT, la plus récente d'abord. */
export async function listCheatSheets(): Promise<Array<CheatSheet & { created_at: string }>> {
  await q.ensureTable("cheat_sheets");
  const rows = await q.all<{ id: number | string; title: string; file: string; created_at: string }>(
    `SELECT id, title, file, created_at FROM cheat_sheets WHERE file IS NOT NULL ORDER BY id DESC LIMIT 50`,
  );
  return rows.map((r) => ({ ...r, id: Number(r.id) }));
}

/** Le source LaTeX complet de la fiche (exporté pour les tests : la garde et la compilation le lisent tel quel). */
export function cheatSheetTex(blocks: Block[], title: string, day: string, plain = false): string {
  const preamble = shapePreamble(fs.readFileSync(path.join(LATEX_DIR, "preamble.tex"), "utf8"), { size: 10, columns: 2 });
  return [
    preamble,
    String.raw`\newcommand{\FOOTDATE}{${texEscape(day)}}`,
    String.raw`\examchromefalse\pagestyle{empty}`,
    String.raw`\begin{document}`,
    String.raw`\newgeometry{margin=1.2cm}`,
    String.raw`\noindent{\large\textbf{${esc(title)}}}\hfill{\small ${texEscape(day)}}\par\vspace{2pt}\hrule\vspace{4pt}`,
    String.raw`\begin{multicols}{2}\small`,
    blocks.map((b) => blockTex(b, plain)).join("\n"),
    String.raw`\end{multicols}`,
    String.raw`\end{document}`,
  ].join("\n");
}

function inlineTex(xs: Inline[], plain: boolean): string {
  return xs.map((x) => {
    switch (x.t) {
      case "text": return esc(x.v);
      case "strong": return `\\textbf{${inlineTex(x.c, plain)}}`;
      case "em": return `\\emph{${inlineTex(x.c, plain)}}`;
      case "code": return `\\texttt{${esc(x.v)}}`;
      case "math": {
        const m = plain ? null : mathTex(x.v);
        return m ? `$${m}$` : esc(`$${x.v}$`);
      }
      case "link": return `${inlineTex(x.c, plain)} {\\footnotesize(\\texttt{${esc(x.href)}})}`;
    }
  }).join("");
}

function blockTex(b: Block, plain: boolean): string {
  switch (b.t) {
    case "heading":
      return b.level === 1 ? `\\par\\medskip{\\normalsize\\textbf{${inlineTex(b.c, plain)}}}\\par\\smallskip`
        : b.level === 2 ? `\\par\\smallskip{\\textbf{${inlineTex(b.c, plain)}}}\\par`
          : `\\par{\\itshape ${inlineTex(b.c, plain)}}\\par`;
    case "para": return `${inlineTex(b.c, plain)}\\par`;
    case "list": {
      const env = b.ordered ? "enumerate" : "itemize";
      const opts = b.ordered && b.start !== 1 ? `nosep,leftmargin=*,start=${b.start}` : "nosep,leftmargin=*";
      const items = b.items.map((it) => {
        const box = it.checked === null ? "" : it.checked ? "$\\boxtimes$ " : "$\\square$ ";
        return `\\item ${box}${inlineTex(it.c, plain)}${it.children.length ? `\n${it.children.map((c) => blockTex(c, plain)).join("\n")}` : ""}`;
      });
      return [`\\begin{${env}}[${opts}]`, ...items, `\\end{${env}}`].join("\n");
    }
    case "code":
      return [
        "\\par\\smallskip",
        ...b.v.split("\n").map((l) => (l.trim() ? `\\noindent\\texttt{${"~".repeat(l.length - l.trimStart().length)}${esc(l.trimStart())}}\\par` : "\\smallskip")),
        "\\smallskip",
      ].join("\n");
    case "math": {
      const m = plain ? null : mathTex(b.v);
      return m ? `\\[ ${m} \\]` : `${esc(b.v)}\\par`;
    }
    case "quote": return `\\begin{quote}\n${b.c.map((c) => blockTex(c, plain)).join("\n")}\n\\end{quote}`;
    case "table": {
      const n = Math.max(1, b.head.length);
      const row = (cells: Inline[][]) => cells.map((c) => inlineTex(c, plain)).join(" & ") + " \\\\";
      return [
        `{\\footnotesize\\noindent\\begin{tabularx}{\\linewidth}{${"X".repeat(n)}}`,
        "\\toprule",
        row(b.head.map((c) => [{ t: "strong", c } as Inline])),
        "\\midrule",
        ...b.rows.map(row),
        "\\bottomrule",
        "\\end{tabularx}}\\par\\smallskip",
      ].join("\n");
    }
    case "hr": return "\\par\\smallskip\\hrule\\smallskip";
  }
}
