import { currentCourse } from "@/db/client";
import { reportDegraded } from "@/lib/failure-report";
import { nowStr, q } from "@/db/q";
import { DEFAULT_COURSE, getCourse } from "@/lib/courses";
import { annaleExercisePoints, exercisePoints } from "@/lib/exam-points";
import type { Archetype } from "@/lib/archetypes";
import { profile, type Slot } from "@/lib/course-profile";
import { EXAM_OUTPUT_MAX_TOKENS, HARD_STOP_CODES, hardTaskEffort, completeJson, completeText, completeVia, extractJson, llmErrorCode } from "@/lib/llm";
import { generationShortfallCause, type ShortfallCause } from "@/lib/shortfall-cause";
import { search } from "@/lib/search";
import { difficultyBlockForExam } from "@/lib/difficulty";
import { buildExamArtifact, buildExerciseArtifact, examOrder } from "@/lib/exam-latex";
import { numberExamQuestions } from "@/lib/subq-numbers";
import { withSubqPoints } from "@/lib/subq-points";
import { currentExamGenre, examBudgetFor, readStoredProfile } from "@/lib/exam-format";
import { annaleExtracts } from "@/lib/exam-layout-model";
import { dueConcepts, markTested } from "@/lib/schedule";
import { loadJobCheckpoint, saveJobCheckpoint } from "@/lib/jobs";
import { markDelivered, type Counts, type Delivered, type DeliveredResult } from "@/lib/job-delivery";
import { examsDir } from "@/lib/paths";
import { storage } from "@/lib/storage";
import { referencePaths } from "@/lib/sources";
import { verifyAndHarden, type VerifyReport } from "@/lib/verify";
import fs from "node:fs";
import path from "node:path";
import { DATA_RULE, dataBlock, sanitizeCorpus } from "@/lib/prompt-safety";
import { excludedSourceIds, withoutExtractLabel } from "@/lib/source-scope";
import { examSummaryLabel } from "@/lib/exam-summary";
import { currentLocale } from "@/lib/i18n/current";
import { examKindLabel } from "@/lib/exam-template";
import { repairExerciseClosers } from "@/lib/tex-closers";
import { selfContainedLines } from "@/lib/self-contained";
import { genLightEnabled, verifyLabelsHidden } from "@/lib/verif-switches";
import { lightCheckExercises } from "@/lib/light-review";
import { corpusOrderBy } from "@/lib/corpus-order";
import { tokenize } from "@/lib/text";

const EXAM_DIR = () => examsDir();

/** Suffixe `?course=` pour les liens fichiers servis (vide pour cs-202 → URLs identiques à avant). */
function courseQ(): string {
  const c = currentCourse();
  return c === DEFAULT_COURSE ? "" : `?course=${c}`;
}

export type ExamQuestion = {
  concept: string;
  category?: string; // catégorie du profil du cours
  statement_tex: string;
  solution_tex: string;
  source_inspiration?: string;
  difficulty?: number;
  points?: number;
  // figure rendue (PNG dans examsDir, déjà injectée dans statement_tex) + valeurs
  // vérité déclarées par la spec (base de la vérification déterministe P4). Additifs.
  figureFile?: string | null;
  figureTruth?: Record<string, number> | null;
};
export type ExamSpec = { title: string; questions: ExamQuestion[]; duration_min?: number };

// ---------- Contexte de génération ----------
function trunc(s: string, n: number) {
  return s.length > n ? s.slice(0, n) + " […]" : s;
}

/** Échantillon diversifié d'items du corpus pour un ou plusieurs types de source. */
async function sampleByType(types: string[], perItem: number, maxItems: number): Promise<{ src: string; text: string }[]> {
  const ph = types.map(() => "?").join(",");
  const excluded = await excludedSourceIds();
  const rows = (await q.all<{ sid: number; src: string; text: string }>(
    `SELECT s.id sid, s.title src, i.text text
     FROM items i JOIN sources s ON s.id = i.source_id
     WHERE s.type IN (${ph}) AND length(i.text) > 120
     ORDER BY s.recency_weight DESC, RANDOM() LIMIT ?`,
    ...types,
    maxItems * 4
  )).filter((r) => !excluded.has(Number(r.sid))); // hors programme, archives d'organisation : pas du contenu
  const out: { src: string; text: string }[] = [];
  const perSrc = new Map<string, number>();
  for (const r of rows) {
    const n = perSrc.get(r.src) ?? 0;
    if (n >= 2) continue;
    perSrc.set(r.src, n + 1);
    out.push({ src: r.src, text: trunc(r.text, perItem) });
    if (out.length >= maxItems) break;
  }
  return out;
}

async function gatherContext() {
  const weaknesses = (
    await q.all<{ topic: string; description: string | null }>(
      `SELECT topic, description FROM weaknesses ORDER BY severity DESC, logged_at DESC LIMIT 6`
    )
  ).map((w) => ({ topic: w.topic, note: trunc(w.description ?? "", 400) }));

  const due = await dueConcepts(8);

  // FORMAT = les vrais finals cochés en référence (priorité absolue). Sinon repli récents.
  const refs = await referencePaths();
  let styleRows: { src: string; text: string }[];
  if (currentCourse() === DEFAULT_COURSE) {
    // cs-202 : contexte figé, à l'octet (invariant de non-régression).
    if (refs.length) {
      const ph = refs.map(() => "?").join(",");
      styleRows = await q.all<{ src: string; text: string }>(
        `SELECT s.title src, i.text text FROM items i JOIN sources s ON s.id = i.source_id
         WHERE s.path IN (${ph}) AND length(i.text) > 120
         ORDER BY s.year DESC, RANDOM() LIMIT 18`,
        ...refs
      );
    } else {
      styleRows = await q.all<{ src: string; text: string }>(
        `SELECT s.title src, i.text text FROM items i JOIN sources s ON s.id = i.source_id
         WHERE s.type IN ('final','midterm') ORDER BY s.year DESC, RANDOM() LIMIT 12`
      );
    }
  } else {
    styleRows = await annaleExtracts(refs, (await readStoredProfile())?.layout?.model ?? null, await currentExamGenre());
  }
  // Sans annale : les questions d'exemple officielles de l'enseignant donnent le style à imiter.
  if (!styleRows.length) {
    styleRows = await q.all<{ src: string; text: string }>(
      `SELECT s.title src, i.text text FROM items i JOIN sources s ON s.id = i.source_id
       WHERE s.type = 'sample_questions' ORDER BY ${await corpusOrderBy({ sources: "s", items: "i" })} LIMIT 12`
    );
  }
  const style = styleRows.slice(0, 12).map((r) => ({ src: r.src, excerpt: trunc(r.text, 1600) }));

  // CONTENU = tout le corpus, en priorité les séries d'exos + le reste (trimé pour la vitesse).
  // 'site' (sites HTML de révision des cours additionnels) est sans effet pour cs-202 (aucun item de ce type).
  const exercises = await sampleByType(["exercise", "serie", "site"], 550, 8);
  const reviews = await sampleByType(["review"], 320, 6);
  const cheats = await sampleByType(["cheatsheet"], 400, 3);
  const course = await sampleByType(["course_pdf"], 320, 4);

  return { weaknesses, due, style, exercises, reviews, cheats, course };
}

/** Contexte de génération (résolu) — utilisé par tous les prompt builders. */
type Ctx = Awaited<ReturnType<typeof gatherContext>>;

const EXAM_SCHEMA = {
  type: "object",
  properties: {
    title: { type: "string", description: "ex. « CS-202 Computer Systems — Final Exam »" },
    duration_min: { type: "integer", description: "180 (3 heures)" },
    questions: {
      type: "array",
      items: {
        type: "object",
        properties: {
          category: { type: "string", description: "« Networking » | « OS » | « C » | « Project »" },
          concept: { type: "string", description: "Titre court de l'exercice (ex. « Subnets and packets »)" },
          statement_tex: { type: "string", description: "Énoncé COMPLET en LaTeX (corps seulement, voir contrat). Sous-questions \\subq, énumérateurs \\cn, code lstlisting, figures tikz." },
          solution_tex: { type: "string", description: "Corrigé détaillé en LaTeX, par sous-question." },
          source_inspiration: { type: "string", description: "D'où vient l'inspiration (final/série/lecture)" },
          points: { type: "integer", description: "Barème total de l'exercice (ex. 50, 30, 25, 15, 10)" },
        },
        required: ["category", "concept", "statement_tex", "solution_tex", "points"],
        additionalProperties: false,
      },
    },
  },
  required: ["title", "questions"],
  additionalProperties: false,
} as const;

/**
 * Schéma de sortie de l'examen : celui de cs-202 à l'identique ; pour un autre cours, sans ses
 * exemples (titre CS-202, « 180 (3 heures) », catégories Networking/OS/C), que le modèle recopiait.
 */
function examSchema() {
  if (currentCourse() === DEFAULT_COURSE) return EXAM_SCHEMA;
  const { questions } = EXAM_SCHEMA.properties;
  return {
    ...EXAM_SCHEMA,
    properties: {
      title: { type: "string", description: "code et nom du cours, puis le type d'examen" },
      duration_min: { type: "integer", description: `${examBudgetFor(currentCourse()).minutes} (durée de l'examen, en minutes)` },
      questions: {
        ...questions,
        items: {
          ...questions.items,
          properties: {
            ...questions.items.properties,
            category: { type: "string", description: "catégorie du sujet (celle de son créneau)" },
            concept: { type: "string", description: "Titre court du sujet" },
            points: { type: "integer", description: "Barème total du sujet" },
          },
        },
      },
    },
  };
}

/**
 * Plafond du prompt de génération (prompt complet + prompt de lot, en
 * caractères). Il REMPLACE l'empreinte figée du prompt comme garde : une
 * empreinte change à chaque évolution légitime des consignes, donc elle finissait
 * par être mise à jour sans être lue. Ce qui coûte cher, c'est l'enflure — un
 * corpus recopié en entier dans le prompt se paie à chaque génération. Le
 * prompt de référence pèse ~35 000 caractères : la marge absorbe l'ADN détecté
 * d'un cours, pas un ordre de grandeur. Vérifié par tests/prompt-safety.test.ts
 * (hermétique) et par scripts/regression-cs202.ts (corpus réel, en CI).
 */
export const PROMPT_MAX_CHARS = 50_000;

