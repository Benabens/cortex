import { currentUser } from "@/db/context";
import { currentCourse } from "@/db/client";
import { q } from "@/db/q";
import { slugify } from "@/lib/course-create";
import { findChapter, getPlanChapters } from "@/lib/course-plan";
import { getCourse } from "@/lib/courses";
import { resolveExamFormat } from "@/lib/exam-format";
import { rankedHits } from "@/lib/search";
import { ERROR_LOG_PATH, rankedRules } from "./error-log";
import { attemptsOf, ExerciseError, exerciseForServer, isSolution, sheetForServer, SHEET_TYPES, stripInlineSolution, type SheetRef } from "./exercises";
import { noteBody, noteTitle, typeForPath, today } from "./note-format";
import { listNotes, readNote } from "./notes";
import { revisionFormatGuide } from "./playbook";
import { examFieldsFor, getProfile } from "./profile";
import { studyThemes } from "./targets";

/**
 * LES 8 FORMATS DE RÉVISION (B23, méthode) — `revisionKit` rassemble ce qu'il faut pour écrire une page
 * d'un format (playbook formats.md) : où l'écrire dans le dossier (D3, format B5), son en-tête, son
 * squelette, et la matière tirée de Cortex (passages du cours, énoncés, journal d'erreurs, fiches). La
 * page elle-même est rédigée par l'assistant de l'étudiant, dans son dossier : rien n'est généré ici,
 * donc rien n'est facturé (D9 inchangé). La cheat sheet passe ensuite par la chaîne LaTeX (cheat-sheet.ts).
 *
 * D7 tient aussi ici : un corrigé n'entre dans le kit (corrigé commenté, annale disséquée) que pour un
 * exercice réussi ou déjà révélé ; sinon l'assistant passe par reveal_solution, qui le compte raté.
 */

export const REVISION_FORMATS = [
  "visualiser", "lecture_methods", "reviews", "error_log", "cheat_sheet", "box", "dissected_exam", "commented_solution",
] as const;
export type RevisionFormat = (typeof REVISION_FORMATS)[number];

/** Ce qui désigne le sujet d'une page : une notion, un chapitre, une feuille ou une annale (et un exercice). */
export type RevisionSubject = { topic?: string; chapter?: string; sheet?: string; exercise?: number };

export type Material = { source: string; kind: string; title: string | null; text: string };
export type KitExercise = {
  n: number; label: string; statement: string; solution: string | null;
  status: "solved" | "revealed" | "attempted" | "not_attempted";
};
export type RevisionKit = {
  format: RevisionFormat;
  title: string;
  path: string;
  header: string;
  template: string;
  guide: string;
  material: Material[];
  exercises: KitExercise[] | null;
  error_log: Array<{ rule: string; count: number; where: string | null }>;
  next_step: string;
};

type Lang = "fr" | "en";
type Spec = {
  needs: "topic" | "chapter" | "sheet" | "exam" | null;
  path: (slug: string, n?: number) => string;
  title: Record<Lang, string>;
  sections: Record<Lang, string[]>;
};

const SPECS: Record<RevisionFormat, Spec> = {
  visualiser: {
    needs: "topic", path: (s) => `fiches/visualiseur-${s}.md`,
    title: { fr: "Visualiseur pas à pas", en: "Step-by-step visualiser" },
    sections: {
      fr: ["Ce qui évolue", "État 0", "Étapes (un état par étape, ce qui change et pourquoi)", "État final", "Pièges sur les états intermédiaires"],
      en: ["What evolves", "State 0", "Steps (one state per step, what changes and why)", "Final state", "Traps in the intermediate states"],
    },
  },
  lecture_methods: {
    needs: "chapter", path: (s) => `cours/${s}-cours-et-methodes.md`,
    title: { fr: "Cours et méthodes", en: "Lecture and methods" },
    sections: {
      fr: ["Le cours minimal", "Les méthodes (un coup nommé par méthode)", "Où chaque méthode est tombée (annales)", "Pièges"],
      en: ["The minimal lecture", "The methods (one named move each)", "Where each method fell (past exams)", "Traps"],
    },
  },
  reviews: {
    needs: "chapter", path: (s) => `cours/review-${s}.md`,
    title: { fr: "Review du cours", en: "Lecture review" },
    sections: {
      fr: ["Questions", "Cartes (recto / verso)", "Résumé", "Pièges", "Progression"],
      en: ["Questions", "Cards (front / back)", "Summary", "Traps", "Progress"],
    },
  },
  error_log: {
    needs: null, path: () => ERROR_LOG_PATH,
    title: { fr: "Journal d'erreurs", en: "Error log" },
    sections: {
      fr: ["Top 5 à retester (classé par coût)", "Entrées (✗ écrit · ✓ attendu · ⇒ règle (×N))"],
      en: ["Top 5 to re-test (ranked by cost)", "Entries (✗ written · ✓ expected · ⇒ rule (×N))"],
    },
  },
  cheat_sheet: {
    needs: null, path: () => "fiches/cheat-sheet.md",
    title: { fr: "Cheat sheet", en: "Cheat sheet" },
    sections: {
      fr: ["Règles de l'examen", "Formules et résultats clés", "Méthodes en une ligne", "Pièges (journal d'erreurs)"],
      en: ["Exam rules", "Key formulas and results", "Methods in one line", "Traps (error log)"],
    },
  },
  box: {
    needs: "topic", path: (s) => `fiches/box-${s}.md`,
    title: { fr: "Box", en: "Box" },
    sections: {
      fr: ["La notion en une phrase", "Ce que j'écris le jour de l'examen", "Exemple minimal", "Pièges"],
      en: ["The notion in one sentence", "What I write on exam day", "Minimal example", "Traps"],
    },
  },
  dissected_exam: {
    needs: "exam", path: (s, n) => `annales/${s}-ex${n ?? 1}-dissequee.md`,
    title: { fr: "Annale disséquée", en: "Dissected past exam" },
    sections: {
      fr: ["Énoncé (résumé)", "La modélisation : ce qu'il fallait voir", "Le déroulé pas à pas", "Où j'ai bloqué et pourquoi", "La règle à retenir"],
      en: ["Statement (summary)", "The modelling: what had to be seen", "Step by step", "Where I got stuck and why", "The rule to keep"],
    },
  },
  commented_solution: {
    needs: "sheet", path: (s) => `series/${s}-corrige-commente.md`,
    title: { fr: "Corrigé commenté", en: "Commented solution" },
    sections: {
      fr: ["Boîte à outils de la feuille", "Exercice par exercice : résolution commentée", "Pièges", "Astuces"],
      en: ["Toolbox of the sheet", "Exercise by exercise: commented solving", "Traps", "Tricks"],
    },
  },
};

/** Bornes du kit : de quoi écrire une page, pas le cours entier. */
const PASSAGES = 6;
const PASSAGE_CHARS = 1_500;
const STATEMENT_CHARS = 4_000;
const SOLUTION_CHARS = 6_000;
const FICHES_CHARS = 16_000;
const EXAM_TYPES = new Set(["final", "midterm", "sample_questions"]);
/** Documents qui portent des corrigés : feuilles d'exercices et annales. */
const withSolutions = (type: string) => SHEET_TYPES.has(type) || EXAM_TYPES.has(type);

const clipText = (s: string, max: number) => (s.length <= max ? s : `${s.slice(0, max - 1).trimEnd()}…`);