export async function buildPrompt(ctx: Ctx): Promise<string> {
  const p = profile();
  // Corpus importé = DONNÉE encadrée, jamais consigne (cf. lib/prompt-safety).
  const block = (title: string, items: { src: string; excerpt?: string; text?: string }[]) =>
    items.length ? [``, dataBlock(title, items)] : [];
  /**
   * Certains titres de blocs portent une CONTRAINTE, pas seulement une étiquette.
   * Un bloc sans données ne s'affiche pas : sans ce repli, un cours neuf (pas de
   * notes du staff, pas d'annales ingérées) générerait sans contrainte de scope
   * ni de forme. Le prompt est inchangé dès que les données existent.
   */
  const blockOrRule = (title: string, rule: string, items: { src: string; excerpt?: string; text?: string }[]) => {
    const b = dataBlock(title, items);
    return b ? [b] : [rule];
  };
  // calibrage de difficulté (cs-202) : la prof punit une idée fausse précise par exo.
  const diff = currentCourse() === DEFAULT_COURSE ? difficultyBlockForExam() : "";
  return [
    p.directivesBlock(),
    ``,
    p.visionBlock(),
    ``,
    ...(diff ? [diff, ``] : []),
    ...p.promptIntroFull(),
    ``,
    DATA_RULE,
    ``,
    ...blockOrRule(
      `LES VRAIS FINALS À IMITER (forme, types, ton, niveau, MISE EN PAGE)`,
      `Aucune annale n'est disponible : IMITE malgré tout la forme d'un vrai final du cours (types de questions, ton, niveau, mise en page).`,
      ctx.style,
    ),
    ``,
    ...blockOrRule(
      `SCOPE OFFICIEL (Study Guide + hints staff — ne génère QUE sur ces sujets)`,
      `Aucune note du staff n'est disponible : ne génère QUE sur les sujets du programme officiel du cours, rien d'inventé hors scope.`,
      [{ src: "staff-notes", text: await p.staffNotesText(5000) }],
    ),
    ...block(`SÉRIES D'EXERCICES & EXOS (matière d'entraînement — inspire-toi des mécaniques)`, ctx.exercises),
    ...block(`REVIEWS DE LECTURES / CONCEPTS FLAGUÉS`, ctx.reviews),
    ...block(`CHEAT SHEETS`, ctx.cheats),
    ...block(`COURS (slides)`, ctx.course),
    ``,
    `(léger, optionnel) Points faibles à éventuellement viser : ${ctx.weaknesses.length ? ctx.weaknesses.map((w) => w.topic).join(" · ") : "(aucun — couvre largement le programme)"}.`,
    `Concepts à ne pas oublier (révision espacée) : ${ctx.due.join(" · ") || "(aucun)"}.`,
    ``,
    p.latexContract(),
    ...selfContainedLines("exercise"),
    ``,
    `Pour chaque exercice : category, concept (titre court), points, statement_tex, solution_tex (corrigé détaillé : valeurs, raisonnement, points par sous-question). Rédige en français ; le vocabulaire technique reste en anglais comme dans les vrais examens. Réponds uniquement avec l'objet JSON.`,
  ].join("\n");
}

async function callClaude(ctx: Ctx): Promise<ExamSpec> {
  // Voie « API payante » explicite (bouton in-app historique) → provider anthropic forcé.
  // 'opus' → claude-opus-5-6 ou claude-sonnet-5-6 selon LLM_ALLOW_OPUS (mapping du provider, ex-GEN_MODEL) ; streaming interne.
  const res = await completeVia("anthropic", {
    prompt: await buildPrompt(ctx),
    model: "opus",
    maxTokens: 16000,
    thinking: "adaptive",
    json: { schema: examSchema() as unknown as object },
    effort: "high",
  });
  return JSON.parse(res.text || "{}") as ExamSpec;
}

// Examen factice pour tester le pipeline LaTeX sans IA.
function stubExam(_ctx: Ctx): ExamSpec {
  return {
    title: "CS-202 Computer Systems : Final Exam (dry-run)",
    duration_min: 180,
    questions: [
      {
        category: "Networking",
        concept: "Subnets and packets",
        points: 50,
        statement_tex: String.raw`Consider an Autonomous System (AS1) connected to the Internet.
\begin{center}\begin{tikzpicture}[node distance=1.3cm]
\node[host](A){$A_1$};\node[rtr,right=of A](R1){$R_1$};\node[rtr,right=of R1](R2){$R_2$};\node[srv,right=of R2](D){$D_1$};
\node[cloudnode,right=1.2cm of D]{Rest of the\\Internet};
\draw[netlink](A)--(R1) node[midway,above]{\cost{5}};\draw[netlink](R1)--(R2) node[midway,above]{\rate{1G}};\draw[netlink](R2)--(D);
\end{tikzpicture}\end{center}\figcaption{Figure 1: topology.}
\subq{1.1}{Packets seen by $R_1$}{30} List all packets seen at interface $e$ when $A_1$ loads \texttt{http://d1.epfl.ch}.\packetgrid{12}`,
        solution_tex: String.raw`ARP (resolve gateway), DNS query/response, TCP SYN/SYNACK/ACK, HTTP GET/response.`,
      },
      {
        category: "OS",
        concept: "Disk access and inodes",
        points: 25,
        statement_tex: String.raw`\subq{3.1}{Block accesses}{12} A process runs \texttt{open}, then \texttt{lseek} to offset 9000, then \texttt{read} 4\,KB. List the disk block accesses (4\,KB blocks, 12 direct pointers).\diskgrid{8}`,
        solution_tex: String.raw`Path resolution + inode + (single-indirect since offset 9000 with small blocks) index block + data block; justify each.`,
      },
    ],
  };
}

// ---------- Persistance ----------
export async function listExams() {
  await q.ensureTable("exams");
  // Un examen QCM range ses QCM dans qcm_items et sa partie ouverte dans exam_questions :
  // compter la seconde seule donnait « 1 question » à chaque examen QCM.
  await q.ensureTable("qcm_items");
  // Questions composées (lib/blocks) : une question = un bloc (scénario + sous-questions).
  await q.ensureTable("exam_blocks");
  let verifyCol = "NULL";
  let lightCount = "0";
  try {
    if ((await q.columns("exams")).includes("verify_summary")) verifyCol = "e.verify_summary";
    if ((await q.columns("exam_questions")).includes("verify_method")) lightCount = `(SELECT count(*) FROM exam_questions q WHERE q.exam_id = e.id AND q.verify_method = 'light')`;
  } catch {}
  const rows = await q.all<any>(
    `SELECT e.id, e.created_at, e.status, e.html_path, e.format_template, ${verifyCol} verify_summary,
            (SELECT count(*) FROM exam_questions q WHERE q.exam_id = e.id)
              + (SELECT count(*) FROM qcm_items i WHERE i.exam_id = e.id)
              + (SELECT count(*) FROM exam_blocks b WHERE b.exam_id = e.id) nq,
            (SELECT count(*) FROM exam_questions q WHERE q.exam_id = e.id) nwritten,
            (SELECT count(*) FROM exam_questions q WHERE q.exam_id = e.id AND q.verified = 1) nverified,
            ${lightCount} nlight
     FROM exams e WHERE e.format_template IS NULL OR e.format_template != 'exercise'
     ORDER BY e.created_at DESC, e.id DESC`
  );
  // Un seul listage du dossier (stockage objet : une requête, pas une par examen).
  const present = new Set((await storage().list(EXAM_DIR())).map((f) => path.basename(f.path)));
  return rows.map((r) => {
    const file = r.html_path ? path.basename(r.html_path) : "";
    // Énoncé/Corrigé : seulement des fichiers qui EXISTENT (un .tex n'est pas un énoncé lisible).
    const readable = !!file && /\.(pdf|html)$/.test(file) && present.has(file);
    const qcm = r.format_template === "qcm";
    // Page en ligne /mock/N : examens QCM et à questions composées.
    const online = qcm || r.format_template === "blocks";
    const solutions = file.endsWith(".pdf") ? `${path.basename(file, ".pdf")}-corrige.pdf` : "";
    const url = readable ? `/exam/${file}${courseQ()}` : null;
    return {
      id: r.id,
      createdAt: r.created_at,
      status: r.status,
      kind: qcm ? "qcm" as const : r.format_template === "blocks" ? "blocks" as const : "written" as const,
      questionCount: Number(r.nq ?? 0),
      // Examen écrit : le compte vient de ses exercices, pas du rapport du moteur (lib/exam-summary).
      // Généré en mode light : aucun libellé de vérification, même interrupteur retiré.
      verifySummary: examSummaryLabel(r.verify_summary ?? null, currentLocale(), { verified: Number(r.nverified ?? 0), total: Number(r.nwritten ?? 0) }, verifyLabelsHidden(Number(r.nlight ?? 0) > 0 ? "light" : null)),
      // Page en ligne, TOUJOURS ouvrable (examen 4 de CS-290 : sans PDF, la carte n'ouvrait rien).
      onlineUrl: online ? `/mock/${r.id}${courseQ()}` : url,
      url,
      solutionsUrl: readable && solutions && present.has(solutions) ? `/exam/${solutions}${courseQ()}` : null,
      // Examen QCM (ou à questions composées) sans PDF lisible : il se recompile gratuitement (sans le modèle).
      pdfMissing: online && !url,
    };
  });
}

export async function deleteExam(id: number) {
  const row = await q.get<{ html_path: string | null }>(`SELECT html_path FROM exams WHERE id = ?`, id);
  await q.run(`DELETE FROM exam_questions WHERE exam_id = ?`, id);
  for (const t of ["block_parts", "exam_blocks"]) {
    try { await q.run(`DELETE FROM ${t} WHERE exam_id = ?`, id); } catch { /* table absente : aucun bloc */ }
  }
  await q.run(`DELETE FROM exams WHERE id = ?`, id);
  if (row?.html_path) {
    const baseNoExt = path.basename(row.html_path).replace(/\.[^.]+$/, "");
    for (const b of [baseNoExt, `${baseNoExt}-corrige`]) {
      for (const ext of ["pdf", "html", "tex", "log", "aux"]) {
        await storage().remove(path.join(EXAM_DIR(), `${b}.${ext}`));
      }
    }
  }
}

/** Brief de génération destiné au LLM : tout le contexte + le format JSON attendu. */
export async function buildBrief(): Promise<string> {
  const ctx = await gatherContext();
  return [
    await buildPrompt(ctx),
    ``,
    `--- FORMAT DE SORTIE ATTENDU ---`,
    `Écris un JSON valide conforme exactement à ce schéma (clés en anglais, statement_tex/solution_tex en LaTeX) :`,
    JSON.stringify(examSchema(), null, 2),
  ].join("\n");
}

async function ensureExamCols() {
  // V — méthode de vérif (additif) : « deterministic » (prouvé) | « llm » (relecture) | « unverified ».
  try { await q.ensureColumns("exam_questions", ["verified", "verify_issue", "verify_method"]); } catch {}
  try { await q.ensureColumns("exams", ["verify_summary"]); } catch {}
}