/** Le kit d'une page du format `format` sur `subject`, dans le cours COURANT. */
export async function revisionKit(format: RevisionFormat, subject: RevisionSubject): Promise<RevisionKit> {
  const spec = SPECS[format];
  const course = getCourse(currentCourse());
  const lang: Lang = (await resolveExamFormat().catch(() => null))?.language === "fr" ? "fr" : "en";
  const need = (what: keyof RevisionSubject, label: string): string => {
    const v = String(subject[what] ?? "").trim();
    if (!v) throw new ExerciseError(400, `The ${format} format needs “${label}”.`);
    return v;
  };

  let name = "";
  let material: Material[] = [];
  let exercises: KitExercise[] | null = null;
  let n: number | undefined;
  if (spec.needs === "topic") {
    name = need("topic", "topic");
    material = await passages(name);
  } else if (spec.needs === "chapter") {
    const ref = need("chapter", "chapter");
    const ch = findChapter(await getPlanChapters().catch(() => []), ref);
    name = ch ? `${ch.title}${ch.subtitle ? ` (${ch.subtitle})` : ""}` : ref;
    material = await passages(ch ? `${ch.title} ${ch.subtitle ?? ""}` : ref, { exams: format === "lecture_methods" });
  } else if (spec.needs === "sheet") {
    const s = await sheetForServer(need("sheet", "sheet"));
    name = s.sheet.title;
    exercises = await Promise.all(s.parts.map((p) => kitExercise(s.sheet, p)));
  } else if (spec.needs === "exam") {
    n = subject.exercise ?? 1;
    const ex = await exerciseForServer(need("sheet", "sheet (the past exam)"), n);
    name = ex.sheet.title;
    exercises = [await kitExercise(ex.sheet, ex)];
  }

  const log = await readNote(ERROR_LOG_PATH).catch(() => null);
  const errorLog = log ? rankedRules(log.content).slice(0, 5).map(({ rule, count, where }) => ({ rule, count, where })) : [];
  if (format === "cheat_sheet") material = await cheatSheetMaterial(course, lang);

  const path = spec.path(slugify(name).slice(0, 60).replace(/-+$/, "") || "notion", n);
  const matiere = course.examCode || course.name || course.id;
  const header = ["---", `matiere: ${matiere}`, `type: ${typeForPath(path)}`, "semaine: -", `maj: ${today()}`, "---"].join("\n");
  const title = `${spec.title[lang]}${name ? ` — ${name}` : ""}`;
  const template = [header, "", `# ${title}`, "", ...spec.sections[lang].flatMap((s) => [`## ${s}`, ""])].join("\n");
  const withheld = (exercises ?? []).filter((e) => e.status === "attempted" || e.status === "not_attempted").map((e) => e.n);
  // D3 : une page qui existe déjà (le journal d'erreurs, presque toujours) se met à jour sur place, jamais remplacée.
  const exists = await readNote(path).catch(() => null);
  const next = [
    exists
      ? `The page ${path} already exists in the student's course folder: update it in place, keeping every entry and edit of the student (the local file is the source of truth), with the template as a guide; then sync_course.`
      : `Write the page at ${path} in the student's course folder, starting with the header above and following the template; then sync_course.`,
    withheld.length ? `Solutions withheld for exercise(s) ${withheld.join(", ")} (D7): the student attempts first (check_answer), then reveal_solution if asked — it counts as missed — and you call build_revision_page again.` : "",
    format === "cheat_sheet" ? "When the student validates it, call render_cheat_sheet with the final Markdown to get the PDF." : "",
  ].filter(Boolean).join(" ");
  return {
    format, title, path, header, template, guide: revisionFormatGuide(REVISION_FORMATS.indexOf(format) + 1),
    material, exercises, error_log: errorLog, next_step: next,
  };
}