/** Enregistre un examen rédigé : DB + artefact (PDF LaTeX, sinon HTML lisible) + répétition espacée. */
export async function persistExam(given: ExamSpec, report?: VerifyReport, counts: Counts = {}): Promise<{ id: number; url: string; texError?: string }> {
  if (!given?.questions?.length) throw new Error("ExamSpec vide ou invalide (aucune question).");
  await ensureExamCols();
  // Exercices rangés dans l'ordre de l'examen (celui du PDF), sous-questions numérotées d'après
  // leur place : \subq{N.k}, quoi qu'ait écrit le modèle (lib/subq-numbers). `order[pos]` garde
  // l'indice d'origine, celui du rapport de vérification.
  const order = examOrder(given.questions);
  // Hors CS-202 (figé) : les points des sous-questions font ceux de l'exercice (lib/subq-points).
  const numbered = numberExamQuestions(order.map((i) => given.questions[i]));
  const spec: ExamSpec = { ...given, questions: currentCourse() === DEFAULT_COURSE ? numbered : numbered.map(withSubqPoints) };

  const weaknessIds = (await q.all<{ id: number }>(`SELECT id FROM weaknesses`)).map((r) => r.id);
  // L'examen, ses exercices et la marque « livré » du job, ensemble : une reprise ne l'enregistre pas deux fois.
  const written = await q.tx(async () => {
    const id = await q.insert(
      `INSERT INTO exams (format_template, targeted_weakness_ids, status) VALUES (?,?,?)`,
      "final",
      JSON.stringify(weaknessIds),
      "ready"
    );
    for (const [pos, question] of spec.questions.entries()) {
      const r = report?.results?.find((x) => x.index === order[pos]);
      const verified = r ? r.verified : null;
      await q.run(
        `INSERT INTO exam_questions (exam_id, concept, statement_html, solution_html, source_inspiration, verified, verify_issue, verify_method)
         VALUES (?,?,?,?,?,?,?,?)`,
        id, question.concept, question.statement_tex, question.solution_tex, question.source_inspiration ?? null, verified, r?.issue ?? null, r?.method ?? null
      );
    }
    // Génération seule : pas de compte « non vérifiés », même dans la base (export du compte).
    const summary = report ? `ok=${report.ok} corrigés=${report.fixed} durcis=${report.regenerated} retirés=${report.removed}${genLightEnabled() ? "" : ` non-vérifiés=${report.unverified}`}` : null;
    const d: Delivered = { kind: "exam", id, spec, summary, dateLabel: nowStr().slice(0, 10), counts };
    await markDelivered(d);
    return d;
  });
  const out = await finishWritten(written);
  await markTested([...spec.questions.map((question) => question.concept), ...(await dueConcepts(6))]);
  return { id: out.id, url: out.url, texError: out.texError };
}

/** L'artefact d'un examen ou d'un exercice enregistré (PDF, sinon HTML). Rejouable : la reprise d'un job y repasse (lib/job-delivery). */
export async function finishWritten(d: Extract<Delivered, { kind: "exam" | "exercise" }>): Promise<DeliveredResult> {
  const { file, texError } = d.kind === "exam" ? await buildExamArtifact(d.spec, d.id, d.dateLabel) : await buildExerciseArtifact(d.question, d.id, d.dateLabel);
  await q.run(`UPDATE exams SET html_path = ? WHERE id = ?`, file, d.id);
  if (d.summary) await q.run(`UPDATE exams SET verify_summary = ? WHERE id = ?`, d.summary, d.id);
  return { id: d.id, url: `/exam/${file}${courseQ()}`, texError, ...d.counts };
}

// ---------------- EXERCICE CIBLÉ : 1 exo qualité examen, sans garde ----------------

export function pickArchetype(target: string): Archetype {
  const t = target.toLowerCase();
  const archetypes = profile().archetypes;
  let best = archetypes[0];
  let score = -1;
  for (const a of archetypes) {
    const s = a.topics.filter((k) => t.includes(k)).length + (t.includes(a.category.toLowerCase()) ? 1 : 0);
    if (s > score) { score = s; best = a; }
  }
  return best;
}

/** Ratisse le corpus pour un sujet ciblé — priorité ABSOLUE aux past-exams (Final/Midterm). */
export async function gatherTargetedContext(target: string) {
  const groups = await search(target, 40, "or");
  const byType: Record<string, { src: string; text: string }[]> = {};
  for (const g of groups)
    for (const h of g.hits) {
      const row = await q.get<{ text: string }>("SELECT text FROM items WHERE id = ?", h.itemId);
      if (!row) continue;
      (byType[g.sourceType] ??= []).push({ src: h.sourceTitle, text: trunc(row.text, 500) });
    }
  const take = (types: string[], n: number) => types.flatMap((t) => byType[t] ?? []).slice(0, n);
  return {
    pastexams: take(["final", "midterm"], 6),
    exercises: take(["exercise", "serie"], 6),
    course: take(["course_pdf"], 4),
    reviews: take(["review"], 5),
    cheats: take(["cheatsheet"], 3),
    refImage: profile().refImageFor(undefined, target),
  };
}

export type ExerciseInput = { target?: string; imageRel?: string; note?: string };

/**
 * Prompt de l'exercice ciblé (voie mono-passe : repli de l'architecte, et voie
 * directe quand l'architecte est indisponible). Extrait de la génération pour
 * être vérifiable : c'est un prompt qui embarque le corpus de l'étudiant, donc
 * l'encadrement de lib/prompt-safety doit s'y appliquer comme sur l'examen
 * complet — l'oublier ici rouvrait exactement le trou qu'il ferme ailleurs.
 */
export function buildTargetedPrompt(
  ctx: Awaited<ReturnType<typeof gatherTargetedContext>>,
  opts: { target?: string; note?: string; imageRel?: string } = {},
): string {
  const target = (opts.target ?? "").trim();
  const note = opts.note ? sanitizeCorpus(opts.note) : undefined;
  const imageRel = opts.imageRel;
  const seed = target || (opts.note ?? "");
  const a = pickArchetype(seed);
  const pts = a.id === "c-reading" ? 10 : a.id === "labs-reading" ? 15 : a.category === "Networking" ? 40 : 25;
  const block = (title: string, items: { src: string; text: string }[]) => {
    const b = dataBlock(title, items);
    return b ? [``, b] : [];
  };
  const p = profile();
  // image → exo : si une image est fournie, le modèle l'ouvre, comprend le concept/type
  // (et l'erreur de l'étudiant si une note est jointe), puis génère un NOUVEL exo du même type.
  const imageLead = imageRel
    ? [
        `═══ IMAGE D'EXERCICE FOURNIE — POINT DE DÉPART ═══`,
        `Ouvre et observe attentivement l'image : ${imageRel} (outil Read). C'est un exercice (d'examen, de série, ou un exo que l'étudiant a raté).`,
        note ? `Note de l'étudiant (ce qu'il n'a pas compris / pourquoi il a buté) : « ${note} »` : ``,
        `Identifie le CONCEPT et le TYPE de raisonnement testés${note ? " ET l'erreur sous-jacente" : ""}. Puis génère un NOUVEL exercice qui teste LE MÊME concept / la même technique, sur un SETUP DIFFÉRENT (autres nombres, autre instance, nombres NON RONDS), dans le FORMAT des examens du cours. NE recopie PAS l'image — produis du neuf du même niveau.`,
        target ? `Sujet additionnel précisé par l'étudiant : « ${sanitizeCorpus(target)} ».` : ``,
        ``,
      ].filter((x) => x !== ``).concat(``)
    : [];
  // Ancrage vision : cs-202 l'a déjà dans exerciseLead (refImage) → on n'ajoute le bloc QUE pour
  // les cours additionnels ou quand une image est fournie → cs-202 sans image inchangé.
  const visionLead = currentCourse() !== DEFAULT_COURSE || imageRel ? [p.visionBlock(), ``] : [];
  const corpus = [
    ...block(`PAST-EXAMS DU MÊME TYPE (PRIORITÉ ABSOLUE — le format de la prof)`, ctx.pastexams),
    ...block(`SÉRIES D'EXERCICES + CORRIGÉS`, ctx.exercises),
    ...block(`COURS`, ctx.course),
    ...block(`REVIEWS / CHEAT SHEETS`, [...ctx.reviews, ...ctx.cheats]),
  ];
  return [
    p.directivesBlock(),
    ``,
    ...visionLead,
    ...imageLead,
    ...p.exerciseLead(target || a.concept, a, pts, imageRel ?? ctx.refImage),
    ...(corpus.length ? [``, DATA_RULE, ...corpus] : []),
    ``,
    p.latexContract(),
    ...selfContainedLines("exercise"),
    ``,
    `Réponds UNIQUEMENT avec l'objet JSON {category, concept, statement_tex, solution_tex, points}. Aucun outil au-delà de Read, aucun fichier.`,
    JSON.stringify(ONE_EX_SCHEMA, null, 2),
  ].join("\n");
}

export async function generateTargetedExercise(
  input: string | ExerciseInput,
  opts: { onStep?: StepCb } = {}
): Promise<{ id: number; url: string; texError?: string }> {
  const t0 = Date.now();
  const step = opts.onStep ?? (() => {});
  // entrée : texte simple, objet {target,imageRel,note}, ou JSON encodé (target du job).
  const norm: ExerciseInput = typeof input === "string" ? (input.trim().startsWith("{") ? JSON.parse(input) : { target: input }) : input;
  const target = (norm.target ?? "").trim();
  const imageRel = norm.imageRel?.trim() || undefined;
  if (!target && !imageRel) throw new Error("Donne un sujet OU une image d'exercice.");

  // le pipeline ARCHITECTE multi-passes (conception du piège → rédaction →
  // critique adversariale + révision → vérif justesse) est désormais la voie de TOUT cours
  // (persona/archétypes/barème dérivés du profil ; moules/figures de l'ADN détecté) — plus de
  // routage par matière. Entrées : IMAGE, ou TEXTE riche classé. La voie mono-passe
  // ci-dessous reste le REPLI si l'architecte échoue.
  if (target || imageRel) {
    try {
      const { architectExercise } = await import("@/lib/architect");
      const stepFn = opts.onStep ?? (() => {});
      if (imageRel) {
        const res = await architectExercise(target, { onStep: opts.onStep, image: imageRel, note: norm.note });
        return { id: res.id, url: res.url, texError: res.texError };
      }
      // Texte : détecter le type. Court → sujet direct (pas d'appel). Riche → classification.
      const { classifyTargetText, isRichText } = await import("@/lib/intake");
      if (isRichText(target)) {
        stepFn("Analyse de l'entrée (sujet · consigne · log de faiblesses)…", 6);
        const cls = await classifyTargetText(target);
        if (cls.kind === "weakness_log" && cls.weaknesses.length) {
          const { createWeakness } = await import("@/lib/weaknesses");
          for (const w of cls.weaknesses) {
            try { await createWeakness({ topic: w.topic, description: w.description, severity: w.severity, source: "log", analyzed: true }); } catch {}
          }
          const top = [...cls.weaknesses].sort((a, b) => b.severity - a.severity)[0];
          stepFn(`${cls.weaknesses.length} faiblesse(s) extraite(s) : exo ciblé sur « ${top.topic} »`, 10);
          const res = await architectExercise(top.topic, { onStep: opts.onStep });
          return { id: res.id, url: res.url, texError: res.texError };
        }
        if (cls.kind === "statement") {
          stepFn(`Consigne détectée → exo NEUF du même type (« ${cls.focus} »)`, 10);
          const res = await architectExercise(cls.focus, { onStep: opts.onStep, statement: target });
          return { id: res.id, url: res.url, texError: res.texError };
        }
        // subject riche : on cible le focus
        const res = await architectExercise(cls.focus || target, { onStep: opts.onStep });
        return { id: res.id, url: res.url, texError: res.texError };
      }
      const res = await architectExercise(target, { onStep: opts.onStep });
      return { id: res.id, url: res.url, texError: res.texError };
    } catch (e) {
      // repli mono-passe ci-dessous (résilience historique) — jamais un job planté pour un
      // échec d'architecte ; le repli est plus simple mais aboutit toujours.
      step(`Architecte indisponible (${(e as Error).message.slice(0, 60)}) → repli mono-passe`, 10);
    }
  }

  step("Contexte ciblé assemblé (cours + séries + past-exams + staff)", 12);
  // mots-clés d'ancrage : le texte si fourni, sinon le nom du concept de la note
  const seed = target || (norm.note ?? "");
  const ctx = await gatherTargetedContext(seed);
  const prompt = buildTargetedPrompt(ctx, { target, note: norm.note, imageRel });

  step(imageRel ? "Lecture de l'image + génération (LLM)…" : "Génération de l'exercice (LLM)…", 30);
  const text = await completeText({ prompt, model: "opus", effort: hardTaskEffort("generateTargetedExercise"), timeoutMs: 480_000 });
  let q = extractJson<ExamQuestion>(text);
  let report: VerifyReport | undefined;
  if (genLightEnabled()) {
    // Génération seule : les contrôles sans modèle, aucun autre appel.
    step("Mise au point de l'énoncé…", 70);
    const v = await lightCheckExercises([q], (m) => step(m, 82));
    q = v.questions[0] ?? q;
    report = v.report;
  } else {
    step("Vérification à l'aveugle + durcissement…", 70);
    try {
      const v = await verifyAndHarden({ title: q.concept, questions: [q] }, regenerateExercise, 2, (m) => step(m, 78));
      q = v.spec.questions[0] ?? q;
      report = v.report;
    } catch (e) {
      step(`Vérif interrompue : ${(e as Error).message}`, 82);
    }
  }
  step("Compilation du PDF (sans garde)…", 92);
  const out = await persistExercise(q, report);
  if (out.texError) step(`⚠ Compilation LaTeX échouée → repli HTML lisible (${out.texError.slice(0, 180)})`, 97);
  step(`Terminé ✓ (${Math.round((Date.now() - t0) / 1000)}s)`, 100);
  return out;
}

export async function persistExercise(given: ExamQuestion, report?: VerifyReport, sourceTag?: string): Promise<{ id: number; url: string; texError?: string }> {
  await ensureExamCols();
  const [question] = numberExamQuestions([given]);
  const written = await q.tx(async () => {
    const id = await q.insert(`INSERT INTO exams (format_template, status) VALUES ('exercise','ready')`);
    const r = report?.results?.[0];
    await q.run(
      `INSERT INTO exam_questions (exam_id, concept, statement_html, solution_html, source_inspiration, verified, verify_issue, verify_method) VALUES (?,?,?,?,?,?,?,?)`,
      id, question.concept, question.statement_tex, question.solution_tex, sourceTag ?? null, r?.verified ?? null, r?.issue ?? null, r?.method ?? null
    );
    const summary = report ? `ok=${report.ok} corrigés=${report.fixed} durcis=${report.regenerated}` : null;
    const d: Delivered = { kind: "exercise", id, question, summary, dateLabel: nowStr().slice(0, 10), counts: {} };
    await markDelivered(d);
    return d;
  });
  const out = await finishWritten(written);
  await markTested([question.concept]);
  return { id: out.id, url: out.url, texError: out.texError };
}

/** Voie API directe (optionnelle, payante). */
export async function generateExam(opts: { dry?: boolean } = {}): Promise<{ id: number; url: string }> {
  const ctx = await gatherContext();
  const spec = opts.dry ? stubExam(ctx) : await callClaude(ctx);
  return persistExam(spec);
}

// ---------------- Génération en LOTS (fiable, parallèle, résumable) ----------------

const ONE_EX_SCHEMA = {
  type: "object",
  properties: {
    category: { type: "string" },
    concept: { type: "string" },
    statement_tex: { type: "string" },
    solution_tex: { type: "string" },
    points: { type: "integer" },
  },
  required: ["category", "concept", "statement_tex", "solution_tex", "points"],
  additionalProperties: false,
} as const;

/** Délai d'un appel qui conçoit des exercices (lot ou régénération) : un lot de 3 << un appel de 6 ;
 *  surchargeable (P3 : « augmente le timeout par lot »). 15 min depuis Opus 5.5 en effort high : son
 *  appel le plus long au banc du 23/11/2026 a duré 554 s, trop près des 10 min d'avant. */
const exerciseTimeoutMs = () => Number(process.env.CORTEX_BATCH_TIMEOUT_MS) || 900_000;

/** Régénère UN exercice ciblé (même catégorie/barème) en corrigeant le diagnostic — boucle de durcissement. */
export async function regenerateExercise(q: ExamQuestion, diagnostic: string): Promise<ExamQuestion> {
  const p = profile();
  const prompt = [
    p.directivesBlock(),
    ``,
    ...p.regenLead(q.category, q.concept, q.points, diagnostic, p.refImageFor(q.category, q.concept)),
    ``,
    p.latexContract(),
    ...selfContainedLines("exercise"),
    ``,
    `Réponds UNIQUEMENT avec l'objet JSON {category, concept, statement_tex, solution_tex, points}. statement_tex/solution_tex en LaTeX. Aucun fichier.`,
    JSON.stringify(ONE_EX_SCHEMA, null, 2),
  ].join("\n");
  // Le délai de la conception d'un exercice : à 420 s, 2 régénérations sur 3 expiraient au banc du
  // 16/11 (ex9 ; la réussie a pris 305 s), et l'exercice gardait son corrigé jugé faux.
  // Sortie mesurée au banc (17/11) : 30 k tokens en moyenne, jamais sous la limite par défaut de 16 000.
  const text = await completeText({ prompt, model: "opus", effort: hardTaskEffort("regenerateExercise"), timeoutMs: exerciseTimeoutMs(), maxTokens: EXAM_OUTPUT_MAX_TOKENS });
  const r = extractJson<ExamQuestion>(text);
  return repairExerciseClosers({ ...r, category: q.category, points: q.points });
}

const BATCH_SCHEMA = {
  type: "object",
  properties: {
    questions: { type: "array", items: ONE_EX_SCHEMA },
  },
  required: ["questions"],
  additionalProperties: false,
} as const;

/**
 * Un autre exercice du même examen, rédigé par un autre appel en parallèle, et ce qui lui est réservé :
 * sa notion, et l'objet ou le montage que ses annales posent (`reserved`, tiré de la base). PHYS-114
 * (01/01/2027) : deux lots écrits chacun sans rien savoir de l'autre posaient le même anneau chargé.
 */
export type OtherSlot = { slot: Slot; reserved: string | null };

/** Thème d'un sujet : celui du brief (« THÈME : « … » »), sinon sa catégorie. */
export function slotTheme(s: Slot): string {
  return /THÈME : « ([^»]+) »/.exec(s.brief)?.[1]?.trim() || s.category;
}

/** Lignes des autres exercices de l'examen (vide s'il n'y en a pas). */
function othersBlock(others: OtherSlot[]): string[] {
  if (!others.length) return [];
  return [
    `═══ LES AUTRES EXERCICES DE CET EXAMEN (rédigés à part, en même temps : ne les recoupe pas) ═══`,
    ...others.map((o, k) => `- Autre ${k + 1} [${o.slot.category}, ${o.slot.points} pts] : THÈME « ${slotTheme(o.slot)} ». Lui sont RÉSERVÉS sa notion, son objet d'étude, son dispositif ou son cas, et ses formules${o.reserved ? ` (celui de ses annales est cité plus bas, « Autre ${k + 1} »)` : ""}.`),
    `Chacun de TES exercices prend une notion, un objet, un montage et des grandeurs à calculer qu'AUCUN de ces autres exercices n'utilise : jamais le même objet, le même dispositif, le même cas ni les mêmes formules sous un autre habillage.`,
    dataBlock(`OBJETS ET MONTAGES RÉSERVÉS AUX AUTRES EXERCICES (énoncés d'annales de leur notion)`, others.flatMap((o, k) => (o.reserved ? [{ src: `Autre ${k + 1} · ${slotTheme(o.slot)}`, text: o.reserved }] : []))),
  ].filter(Boolean).concat([``]);
}

export function buildBatchPrompt(ctx: Ctx, slots: Slot[], others: OtherSlot[] = []): string {
  const p = profile();
  // calibrage de difficulté (cs-202) : menu de pièges réels + style prof + distribution.
  const diff = currentCourse() === DEFAULT_COURSE ? difficultyBlockForExam() : "";
  return [
    p.directivesBlock(),
    ``,
    p.visionBlock(),
    ``,
    ...(diff ? [diff, ``] : []),
    ...p.promptIntroBatch(slots.length),
    ``,
    `═══ LES ${slots.length} EXERCICES À PRODUIRE (slots IMPOSÉS — respecte catégorie, barème, thème) ═══`,
    // le MOULE du slot (ADN détecté) est imposé quand il existe ; un slot sans
    // moule (ex. les slots historiques du cours par défaut) produit EXACTEMENT la ligne d'avant (byte-identique).
    ...slots.map((s, i) => `${i + 1}. [${s.category}, ${s.points} pts]${s.mold ? ` [MOULE : ${s.mold}]` : ""} ${s.brief}`),
    ``,
    // Le cours par défaut n'en reçoit jamais (architecte, prompt figé à l'octet).
    ...(currentCourse() === DEFAULT_COURSE ? [] : othersBlock(others)),
    DATA_RULE,
    ``,
    dataBlock(`MATIÈRE (extraits du corpus, pour ancrer le contenu)`, [
      ...new Set(slots.flatMap((s) => (s.matter ? [s.matter] : []))),
      ...ctx.style.slice(0, 6),
      ...ctx.exercises.slice(0, 5),
    ]),
    ``,
    `Concepts à couvrir si naturel : ${ctx.due.slice(0, 5).join(" · ")}${ctx.weaknesses.length ? " · faiblesses: " + ctx.weaknesses.map((w) => w.topic).join(" · ") : ""}`,
    ``,
    p.latexContract(),
    ...selfContainedLines("exercise"),
    ``,
    `Réponds UNIQUEMENT avec l'objet JSON {"questions":[{category,concept,statement_tex,solution_tex,points}, …]} — ${slots.length} exercices, dans l'ordre des slots. Aucun outil, aucun fichier, aucune prose.`,
    JSON.stringify(BATCH_SCHEMA, null, 2),
  ].join("\n");
}

const CKPT = () => path.join(examsDir(), ".gen-checkpoint.json");