/** Un exercice du kit : son corrigé seulement s'il est réussi ou déjà révélé (D7). */
async function kitExercise(sheet: SheetRef, p: { n: number; label: string; statement: string; solution: string | null }): Promise<KitExercise> {
  const attempts = await attemptsOf(sheet.id, p.n);
  const status: KitExercise["status"] = attempts.some((a) => a.kind === "revealed") ? "revealed"
    : attempts.some((a) => a.kind === "check" && a.verdict === "correct") ? "solved"
      : attempts.length ? "attempted" : "not_attempted";
  const open = status === "solved" || status === "revealed";
  return { n: p.n, label: p.label, statement: clipText(p.statement, STATEMENT_CHARS), solution: open && p.solution ? clipText(p.solution, SOLUTION_CHARS) : null, status };
}

/**
 * Les passages du cours sur `query`, les plus pertinents d'abord ; avec `exams`, aussi les exercices
 * d'annales où le sujet est tombé. D7 : jamais un corrigé de feuille ni d'annale (l'examen disséqué garde
 * le sien jusqu'à une tentative), et un énoncé de feuille ou d'annale est coupé avant sa solution intégrée.
 */
async function passages(query: string, opts: { exams?: boolean } = {}): Promise<Material[]> {
  const hits = (await rankedHits(query, 60, "or").catch(() => []))
    .filter((h) => !(withSolutions(h.sourceType) && isSolution({ title: h.sourceTitle, path: h.sourcePath })));
  const seen = new Set<number>();
  const unique = hits.filter((h) => !seen.has(Number(h.itemId)) && seen.add(Number(h.itemId)));
  const course = unique.filter((h) => !EXAM_TYPES.has(h.sourceType)).slice(0, PASSAGES);
  const exams = opts.exams ? unique.filter((h) => EXAM_TYPES.has(h.sourceType)).slice(0, 4) : [];
  const picked = [...course, ...exams];
  if (!picked.length) return [];
  const ids = picked.map((h) => Number(h.itemId));
  const rows = await q.all<{ id: number | string; text: string | null }>(`SELECT id, text FROM items WHERE id IN (${ids.map(() => "?").join(",")})`, ...ids);
  const text = new Map(rows.map((r) => [Number(r.id), String(r.text ?? "")]));
  return picked
    .map((h) => {
      const raw = (text.get(Number(h.itemId)) ?? "").replace(/\s+\n/g, "\n").trim();
      const body = withSolutions(h.sourceType) ? stripInlineSolution(raw) : raw;
      return { source: h.sourceTitle, kind: EXAM_TYPES.has(h.sourceType) ? "past_exam" : h.sourceType, title: h.title, text: clipText(body, PASSAGE_CHARS) };
    })
    .filter((m) => m.text);
}

/** La matière d'une cheat sheet : les règles de l'examen, ce qui tombe, puis les fiches de l'étudiant (la cheat sheet s'itère à partir d'elles). */
async function cheatSheetMaterial(course: { id: string; examCode?: string | null }, lang: Lang): Promise<Material[]> {
  const out: Material[] = [];
  const profile = await getProfile(currentUser()).catch(() => null);
  const rules = profile ? Object.entries(examFieldsFor(profile, course)).filter(([, v]) => v !== null && String(v).trim()) : [];
  if (rules.length) out.push({ source: "student profile", kind: "exam_rules", title: lang === "fr" ? "Règles de l'examen" : "Exam rules", text: rules.map(([k, v]) => `${k}: ${String(v)}`).join("\n") });
  const traps = await studyThemes("what_comes_up", 10).catch(() => []);
  if (traps.length) out.push({ source: "notes/ce-qui-tombe.md", kind: "what_comes_up", title: null, text: traps.map((t) => `- ${t}`).join("\n") });
  let budget = FICHES_CHARS;
  for (const meta of (await listNotes()).filter((m) => m.path.startsWith("fiches/") && m.path !== "fiches/cheat-sheet.md")) {
    if (budget <= 200) break;
    const note = await readNote(meta.path);
    if (!note) continue;
    const text = clipText(noteBody(note.content).trim(), budget);
    budget -= text.length;
    out.push({ source: meta.path, kind: "student_fiche", title: noteTitle(text), text });
  }
  return out;
}