async function generateBatch(ctx: Ctx, slots: Slot[], opts: { retryTruncated?: boolean; others?: OtherSlot[] } = {}): Promise<ExamQuestion[]> {
  // Crochet de TEST (inerte sauf si l'env est posé) : rend des questions déterministes sans appeler
  // le LLM → permet de prouver la RÉSILIENCE du pipeline de façon reproductible et gratuite.
  if (process.env.CORTEX_TEST_STUB_BATCH) {
    return slots.map((s, i) => ({
      category: s.category, concept: `Stub ${s.category} ${i + 1}`,
      statement_tex: String.raw`\subq{1.1}{Question de test}{${s.points}} Énoncé déterministe (test résilience).`,
      solution_tex: "Solution de test.", points: s.points,
    }));
  }
  // Réponse illisible → redemandée avec l'erreur (completeJson) ; sortie structurée si le fournisseur l'offre.
  const r = await completeJson<{ questions: ExamQuestion[] }>({
    prompt: buildBatchPrompt(ctx, slots as any, opts.others),
    model: "opus", effort: hardTaskEffort("generateBatch"),
    timeoutMs: exerciseTimeoutMs(),
    json: { schema: BATCH_SCHEMA },
    // Prod du 13/11 (job 2) : la réflexion d'un lot de 2 exercices remplissait les 16 000 tokens
    // de sortie (15 760 en moyenne) : lots coupés, facturés, puis refaits exercice par exercice.
    // Effort des sites difficiles (lib/llm/types : high, plus de clés justes au banc jugé du 23/11) ;
    // la limite laisse au lot la place de finir (banc du 17/11 : jusqu'à 62 k tokens).
    maxTokens: EXAM_OUTPUT_MAX_TOKENS,
  }, { check: (v) => (Array.isArray(v?.questions) ? null : "le champ « questions » (tableau) manque"), retryTruncated: opts.retryTruncated });
  const qs = Array.isArray(r.questions) ? r.questions : [];
  // réaligne catégorie/points sur les slots imposés
  // Accolades fermées en markdown réparées AVANT la vérification (lib/tex-closers) : sinon un
  // exercice juste est jugé faux pour son LaTeX et régénéré en entier.
  return qs.slice(0, slots.length).map((q, i) => repairExerciseClosers({ ...q, category: slots[i].category, points: slots[i].points, ...(slots[i].matter ? { concept: withoutExtractLabel(q.concept ?? "") || slots[i].category } : {}) }));
}

/**
 * Exercices d'un lot, alignés sur ses slots (null = pas d'exercice pour ce slot) ; ne lève jamais.
 * Le lot entier d'abord ; ce qui manque est redemandé SLOT PAR SLOT. Une réponse coupée par la
 * limite de longueur n'est pas redemandée telle quelle à plusieurs : elle ressortirait coupée
 * (job 2 de test-e2e-calcul-matriciel, 13/11 : 9 appels identiques, examen à 2 questions sur 4).
 */
async function generateSlots(ctx: Ctx, slots: Slot[], others: OtherSlot[] = []): Promise<{ qs: (ExamQuestion | null)[]; error: unknown }> {
  const qs: (ExamQuestion | null)[] = slots.map(() => null);
  const errors: unknown[] = [];
  try {
    const g = await generateBatch(ctx, slots, { retryTruncated: slots.length === 1, others });
    g.forEach((q, i) => { if (q) qs[i] = q; });
  } catch (e) { errors.push(e); }
  const hardStop = () => errors.find((e) => HARD_STOP_CODES.has(llmErrorCode(e) ?? ""));
  if (slots.length > 1 && qs.some((q) => !q) && !hardStop()) {
    await Promise.all(slots.map(async (slot, i) => {
      if (qs[i]) return;
      try { qs[i] = (await generateBatch(ctx, [slot], { others }))[0] ?? null; } catch (e) { errors.push(e); }
    }));
  }
  // Tout rattrapé : l'échec du lot entier ne compte plus. Sinon une garde (plafond, quota…)
  // l'emporte, quel que soit l'appel parallèle qui a échoué en dernier : elle bloque le comblement.
  if (qs.every(Boolean)) return { qs, error: null };
  return { qs, error: hardStop() ?? errors[errors.length - 1] ?? new Error("lot incomplet") };
}

/**
 * Ce qui est réservé à chaque sujet : l'objet ou le montage que posent les exercices d'annales de sa
 * notion (exam_exercises, première phrase de l'énoncé le plus récent), lu en base, sans modèle. Rien
 * pour un sujet sans notion indexée.
 */
async function reservedBySlot(slots: Slot[]): Promise<Map<Slot, string>> {
  const out = new Map<Slot, string>();
  for (const s of new Set(slots)) {
    const theme = slotTheme(s);
    const row = await q.get<{ statement: string | null }>(
      `SELECT e.statement AS statement FROM exam_exercises e JOIN topics t ON t.id = e.topic_id
       WHERE t.label = ? AND e.statement IS NOT NULL ORDER BY (e.exam_year IS NULL), e.exam_year DESC, e.id LIMIT 1`, theme,
    ).catch(() => undefined);
    const first = (row?.statement ?? "").replace(/\s+/g, " ").trim().split(/(?<=[.?!])\s+/)[0] ?? "";
    if (first) out.set(s, first.slice(0, 240));
  }
  return out;
}

/** Les autres sujets de l'examen (ceux de `all` hors `mine`), avec ce qui leur est réservé. */
function othersOf(all: Slot[], mine: Slot[], reserved: Map<Slot, string>): OtherSlot[] {
  const own = new Set(mine);
  // Un autre sujet du MÊME thème (moins de thèmes que de sujets) n'est pas listé : on n'interdit pas
  // à un sujet sa propre notion.
  const mineThemes = new Set(mine.map(slotTheme));
  return all.filter((s) => !own.has(s) && !mineThemes.has(slotTheme(s))).map((slot) => ({ slot, reserved: reserved.get(slot) ?? null }));
}

/** Commandes de mise en forme des maths : elles ne disent rien de l'objet ni des grandeurs. */
const MATH_LAYOUT = new Set([
  "frac", "dfrac", "tfrac", "left", "right", "big", "Big", "bigl", "bigr", "mathrm", "mathbf", "mathit", "mathcal", "mathbb", "mathsf", "boldsymbol",
  "text", "textrm", "textbf", "textit", "operatorname", "cdot", "cdots", "ldots", "dots", "times", "quad", "qquad", "approx", "simeq", "sim", "equiv",
  "le", "ge", "leq", "geq", "ne", "neq", "in", "int", "iint", "iiint", "oint", "sum", "prod", "lim", "sqrt", "partial", "vec", "hat", "bar", "dot", "ddot",
  "overrightarrow", "overline", "underline", "langle", "rangle", "mid", "to", "rightarrow", "Rightarrow", "infty", "pm", "mp", "displaystyle", "begin", "end",
  "label", "nonumber", "hline", "det", "max", "min", "ln", "log", "exp", "pi", "sin", "cos", "tan", "cot", "sinh", "cosh", "tanh", "arcsin", "arccos",
  "arctan", "circ", "prime", "degree",
]);
/** Constantes universelles : elles ne distinguent pas un exercice d'un autre. */
const UNIVERSAL = new Set(["\\varepsilon_0", "\\epsilon_0", "\\mu_0", "\\hbar", "k_B", "N_A"]);
/** Segments mathématiques d'un énoncé : $…$, $$…$$, \[…\], \(…\) et environnements equation, align, gather. */
const MATH_SEGMENTS = /\$\$([\s\S]+?)\$\$|\$([^$]+)\$|\\\[([\s\S]+?)\\\]|\\\(([\s\S]+?)\\\)|\\begin\{(?:equation|align|gather|multline|eqnarray)\*?\}([\s\S]+?)\\end\{(?:equation|align|gather|multline|eqnarray)\*?\}/g;
/** Mots d'énoncé qui ne désignent ni un objet ni une grandeur (consignes, liaisons), sans accents. */
const STATEMENT_FILLER = new Set([
  "calculez", "calculer", "calcule", "determinez", "determiner", "exprimez", "exprimer", "montrez", "montrer", "donnez", "donner", "deduisez", "deduire",
  "expliquez", "expliquer", "justifiez", "justifier", "quelle", "quelles", "lequel", "laquelle", "suivant", "suivante", "suivants", "question", "questions",
  "reponse", "points", "exercice", "figure", "valeur", "valeurs", "partir", "entre", "autre", "autres", "comme", "cette", "selon", "toute", "toutes",
  "aussi", "alors", "ainsi", "etant", "leurs", "chaque", "elles", "ecrivez", "ecrire", "pourquoi", "comment", "compute", "determine", "explain", "express",
  "following", "answer", "value", "values", "given", "where", "which", "there", "their", "these", "those", "about", "using", "show", "write", "what",
]);

/** Formules et grandeurs d'un énoncé : symboles des maths (indices compris), sans la mise en forme. */
function formulaFeatures(tex: string): Set<string> {
  const out = new Set<string>();
  for (const m of tex.matchAll(MATH_SEGMENTS)) {
    // Les unités (« 4{,}7\\,\\mu\\mathrm{F} », « \\,\\mathrm{k\\Omega} ») ne sont pas des grandeurs de l'exercice.
    const seg = (m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5] ?? "").replace(/\\,\s*(?:\\mu\s*)?\\mathrm\{[^{}]*\}/g, " ");
    const sub = /(\\[A-Za-z]+|[A-Za-z])\s*_\s*(\{[^{}]*\}|\\?[A-Za-z0-9]+)/g;
    for (const x of seg.matchAll(sub)) {
      if (x[1].startsWith("\\") && MATH_LAYOUT.has(x[1].slice(1))) continue;
      const sym = `${x[1]}_${x[2].replace(/[{}\\\s]/g, "")}`;
      if (!UNIVERSAL.has(sym)) out.add(sym);
    }
    // Un symbole indicé ne compte qu'une fois : \varepsilon_0 n'ajoute pas \varepsilon.
    for (const x of seg.replace(sub, " ").matchAll(/\\([A-Za-z]+)/g)) if (!MATH_LAYOUT.has(x[1]) && !UNIVERSAL.has(`\\${x[1]}`)) out.add(`\\${x[1]}`);
  }
  return out;
}

/** Objets et grandeurs nommés dans le texte d'un énoncé (hors maths, commandes, options et environnements). */
function objectFeatures(tex: string): Set<string> {
  const text = tex
    .replace(MATH_SEGMENTS, " ")
    .replace(/\\(?:begin|end)\{[^}]*\}/g, " ")
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/\\[A-Za-z]+\*?/g, " ");
  return new Set(tokenize(text, 5).filter((w) => !STATEMENT_FILLER.has(w) && !/^\d/.test(w)));
}

const overlap = (a: Set<string>, b: Set<string>) => {
  const shared = [...a].filter((x) => b.has(x)).length;
  return { shared, ratio: Math.min(a.size, b.size) ? shared / Math.min(a.size, b.size) : 0 };
};

export type SimilarPair = { a: number; b: number; formulas: number; objects: number };

/**
 * CONTRÔLE DÉTERMINISTE DE RESSEMBLANCE entre les énoncés d'un examen, sans modèle : deux exercices se
 * ressemblent quand ils partagent au moins quatre symboles de formules ou de grandeurs (indices compris ;
 * mise en forme, unités et constantes universelles exclues), la moitié au moins des symboles du plus
 * court, ET au moins cinq mots d'objet ou de grandeur, 40 % au moins de ceux du plus court (hors mots
 * présents dans plus de la moitié des énoncés : le vocabulaire de la matière). PHYS-114 (01/01/2027) : deux anneaux
 * chargés λ0 + λ1 cos φ (charge totale, V et E sur l'axe) dans un examen de 4 exercices. Un énoncé
 * sans formule n'est jamais rapproché d'un autre par ce contrôle (limite connue : les matières sans maths).
 */
export function similarExercises(qs: Pick<ExamQuestion, "statement_tex">[]): SimilarPair[] {
  const f = qs.map((x) => formulaFeatures(x.statement_tex ?? ""));
  // Un mot présent dans plus de la moitié des énoncés de l'examen (« électrique », « charge »…) est le
  // vocabulaire de la matière : il ne rapproche pas deux exercices.
  const words = qs.map((x) => objectFeatures(x.statement_tex ?? ""));
  const df = new Map<string, number>();
  for (const w of words) for (const x of w) df.set(x, (df.get(x) ?? 0) + 1);
  const common = (x: string) => (df.get(x) ?? 0) >= 3 && (df.get(x) ?? 0) * 2 > qs.length;
  const o = words.map((w) => new Set([...w].filter((x) => !common(x))));
  const out: SimilarPair[] = [];
  for (let a = 0; a < qs.length; a++) {
    for (let b = a + 1; b < qs.length; b++) {
      const fm = overlap(f[a], f[b]);
      const ob = overlap(o[a], o[b]);
      if (fm.shared >= 4 && fm.ratio >= 0.5 && ob.shared >= 5 && ob.ratio >= 0.4) out.push({ a, b, formulas: fm.shared, objects: ob.shared });
    }
  }
  return out;
}

/**
 * « Mets l'accent sur… » (focus générique) — force 1-2 slots à porter sur le thème choisi
 * SANS monopoliser (le reste du blueprint est préservé). Catégorie/barème gardés ; on remplace par
 * un objet NEUF (les slots peuvent être partagés par référence) et on efface archetypeId pour que
 * pickArchetype rechoisisse selon le thème.
 * CS-202 (architecte) : le slot ciblé prend le thème pour brief, l'architecte rechoisit l'archétype.
 * Ailleurs, le focus est un ACCENT THÉMATIQUE : il remplace le thème du slot, jamais sa construction
 * (un focus « QCM de 20 questions » ne transforme pas un exercice en 20 sous-questions), et il ne
 * prend jamais tout l'examen dès qu'il y a plus de deux sujets.
 */
export function focusSlots(given: Slot[], focus: string, opts: { architect: boolean }): { slots: Slot[]; targeted: number } {
  // Focus qui nomme plusieurs chapitres, déjà servis un par sujet par le blueprint (Slot.focusBlock) :
  // le remplacer sur 1-2 sujets effacerait un chapitre nommé (PHYS-114, job 23 : le magnétisme).
  // Le reste de la demande (niveau, angle) accompagne chaque sujet qui couvre un bloc nommé.
  const served = given.filter((s) => s.focusBlock).length;
  if (served) {
    const request = (s: Slot) => ` Demande de l'étudiant pour l'examen : « ${focus} » (ce sujet en couvre le bloc « ${s.focusBlock} » ; jamais une forme ni un nombre de questions).`;
    return { slots: given.map((s) => (s.focusBlock && s.focusBlock !== focus ? { ...s, brief: s.brief + request(s) } : s)), targeted: served };
  }
  const slots = given.slice();
  const architect = opts.architect;
  const nFocus = architect ? Math.min(2, slots.length) : slots.length <= 2 ? 1 : 2;
  const accent = `THÈME : « ${focus} » (accent demandé par l'étudiant : un thème, jamais une forme ni un nombre de questions).`;
  for (let i = 0; i < nFocus; i++) {
    const j = slots.length - 1 - i;
    const brief = architect
      ? focus
      : /THÈME : « [^»]*»[^.]*\./.test(slots[j].brief) ? slots[j].brief.replace(/THÈME : « [^»]*»[^.]*\./, accent) : `${slots[j].brief} ${accent}`;
    // Le passage du sujet remplacé part avec lui.
    slots[j] = { ...(slots[j] as any), brief, archetypeId: undefined, matter: undefined };
  }
  return { slots, targeted: nFocus };
}

/**
 * GÉNÉRATION EN LOTS : 2 lots de 3 exos en parallèle (timeouts courts),
 * checkpoint disque par lot (résumable : un lot déjà réussi n'est pas rebrûlé),
 * puis vérif à l'aveugle + durcissement (garde-6), puis compilation PDF.
 */
export type StepCb = (step: string, progress: number) => void;

export async function generateExamViaClaudeCode(opts: { verify?: boolean; count?: number; focus?: string; onStep?: StepCb; jobId?: number } = {}): Promise<{ id: number; url: string; texError?: string; produced: number; requested: number; shortfallCause?: ShortfallCause; similar?: { a: string; b: string }[] }> {
  const t0 = Date.now();
  // progression MONOTONE : les lots/vérifs parallèles rapportent dans le désordre → max courant.
  const raw = opts.onStep ?? (() => {});
  let prog = 0;
  const step: StepCb = (s, pr) => { prog = Math.max(prog, pr); raw(s, prog); };
  step("Contexte assemblé (corpus + directives + blueprint)", 5);
  const ctx = await gatherContext(); // construit UNE fois par job (cache de contexte)
  // Blueprint : slots pilotés par les archétypes du cours × poids × faiblesses (repli : slots du profil).
  const p = profile();
  let slots: Slot[];
  // Nombre et focus demandés : un cours adaptatif en tire un sujet par chapitre (lib/coverage) ; les autres les ignorent.
  const request = { count: opts.count, focus: (opts.focus ?? "").trim() || undefined };
  try {
    slots = await p.buildBlueprint(request);
  } catch {
    slots = await p.examSlots(request);
  }
  // composeur (CS-202 calcul/trace) : l'utilisateur peut choisir le NOMBRE d'exercices. Défaut (count absent)
  // = longueur du blueprint → comportement HISTORIQUE inchangé (régression byte-identique). count>0
  // tronque ou ré-instancie cycliquement les slots du blueprint pour atteindre la longueur demandée.
  const want = opts.count && opts.count > 0 ? Math.min(12, Math.floor(opts.count)) : 0;
  const blueprintTotal = slots.reduce((s, x) => s + x.points, 0);
  if (want && want !== slots.length) {
    if (want < slots.length) slots = slots.slice(0, want);
    else { const base = slots.slice(); while (slots.length < want) slots.push(base[slots.length % base.length]); }
  }
  // Barème par exercice (lib/exam-points) : celui de l'annale quand elle le donne, sinon les poids des
  // slots sur le total du blueprint, quel que soit le nombre demandé. Hors CS-202, blueprint figé.
  if (currentCourse() !== DEFAULT_COURSE && slots.length) {
    const pts = exercisePoints(slots.map((s) => s.points), blueprintTotal, await annaleExercisePoints());
    slots = slots.map((s, i) => ({ ...s, points: pts[i] }));
  }
  const focus = (opts.focus ?? "").trim();
  if (focus && slots.length) {
    const f = focusSlots(slots, focus, { architect: currentCourse() === DEFAULT_COURSE });
    slots = f.slots;
    step(`Accent demandé : « ${focus} », ${f.targeted} exercice(s) ciblé(s)`, 5);
  }
  // (stub de test : vérifier des questions factices n'a aucun sens et appellerait le vrai LLM)
  const doVerify = opts.verify !== false && !process.env.CORTEX_TEST_STUB_BATCH;
  // Génération seule (CORTEX_GEN_MODE=light) : la vérification devient les contrôles sans modèle du lot.
  const light = genLightEnabled();
  // PERFECT B1 — cs-202 : CHAQUE question de l'examen complet passe par l'ARCHITECTE
  // (concevoir le piège → rédiger → audit adversarial → réviser), en parallèle borné.
  const useArchitect = currentCourse() === DEFAULT_COURSE;
  // RÉSILIENCE : on découpe TOUS les slots en lots (longueur réelle, pas plafonnée à 6).
  // Lots plus petits pour les cours sans architecte (one-shot) → plus parallèles, plus robustes
  // au timeout. cs-202 (architecte, 6 slots, BATCH=3) reste [3,3] — comportement INCHANGÉ.
  const BATCH = useArchitect ? 3 : 2;
  const chunk = <T,>(arr: T[], n: number): T[][] => { const o: T[][] = []; for (let i = 0; i < arr.length; i += n) o.push(arr.slice(i, i + n)); return o; };
  const batches = chunk(slots, BATCH).filter((b) => b.length);
  const nBatches = batches.length;
  // Hors architecte : chaque lot reçoit les autres sujets et ce qui leur est réservé (objet, montage).
  const reserved = useArchitect ? new Map<Slot, string>() : await reservedBySlot(slots).catch(() => new Map<Slot, string>());
  const others = (mine: Slot[]) => (useArchitect ? [] : othersOf(slots, mine, reserved));
  /** Sujet de chaque question rédigée (`generateSlots` rend ses questions alignées sur les sujets du lot). */
  const slotOf = new Map<ExamQuestion, Slot>();
  const auditAll: Record<string, unknown> = {};
  /** Slots restés sans exercice, par lot (comblés en fin de génération). */
  const missingByLot: Slot[][] = [];
  let lastError: unknown = null;
  // Exercices retirés par la vérification (clé fausse sans réparation) : cause d'un manque sans erreur du modèle.
  let verifyDropped = 0;
  // Exercices rédigés, puis vérifiés, tous lots confondus : l'étape les compte (lib/job-stage).
  let qDone = 0;
  let qChecked = 0;
  const qTotal = slots.length;

  // checkpoint : lots déjà générés lors d'un run précédent interrompu.
  // quand le run appartient à un JOB (opts.jobId), la progression est persistée
  // PAR LOT dans jobs.checkpoint_json (DB) : un worker tué et re-pompé reprend au lot
  // suivant, sans doublon. Sans job (scripts/tests) : fichier disque historique.
  const jobId = opts.jobId;
  type Ckpt = { at: number; batches: (ExamQuestion[] | null)[] };
  let saved: (ExamQuestion[] | null)[] = [null, null];
  if (typeof jobId === "number") {
    const j = await loadJobCheckpoint<Ckpt>(jobId);
    if (j && Array.isArray(j.batches) && Date.now() - (j.at ?? 0) < 2 * 3600_000) saved = j.batches;
  } else {
    try {
      const j = JSON.parse(fs.readFileSync(CKPT(), "utf8"));
      if (Array.isArray(j?.batches) && Date.now() - (j.at ?? 0) < 2 * 3600_000) saved = j.batches;
    } catch {}
  }
  const saveCkpt = async (batchIndex: number) => {
    if (typeof jobId === "number") {
      await saveJobCheckpoint(jobId, { at: Date.now(), batches: saved } satisfies Ckpt);
    } else {
      try { fs.mkdirSync(path.dirname(CKPT()), { recursive: true }); fs.writeFileSync(CKPT(), JSON.stringify({ at: Date.now(), batches: saved })); } catch {}
    }
    // Crochet de TEST (inerte sans l'env) : simule la MORT du worker juste après la
    // persistance d'un lot → preuve déterministe de la reprise sans perte.
    if (process.env.CORTEX_TEST_DIE_AFTER_BATCH === String(batchIndex)) process.exit(9);
  };

  /** Architecte par slot (pool de 2 dans le lot → ≤4 pipelines claude en parallèle au pic). */
  async function architectBatch(bslots: Slot[], lotIdx: number): Promise<ExamQuestion[]> {
    const { architectQuestion } = await import("@/lib/architect");
    const archs = profile().archetypes;
    const out: (ExamQuestion | null)[] = new Array(bslots.length).fill(null);
    const failed: number[] = [];
    let archError: unknown = null;
    let idx = 0;
    const worker = async () => {
      while (idx < bslots.length) {
        const k = idx++;
        const slot = bslots[k] as Slot & { archetypeId?: string };
        const a = (slot.archetypeId && archs.find((x) => x.id === slot.archetypeId)) || pickArchetype(`${slot.category} ${slot.brief}`);
        try {
          const r = await architectQuestion(a, a.concept, slot.points, {
            // Génération seule : ni audit adversarial ni révision.
            maxRounds: light ? 0 : 1,
            mold: (slot.mold as import("@/lib/molds").MoldKind | null) ?? null, // moule du slot (ADN)
            onStep: (m) => step(`Lot ${lotIdx + 1} · Q${k + 1} (${a.id}) · ${m}`, 10 + Math.round((qDone / qTotal) * 30)),
          });
          out[k] = { ...r.q, category: slot.category, points: slot.points };
          auditAll[`lot${lotIdx + 1}-q${k + 1}-${a.id}`] = r.auditLog;
        } catch (e) {
          failed.push(k);
          // Cause du manque seulement si le repli ne comble pas (plus bas) : une erreur rattrapée n'en est pas une.
          archError = e;
          step(`Lot ${lotIdx + 1} · Q${k + 1} : architecte échoué (${(e as Error).message.slice(0, 80)}) → repli one-shot`, 0);
        }
        qDone++;
        step(`Architecte : ${qDone}/${qTotal} exercices construits`, 10 + Math.round((qDone / qTotal) * 30));
      }
    };
    await Promise.all([worker(), worker()]);
    if (failed.length) {
      // repli one-shot pour les slots dont l'architecte a échoué — lui-même résilient (jamais throw).
      try {
        const fqs = await generateBatch(ctx, failed.map((k) => bslots[k]) as any);
        failed.forEach((k, j) => { if (fqs[j]) out[k] = fqs[j]; });
        if (failed.some((k) => !out[k])) lastError = archError;
      } catch (e) {
        lastError = e;
        step(`Lot ${lotIdx + 1} · repli one-shot échoué (${(e as Error).message.slice(0, 80)}) → questions manquantes ignorées`, 0);
      }
    }
    const qs = out.filter((q): q is ExamQuestion => !!q);
    missingByLot[lotIdx] = bslots.filter((_, k) => !out[k]);
    // RÉSILIENCE : on RENVOIE ce qu'on a (même partiel/vide). Un lot incomplet ne fait
    // JAMAIS échouer le job — l'examen sort avec les questions réussies, l'écart est loggé.
    if (qs.length < bslots.length) step(`Lot ${lotIdx + 1} : ${qs.length}/${bslots.length} questions (le reste a échoué et est ignoré)`, 0);
    return qs;
  }

  /**
   * PIPELINE : chaque lot est vérifié+durci DÈS qu'il est généré, sans attendre
   * l'autre lot (avant : gen des 2 lots PUIS vérif des 6) → les chaînes de vérif des 2 lots
   * tournent en parallèle (3+3), le mur d'attente séquentiel gen→verify disparaît.
   * maxAttempts de durcissement 3→2 (validé : cap du pire cas sans perte mesurée).
   */
  const settled = await Promise.all(
    batches.map(async (bslots, i) => {
      // un lot ne fait JAMAIS échouer le job : tout throw inattendu est rattrapé ici et
      // le lot rend simplement 0 question (les autres lots continuent, l'examen sort partiel).
      try {
        // Crochet de TEST (inerte sauf si l'env est posé) : force le timeout de certains lots
        // (« CORTEX_TEST_FAIL_BATCHES=0,1 ») pour prouver que le job CONTINUE et livre du partiel.
        if ((process.env.CORTEX_TEST_FAIL_BATCHES ?? "").split(",").filter(Boolean).includes(String(i)))
          throw new Error("timeout simulé (test de résilience)");
        let qs: ExamQuestion[];
        if (saved[i]?.length === bslots.length) {
          qs = saved[i]!;
          qDone += bslots.length;
          step(`${qDone}/${qTotal} exercices repris du checkpoint (lot ${i + 1}/${nBatches})`, 20);
        } else if (useArchitect) {
          step(`Lot ${i + 1}/${nBatches} : ARCHITECTE par question (piège → rédaction → audit adversarial)…`, 8 + i * 2);
          qs = await architectBatch(bslots, i);
          saved[i] = qs;
          await saveCkpt(i);
          step(`${qDone}/${qTotal} exercices construits par l'architecte ✓ (lot ${i + 1}/${nBatches}, ${Math.round((Date.now() - t0) / 1000)}s)`, 40);
        } else {
          // cours sans architecte : voie one-shot, RÉSILIENTE — le lot, puis chaque exercice manquant seul.
          step(`Lot ${i + 1}/${nBatches} : génération de ${bslots.length} exercices…`, 8 + i * 2);
          const r = await generateSlots(ctx, bslots, others(bslots));
          if (r.error) {
            lastError = r.error;
            step(`Lot ${i + 1}/${nBatches} : échec partiel (${(r.error as Error).message.slice(0, 80)})`, 8 + i * 2);
          }
          const got = r.qs.filter((q): q is ExamQuestion => !!q);
          r.qs.forEach((x, k) => { if (x) slotOf.set(x, bslots[k]); });
          missingByLot[i] = bslots.filter((_, k) => !r.qs[k]);
          if (got.length < bslots.length) step(`Lot ${i + 1} : ${got.length}/${bslots.length} questions (relancées en fin de génération)`, 0);
          qs = got; // peut être partiel ou vide → le job CONTINUE
          if (qs.length) {
            saved[i] = qs;
            await saveCkpt(i);
          }
          qDone += qs.length;
          step(`${qDone}/${qTotal} exercices rédigés ✓ (lot ${i + 1}/${nBatches}, ${Math.round((Date.now() - t0) / 1000)}s)`, 30);
        }
        if (!qs.length) return { questions: [], report: null as VerifyReport | null };
        if (!doVerify) return { questions: qs, report: null as VerifyReport | null };
        if (light) {
          step(`Lot ${i + 1}/${nBatches} : mise au point des énoncés…`, 45);
          const v = await lightCheckExercises(qs, (m) => step(`Lot ${i + 1} · ${m}`, 0));
          qChecked += qs.length;
          step(`${qChecked}/${qTotal} exercices prêts ✓ (lot ${i + 1}/${nBatches}, ${Math.round((Date.now() - t0) / 1000)}s)`, 70);
          return { questions: v.questions, report: v.report as VerifyReport | null };
        }
        step(`Lot ${i + 1}/${nBatches} : vérification à l'aveugle + durcissement (${qChecked}/${qTotal} exercices vérifiés)…`, 45);
        try {
          const v = await verifyAndHarden({ title: "", questions: qs }, regenerateExercise, 2, (m) => step(`Lot ${i + 1} · ${m}`, 0), { dropUnfixed: true });
          // Retirés compris : ils sont passés par la vérification, le compte finit au total.
          qChecked += qs.length;
          verifyDropped += Math.max(0, qs.length - v.spec.questions.length);
          step(`${qChecked}/${qTotal} exercices vérifiés ✓ (lot ${i + 1}/${nBatches}, ${Math.round((Date.now() - t0) / 1000)}s)`, 70);
          return { questions: v.spec.questions, report: v.report as VerifyReport | null };
        } catch (e) {
          reportDegraded("exam_verify", e);
          step(`Lot ${i + 1}, vérif interrompue : ${(e as Error).message}`, 70);
          return { questions: qs, report: null as VerifyReport | null };
        }
      } catch (e) {
        lastError = e;
        missingByLot[i] = bslots;
        step(`Lot ${i + 1}/${nBatches} : échec complet, lot ignoré (${(e as Error).message.slice(0, 80)})`, 0);
        return { questions: [] as ExamQuestion[], report: null as VerifyReport | null };
      }
    })
  );

  // NOMBRE GARANTI : les exercices manquants (lot échoué, question perdue, retirée à la
  // vérification — avec CORTEX_VERIFY_V2=1, clé fausse sans réparation comprise) sont relancés UNE fois, un par appel, sauf si la cause est une garde. Ils
  // s'ajoutent en fin d'examen avec leur propre rapport de vérification.
  // Slots manquants d'un lot = ses slots MOINS les questions qui en restent, appariés par
  // catégorie et barème (une question retirée à la vérification laisse SON slot, pas le
  // dernier du lot). Les questions restantes sont d'abord appariées aux sujets que la génération a
  // rendus ; ceux qu'elle a perdus passent en dernier, et sont donc relancés, eux et pas un voisin
  // de même barème.
  const redo: Slot[] = [];
  settled.forEach((s, i) => {
    const left = new Map<string, number>();
    for (const q of s.questions) left.set(`${q.category}|${q.points}`, (left.get(`${q.category}|${q.points}`) ?? 0) + 1);
    const known = new Set(missingByLot[i] ?? []);
    for (const slot of [...batches[i].filter((x) => !known.has(x)), ...batches[i].filter((x) => known.has(x))]) {
      const key = `${slot.category}|${slot.points}`;
      const n = left.get(key) ?? 0;
      if (n > 0) left.set(key, n - 1);
      else redo.push(slot);
    }
  });
  // RESSEMBLANCE (hors architecte) : de deux énoncés qui se ressemblent (`similarExercises`, sans modèle),
  // le second est refait UNE fois, dans la relance déjà prévue pour les manquants ; sinon il est signalé.
  type Placed = { s: number; k: number; slot: Slot };
  const rewrite: (Placed & { other: ExamQuestion })[] = [];
  if (!useArchitect) {
    const placed: Placed[] = [];
    const offset = (s: number) => settled.slice(0, s).reduce((n, st) => n + st.questions.length, 0);
    settled.forEach((st, s) => {
      // Sujet connu (question rendue telle quelle par la génération), sinon un sujet libre de même
      // catégorie et barème, jamais un sujet que la génération a perdu : celui-là est relancé à part.
      const lost = new Set(missingByLot[s] ?? []);
      const free = batches[s].filter((x) => !lost.has(x));
      const take = (x: ExamQuestion) => {
        const known = slotOf.get(x);
        const j = known && free.includes(known) ? free.indexOf(known) : free.findIndex((f) => f.category === x.category && f.points === x.points);
        return j >= 0 ? free.splice(j, 1)[0] : null;
      };
      const order = [...st.questions.keys()].sort((a, b) => Number(slotOf.has(st.questions[b])) - Number(slotOf.has(st.questions[a])));
      for (const k of order) placed[k + offset(s)] = { s, k, slot: take(st.questions[k]) ?? free.shift() ?? batches[s][Math.min(k, batches[s].length - 1)] };
    });
    const flat = settled.flatMap((st) => st.questions);
    for (const pair of similarExercises(flat)) {
      const at = placed[pair.b];
      if (!rewrite.some((r) => r.s === at.s && r.k === at.k)) rewrite.push({ ...at, other: flat[pair.a] });
    }
  }
  /** Vérification d'un exercice de relance, comme celle des lots. */
  const checkExtra = async (extra: ExamQuestion[], label: string): Promise<{ questions: ExamQuestion[]; report: VerifyReport | null }> => {
    if (doVerify && light) {
      const v = await lightCheckExercises(extra, (m) => step(`${label} · ${m}`, 0));
      return { questions: v.questions, report: v.report as VerifyReport | null };
    }
    if (doVerify) {
      try {
        const v = await verifyAndHarden({ title: "", questions: extra }, regenerateExercise, 2, (m) => step(`${label} · ${m}`, 0), { dropUnfixed: true });
        verifyDropped += Math.max(0, extra.length - v.spec.questions.length);
        return { questions: v.spec.questions, report: v.report as VerifyReport | null };
      } catch (e) { reportDegraded("exam_verify", e); step(`${label}, vérif interrompue : ${(e as Error).message}`, 0); }
    }
    return { questions: extra, report: null };
  };
  const replaced: { s: number; k: number; fresh: { questions: ExamQuestion[]; report: VerifyReport | null } }[] = [];
  const stop = llmErrorCode(lastError);
  if ((redo.length || rewrite.length) && !(stop && HARD_STOP_CODES.has(stop))) {
    if (redo.length) step(`${redo.length} exercice(s) manquant(s) → nouvel essai`, 80);
    if (rewrite.length) step(`${rewrite.length} exercice(s) trop proche(s) d'un autre → réécriture`, 80);
    // Un exercice par appel, en parallèle : la relance vise la question qui manque, et une
    // réponse trop longue pour un lot tient seule.
    await Promise.all([
      ...chunk(redo, 1).map(async (lot, k) => {
        try {
          const extra = (await generateBatch(ctx, lot, { others: others(lot) })).filter(Boolean);
          if (!extra.length) return;
          settled.push(await checkExtra(extra, `Comblement ${k + 1}`));
        } catch (e) {
          lastError = e;
          step(`Comblement ${k + 1} échoué (${(e as Error).message.slice(0, 80)})`, 0);
        }
      }),
      ...rewrite.map(async (r, k) => {
        try {
          const slot: Slot = { ...r.slot, brief: `${r.slot.brief} DIFFÉRENT de l'exercice « ${r.other.concept} » du même examen : ni son objet, ni son montage, ni ses formules, ni ses grandeurs à calculer.` };
          const fresh = (await generateBatch(ctx, [slot], { others: others([r.slot]) })).filter(Boolean);
          if (!fresh.length) return;
          const rest = settled.flatMap((st, s) => st.questions.filter((_, kk) => !(s === r.s && kk === r.k)));
          // Toujours proche d'un autre : l'ancien reste, signalé plus bas.
          if (similarExercises([...rest, fresh[0]]).some((p) => p.b === rest.length)) return;
          const checked = await checkExtra(fresh, `Réécriture ${k + 1}`);
          if (checked.questions.length) replaced.push({ s: r.s, k: r.k, fresh: checked });
        } catch (e) {
          // Une réécriture ratée ne retire rien : l'ancien exercice reste, la cause d'un manque n'est pas celle-ci.
          step(`Réécriture ${k + 1} échouée (${(e as Error).message.slice(0, 80)})`, 0);
        }
      }),
    ]);
  }
  // Remplacements : l'ancien exercice sort de son lot (sa ligne du rapport avec lui), le nouveau s'ajoute
  // en fin d'examen avec son propre rapport, comme un comblement.
  for (const { s, k } of [...replaced].sort((x, y) => y.k - x.k)) {
    const st = settled[s];
    st.questions = st.questions.filter((_, kk) => kk !== k);
    if (st.report) {
      const row = st.report.results.find((x) => x.index === k);
      const results = st.report.results.filter((x) => x.index !== k).map((x) => (x.index > k ? { ...x, index: x.index - 1 } : x));
      const r = { ...st.report, results };
      if (row?.verified == null) r.unverified = Math.max(0, r.unverified - 1);
      else if (row.verified === 1) {
        if (r.ok > 0) r.ok--;
        else if (r.fixed > 0) r.fixed--;
        else if (r.regenerated > 0) r.regenerated--;
      }
      st.report = r;
    }
  }
  for (const { fresh } of replaced) settled.push(fresh);

  const c = getCourse(currentCourse());
  const allQuestions = settled.flatMap((s) => s.questions);
  // on n'échoue QUE si rien n'a abouti (tous les lots ont timeout/échoué). Sinon l'examen
  // sort à sa longueur réelle (partielle si besoin) ; le checkpoint permet de relancer le reste.
  if (!allQuestions.length)
    throw new Error("Aucune question générée (tous les lots ont échoué/timeout). Relance : la génération reprend du checkpoint.");
  const missing = qTotal - allQuestions.length;
  // Ressemblance restée après la réécriture (ou sans relance possible) : signalée dans le résultat.
  const similar = useArchitect ? [] : similarExercises(allQuestions).map((p) => ({ a: allQuestions[p.a].concept, b: allQuestions[p.b].concept }));
  if (similar.length) step(`⚠ Exercices proches l'un de l'autre : ${similar.map((x) => `« ${x.a} » et « ${x.b} »`).join(" ; ")}`, 90);
  if (missing > 0)
    step(`⚠ Examen livré PARTIEL : ${allQuestions.length}/${qTotal} questions (${missing} ignorée(s) après timeout/échec), relance pour compléter`, 90);
  const spec: ExamSpec = {
    title: `${c.examCode} ${c.examName} : ${examKindLabel(c)}`,
    // La durée du budget (annales, déclaration, sinon le cours) : celle que le prompt a annoncée.
    duration_min: examBudgetFor(currentCourse()).minutes,
    questions: allQuestions,
  };
  // fusion des rapports par lot (résultats ré-indexés sur l'ordre fusionné)
  let report: VerifyReport | undefined;
  if (doVerify) {
    const results: VerifyReport["results"] = [];
    let base = 0;
    let ok = 0, fixed = 0, regenerated = 0, removed = 0, unverified = 0;
    for (const s of settled) {
      if (s.report) {
        for (const r of s.report.results) results.push({ ...r, index: base + r.index });
        ok += s.report.ok; fixed += s.report.fixed; regenerated += s.report.regenerated;
        removed += s.report.removed; unverified += s.report.unverified;
      } else {
        for (let k = 0; k < s.questions.length; k++) results.push({ index: base + k, verdict: "unverified", verified: null });
        unverified += s.questions.length;
      }
      base += s.questions.length;
    }
    report = { results, ok, fixed, regenerated, removed, unverified, flagged: removed + unverified };
    step(light
      ? `Énoncés mis au point (${results.length} exercice(s))`
      : `Vérification terminée (${ok} ok, ${fixed} corrigés, ${regenerated} durcis, ${unverified} non-vérifiés)`, 88);
  }
  step("Compilation du PDF (LaTeX)…", 92);
  const counts = { produced: allQuestions.length, requested: qTotal, ...(missing > 0 ? { shortfallCause: generationShortfallCause(lastError, verifyDropped) } : {}) };
  const out = await persistExam(spec, report, counts);
  // journal d'audit adversarial de l'architecte (preuve B1) — à côté des artefacts de l'examen
  if (Object.keys(auditAll).length) {
    try { fs.writeFileSync(path.join(examsDir(), `exam-${out.id}.audit.json`), JSON.stringify(auditAll, null, 2)); } catch {}
  }
  // run COMPLET → checkpoint disque consommé ; run PARTIEL → on le GARDE (relance = reprend
  // les lots réussis, ne rebrûle que ceux qui ont timeout). Celui d'un job reste jusqu'à « done »
  // (scripts/run-job.ts) : tué avant, le job repris ne refait que le PDF (lib/job-delivery).
  if (missing <= 0) { try { fs.unlinkSync(CKPT()); } catch {} }
  if (out.texError) step(`⚠ Compilation LaTeX échouée → repli HTML lisible (${out.texError.slice(0, 180)})`, 97);
  step(`Terminé ✓ (${Math.round((Date.now() - t0) / 1000)}s)`, 100);
  return { ...out, ...counts, ...(similar.length ? { similar } : {}) };
}

/** Prompt pour le provider CLI (headless) : le brief complet + sortie JSON stricte. */
async function buildClaudeCodePrompt(ctx: Ctx): Promise<string> {
  return [
    await buildPrompt(ctx),
    ``,
    `--- SORTIE ATTENDUE ---`,
    `Réponds UNIQUEMENT avec un objet JSON valide conforme EXACTEMENT à ce schéma (statement_tex/solution_tex = LaTeX compilable).`,
    `N'écris aucun fichier, n'utilise aucun outil, n'ajoute aucune prose ni balise markdown autour : juste l'objet JSON.`,
    JSON.stringify(examSchema(), null, 2),
  ].join("\n");
}

/**
 * Questions d'un examen terminé, avec un état de vérification HONNÊTE
 * (invariant n° 2) : « proven » seulement si la réponse a été vérifiée par
 * une voie déterministe (exécution, comparaison numérique, sympy) ;
 * `verified = 1` posé après une simple relecture par le modèle — ou après
 * qu'il a corrigé son propre corrigé — n'est PAS une preuve.
 */
export type ExamQuestionView = {
  concept: string;
  statementHtml: string;
  solutionHtml: string | null;
  /** Absent pour un examen généré en mode light, ou tant que ce mode est actif : aucun libellé. */
  verification?: "proven" | "reviewed_by_model" | "not_verified";
};

export async function examQuestions(examId: number, limit: number): Promise<ExamQuestionView[]> {
  await q.ensureTable("exam_questions");
  let methodCol = "NULL";
  try {
    if ((await q.columns("exam_questions")).includes("verify_method")) methodCol = "verify_method";
  } catch {}
  const rows = await q.all<{ concept: string; statement_html: string; solution_html: string | null; verified: number | null; method: string | null }>(
    `SELECT concept, statement_html, solution_html, verified, ${methodCol} method FROM exam_questions WHERE exam_id = ? ORDER BY id LIMIT ?`,
    examId, limit,
  );
  return rows.map((r) => ({
    concept: r.concept,
    statementHtml: r.statement_html,
    solutionHtml: r.solution_html,
    ...(verifyLabelsHidden(r.method) ? {} : { verification: Number(r.verified) !== 1 ? "not_verified" as const : r.method === "deterministic" ? "proven" as const : "reviewed_by_model" as const }),
  }));
}
