import { EMPTY_FALLS, whatFalls, type WhatFalls } from "@/lib/what-falls";
import { timesFallen } from "@/lib/next-up";
import { q, nowStr, nowPlusDays } from "@/db/q";
import { completeText, extractJson } from "@/lib/llm";
import type { LlmModel } from "@/lib/llm/types";
import type { JobStepInfo } from "@/lib/i18n/job-text";
import { profile } from "@/lib/course-profile";
import { ensureIndexSchema, indexExamExercises } from "@/lib/exam-index";
import { createWeakness, ensureSchema as ensureWeaknessSchema } from "@/lib/weaknesses";
import { rebuildCoursePlan, getPlanChapters, ensurePlanSchema, type PlanChapter } from "@/lib/course-plan";
import { detectExamDna } from "@/lib/exam-dna";
import { courseOrderKey } from "@/lib/course-order";
import { liveSourceHref } from "@/lib/deeplink";
import { currentCourse } from "@/db/client";
import { DATA_RULE, dataBlock, sanitizeCorpus } from "@/lib/prompt-safety";
import { COURSE_MATTER_RULE } from "@/lib/course-grounding";
import { courseLanguageName, currentExamGenre, readStoredProfile } from "@/lib/exam-format";
import { courseMatter, excludedSourceIds, readableTitle } from "@/lib/source-scope";
import { UNSEEN_WEIGHT_MIN, annaleKind, annaleTopicWeights, balanceWeights, exerciseMark, exerciseName, exerciseShares, fairBudgets, fairSamples, splitExercises, type AnnaleForWeights, type AnnaleKind } from "@/lib/annale-exercises";
import { isSolutionName, pickEnonces } from "@/lib/exam-names";
import { isExerciseSheet, isPastExamFiledAsSheet } from "@/lib/method/exercises";
import { corpusOrderBy } from "@/lib/corpus-order";
import { checkedSupports, citedKeys, isExamEvidence, keptNote, labelOverlap, readSupports, shortList, signaledBy, successionNote, successions, supportKind, supportMarksRule, uncertainNote, uncoveredKeys, uncoveredNote, uncoveredSupports, vanishedNotions, type CitedNotion, type ReadKind, type ShownSupport, type Succession, type SupportDoc, type UncoveredTheme } from "@/lib/program-supports";

export type { UncoveredTheme };

export { courseOrderKey };

/**
 * « Programme & Maîtrise ». PAR COURS, 100 % additif.
 *
 *  - `topics`  : taxonomie typée + pondérée des exercices de la matière (dérivée des VRAIS
 *                finals via le LLM + vision, complétée par les séries / le plan du cours).
 *  - `mastery` : ta maîtrise par type (score lissé 0-10) + répétition espacée (courbe de l'oubli).
 *
 * ⚠️ RÈGLE D'OR cs-202 : ces deux tables sont créées EN LAZY (CREATE TABLE IF NOT EXISTS,
 * jamais au chargement du module) dans la DB du cours COURANT. Le prompt de génération et le
 * rendu LaTeX de cs-202 ne sont pas touchés ; `data/cortex.db` committée reste byte-identique
 * tant que la fonctionnalité n'est pas utilisée+committée (la démo tourne sur un cours isolé).
 * On réutilise la MÊME mécanique SM-2 que `schedule.ts` (interval × ease), ici clé par TYPE.
 */

export type Topic = {
  id: number;
  label: string;
  method: string | null;
  exoType: string | null; // format réel de l'exo
  trap: string | null; // piège typique
  category: string | null;
  archetype: string | null;
  examWeight: number; // part d'emphase à l'examen (%)
  examCount: number; // nb d'occurrences repérées dans les past-exams
  source: string | null; // 'final' | 'serie' | 'cours'
  description: string | null;
  chapterId: number | null; // chapitre du plan de cours où la notion est traitée (null = non rattaché)
};

/** Une occurrence RÉELLE d'une notion dans un final (pour l'accordéon : toutes visibles au dépli). */
export type Occurrence = {
  examId: number;
  examTitle: string | null;
  examYear: number | null;
  examPage: number | null;
  examHref: string | null;
  courseHref: string | null;
  points: number | null;
  statement: string | null;
};

export type MasteryRow = {
  topicId: number;
  score: number | null; // lissé 0-10 (null = jamais fait)
  attempts: number;
  lastScore: number | null;
  lastDoneAt: string | null;
  dueAt: string | null;
  ease: number;
  intervalDays: number;
};

export type TopicView = Topic & {
  mastery: number | null;
  attempts: number;
  lastScore: number | null;
  lastDoneAt: string | null;
  lastExamId: number | null; // dernier exo généré pour ce type (reprise du panneau de score au reload)
  dueAt: string | null;
  status: "never" | "due" | "ok"; // jamais vu / à revoir / à jour
  // ── Enrichissement depuis l'index exo-par-exo (exam_exercises). Absent (null/0) tant
  // qu'aucune Ré-analyse « index-based » n'a lié les exos au topic (topic_id). Aucune valeur inventée.
  pointsSum?: number | null; // somme des VRAIS barèmes des exos du topic (null si aucun barème imprimé)
  occurrences?: number; // nb d'exos indexés rattachés
  /** Épreuves (hors blancs) où la notion tombe, et celles de mon prof (lib/what-falls) ; null : index sans épreuves / prof inconnu. */
  examsFallen?: number | null;
  myExamsFallen?: number | null;
  examHref?: string | null; // deep-link PDF du final à la bonne page (occurrence la plus récente)
  examYear?: number | null; // année de cette occurrence représentative
  examPage?: number | null; // page de cette occurrence représentative
  courseHref?: string | null; // deep-link vers le passage de cours associé
  courseOrder?: number | null; // clé d'ordre « où la notion est traitée » (dérivée de course_href)
  // ── complétude accordéon : chapitre rattaché + TOUTES les occurrences (chaque final + page) ──
  chapterId?: number | null; // chapitre du plan de cours (topics.plan_chapter_id)
  occurrences_all?: Occurrence[]; // toutes les occurrences réelles (dépli d'une notion)
};

export const MASTERY_THRESHOLD = 7; // « maîtrisé » à partir de 7/10

export async function ensureProgramSchema(): Promise<void> {
  await q.ensureTable("topics");
  // blueprint approfondi : type d'exo (format réel) + piège type, ajoutés au fil de l'eau.
  await q.ensureColumns("topics", ["exo_type", "trap", "supports"]);
  await q.ensureTable("mastery");
  await q.ensureTable("program_supports");
}

// ---------------- Analyseur de blueprint ----------------

/** Genre de l'examen préparé pour les poids des notions (`currentExamGenre`) ; un final sans déclaration ni annale. */
const preparedGenre = async (): Promise<AnnaleKind> => (await currentExamGenre()) ?? "final";

/** Texte du corpus regroupé par usage pour l'analyse (past-exams = vérité terrain des poids). */
async function gatherForBlueprint() {
  // Sources hors programme et archives d'organisation (thèmes des posters) : aucune notion n'en vient
  // (HUM-285, 13/11) ; leurs notions déjà extraites disparaissent à la re-préparation (UPSERT + purge).
  const excluded = await excludedSourceIds();
  /**
   * Annales lues ÉPREUVE PAR ÉPREUVE, EXERCICE PAR EXERCICE (lib/annale-exercises) : avant, 16 000
   * caractères remplis dans l'ordre des sources, corrigés compris, et un long corrigé passé avant
   * son énoncé cachait la fin de l'épreuve et les épreuves suivantes (23/12/2026 : notion du 4e
   * exercice d'un final, 25 points sur 100, à 4 % « vue 0 fois »). Les énoncés d'abord, chacun à
   * part égale, chaque exercice sous son repère ; les corrigés n'ont que le budget restant.
   */
  const annales = async (cap: number): Promise<{ text: string; weights: AnnaleForWeights[]; prepared: AnnaleKind; keys: Map<string, string> }> => {
    type Row = { sid: number; type: string; path: string; title: string; year: number | string | null; text: string };
    let rows: Row[] = [];
    try {
      // « AS » partout : sous Postgres, `year` sans AS est une erreur de syntaxe (alias réservé).
      rows = (await q.all<Row>(
        `SELECT s.id AS sid, s.type AS type, s.path AS path, s.title AS title, s.year AS year, i.text AS text
           FROM items i JOIN sources s ON s.id = i.source_id
          WHERE s.type IN ('final','midterm') ORDER BY ${await corpusOrderBy({ sources: "s", items: "i" })}`,
      )).filter((r) => !excluded.has(Number(r.sid)));
    } catch (e) {
      console.error("[program] annales illisibles pour la carte d'examen :", (e as Error).message);
    }
    const bySource = new Map<number, { sid: number; kind: AnnaleKind; path: string; title: string; year: number | null; text: string }>();
    for (const r of rows) {
      const cur = bySource.get(Number(r.sid));
      if (cur) cur.text += `\n${r.text}`;
      else bySource.set(Number(r.sid), { sid: Number(r.sid), kind: annaleKind(r.type), path: r.path, title: r.title, year: r.year == null ? null : Number(r.year), text: r.text });
    }
    const all = [...bySource.values()].filter((x) => x.text.trim());
    // Genre préparé : LA règle de lib/exam-format (déclaré, sinon un final dès que le cours en a).
    const prepared = await preparedGenre();
    // Énoncés : tout ce qui n'est pas un corrigé, plus le corrigé d'une épreuve qui n'a que lui
    // (pickEnonces) ; deux épreuves de même année (« Final 2025 », « rattrapage ») restent deux.
    const picked = new Set(pickEnonces(all));
    const isSolution = (x: { path: string; title: string }) => isSolutionName(x.path) || isSolutionName(x.title);
    const statements = all.filter((x) => !isSolution(x) || picked.has(x)).sort((x, y) =>
      Number(y.kind === prepared) - Number(x.kind === prepared) || (y.year ?? 0) - (x.year ?? 0) || x.sid - y.sid);
    const solutions = all.filter((x) => !statements.includes(x));
    const split = statements.map((x) => splitExercises(x.text));
    // Au moins ~700 caractères par exercice (en-tête, notion, données), jusqu'à 32 000 en tout.
    const budget = Math.min(32_000, Math.max(cap, 700 * split.reduce((n, e) => n + Math.max(1, e.length), 0)));
    const heads = statements.map((x) => `— (${readableTitle(x.title)} · ${x.kind === "final" ? "final" : "partiel"}${x.year ? `, ${x.year}` : ""}) —`);
    const marks = split.map((exos, k) => (exos.length ? exos : [{ points: null }]).map((e, j) => `[${exerciseMark(k + 1, j + 1)}${e.points ? ` · ${e.points} pts` : ""}] `));
    const overhead = heads.reduce((n, h) => n + h.length + 3, 0) + marks.flat().reduce((n, m) => n + m.length + 1, 0);
    const parts = fairBudgets(statements.map((x) => x.text.length), budget - overhead);
    const weights: AnnaleForWeights[] = [];
    const blocks: string[] = [];
    // Repère montré (« A2-E3 ») → preuve stable d'une préparation à l'autre (source et rang de l'exercice) :
    // l'ordre des épreuves dans le prompt change quand une annale arrive, pas leur source.
    const keys = new Map<string, string>();
    statements.forEach((x, k) => {
      // Aucun en-tête d'exercice reconnu : l'épreuve entière, échantillonnée sur toute sa longueur.
      const texts = split[k].length ? split[k].map((e) => e.text) : [x.text];
      texts.forEach((_, j) => keys.set(exerciseMark(k + 1, j + 1), `annale:${x.sid}#${j + 1}`));
      const bodies = fairSamples(texts, parts[k]);
      weights.push({ id: `A${k + 1}`, kind: x.kind, title: readableTitle(x.title), exercises: texts.map((_, j) => ({ id: exerciseMark(k + 1, j + 1), points: split[k][j]?.points ?? null })) });
      blocks.push(`${heads[k]}\n${bodies.map((b, j) => `${marks[k][j]}${b}`).join("\n")}`);
    });
    let out = blocks.join("\n\n");
    // Les corrigés n'ont que ce qui reste : ils redisent les exercices déjà lus.
    const left = budget - out.length;
    if (solutions.length && left >= 1000) {
      const solHeads = solutions.map((x) => `— (${readableTitle(x.title)} · corrigé) —`);
      const bodies = fairSamples(solutions.map((x) => x.text), left - solHeads.reduce((n, h) => n + h.length + 3, 0));
      out += solutions.map((_, k) => `\n\n${solHeads[k]}\n${bodies[k]}`).join("");
    }
    return { text: out.trim(), weights, prepared, keys };
  };
  const exams = await annales(16000);
  const finals = exams.text;
  // Sans annale, le budget des annales revient aux supports du cours : c'est d'eux que viennent
  // les notions, et chacun doit être lu au-delà de son début (16 000 : ~1 600 car. par séance).
  const program = await programSupports(excluded, finals ? PLAN_BUDGET_WITH_ANNALES : 36000);
  return {
    finals,
    annales: exams,
    series: program.series,
    plan: program.plan,
    supports: program.shown.filter((s) => s.kind === "chapter").map((s) => s.title),
    shown: program.shown,
  };
}

/**
 * Séries et supports du cours LUS EN ENTIER (lib/program-supports) : chaque énoncé ou chapitre à part
 * égale, titre et repère toujours présents, corrigés sur le reste. Avant, max(300, budget/n) par
 * source PUIS arrêt au budget : au-delà d'une vingtaine de sources (corrigés comptés), les dernières
 * séries n'étaient jamais lues (23/12/2026 : EDP de la dernière série, sans notion). Part égale plutôt
 * qu'ordre de lecture : banc HUM-285 du 28/10, les premiers supports ingérés (un seul enseignant)
 * faisaient toutes les notions. Lu par l'analyse résumée ET par le regroupement de l'index.
 */
/**
 * Part du plan du cours quand les annales occupent déjà le prompt (analyse résumée) ou qu'elles ont
 * fait la carte (regroupement de l'index, qui a aussi ses libellés à lire) : les séries ont 6 000.
 */
const PLAN_BUDGET_WITH_ANNALES = 4000;

/** Un document de programme d'après son nom (syllabus, plan, descriptif du cours) : rangé en note, il reste contrôlé. */
const PROGRAMME_DOC = /syllabus|\bplan\b|scope|programme|\bprogram\b|outline|descriptif|course.?description/i;

async function programSupports(excluded: Set<number>, planBudget: number): Promise<{ series: string; plan: string; shown: ShownSupport[] }> {
  const supportsOf = async (types: string[], kind: ReadKind, cap: number) => {
    const ph = types.map(() => "?").join(",");
    let rows: { sid: number; type: string; text: string; title: string; path: string }[] = [];
    try {
      rows = await q.all<{ sid: number; type: string; text: string; title: string; path: string }>(
        `SELECT s.id AS sid, s.type AS type, i.text AS text, s.title AS title, s.path AS path FROM items i JOIN sources s ON s.id = i.source_id
           WHERE s.type IN (${ph}) ORDER BY s.recency_weight DESC, ${await corpusOrderBy({ sources: "s", items: "i" })}`,
        ...types
      );
      // Ni une source exclue, ni une page qui présente le cours (enseignants, grille d'évaluation).
      rows = rows.filter((r) => !excluded.has(Number(r.sid))).map((r) => ({ ...r, text: courseMatter(r.text) })).filter((r) => r.text);
    } catch (e) {
      console.error("[program] supports illisibles pour la carte d'examen :", (e as Error).message);
    }
    const bySource = new Map<number, SupportDoc & { doc: { type: string; title: string; path: string } }>();
    for (const r of rows) {
      const cur = bySource.get(Number(r.sid));
      if (cur) cur.text += `\n${r.text}`;
      else bySource.set(Number(r.sid), { sid: Number(r.sid), title: readableTitle(r.title), text: r.text, solution: isSolutionName(r.path) || isSolutionName(r.title), doc: { type: r.type, title: r.title, path: r.path } });
    }
    // Une annale rangée en série n'est pas un thème du programme (même règle que les séries déclarées faites).
    // Documents d'appui, lus mais jamais un thème à couvrir : une note (celles de l'étudiant : « À revoir
    // avant examen », un dépouillement des annales) n'est pas un chapitre du cours, sauf un document de
    // programme rangé en note (syllabus, plan du cours : lib/classify-file) ; un document fourre-tout qui
    // n'est pas une feuille d'exercices (lib/method/exercises) n'est pas une série.
    const docs = [...bySource.values()]
      .filter((d) => kind !== "series" || !isPastExamFiledAsSheet(d.doc, d.text))
      .map((d) => ({ ...d, unchecked: kind === "series" ? !isExerciseSheet(d.doc, d.text) : d.doc.type === "note" && !PROGRAMME_DOC.test(`${d.doc.title} ${d.doc.path.split("/").pop() ?? ""}`) }));
    return readSupports(docs, kind, cap);
  };
  const plan = await supportsOf(["note", "course_pdf", "course"], "chapter", planBudget);
  const series = await supportsOf(["serie", "exercise"], "series", 6000);
  return { series: series.text, plan: plan.text, shown: [...series.shown, ...plan.shown] };
}

// Objet enveloppe (pas un tableau nu) → compatible avec extractJson (qui isole {…}).
const TOPIC_SCHEMA = {
  type: "object",
  properties: {
    topics: {
      type: "array",
      items: {
        type: "object",
        properties: {
          label: { type: "string" },
          method: { type: "string" },
          exo_type: { type: "string", description: "Le FORMAT/la forme réelle de l'exo tel qu'il tombe (ex. « remplir une échelle TCP », « tableau de comptage d'accès », « vrai/faux à justifier », « écrire une fonction C », « tracer un arbre de processus »)." },
          trap: { type: "string", description: "Le PIÈGE typique de ce type d'exo dans les vrais examens (l'idée fausse qu'il punit), en une phrase." },
          category: { type: "string" },
          archetype: { type: "string" },
          exam_weight: { type: "number" },
          exam_count: { type: "integer" },
          exercises: { type: "array", items: { type: "string" }, description: "Les repères des exercices d'annale de ce type, copiés tels quels (ex. « A1-E4 ») ; [] s'il n'est pas tombé." },
          supports: { type: "array", items: { type: "string" }, description: "Les repères des séries et des supports du cours où ce type est travaillé ou enseigné, copiés tels quels (ex. « S14 », « P7 »)." },
          source: { type: "string" },
          description: { type: "string" },
        },
        required: ["label", "method", "category", "exam_weight", "source"],
        additionalProperties: false,
      },
    },
  },
  required: ["topics"],
  additionalProperties: false,
} as const;

type RawTopic = {
  label: string; method?: string; category?: string; archetype?: string;
  exam_weight?: number; exam_count?: number; source?: string; description?: string;
  exo_type?: string; trap?: string; exercises?: unknown; supports?: unknown;
};

/**
 * Nombre de notions visé sans annale : à peu près une par support, entre 8 et 16. Banc HUM-285 du
 * 13/11 : à deux ou trois par support (24 à 32 notions fines), chaque question visait un détail que
 * les diapositives ne développent pas, le concepteur le complétait hors du cours, 30 questions
 * étaient rejetées hors cours et l'examen s'arrêtait à 9 sur 20 (12 notions larges : 14 sur 20).
 */
export function notionTarget(supports: number): string {
  const lo = Math.min(14, Math.max(8, supports));
  return `${lo} à ${Math.min(16, lo + 3)}`;
}

export type AnalyzeResult = {
  count: number;
  topics: TopicView[];
  /** Séries et chapitres montrés au modèle qu'aucune notion ne cite (contrôle sans modèle). */
  uncovered: UncoveredTheme[];
} & PreparationSignals;

/**
 * Ce qu'une préparation doit dire à l'étudiant dans l'étape finale de son job (preparationDone), en plus
 * des thèmes non couverts : sans cela, ces étapes intermédiaires étaient écrasées par la suivante.
 */
export type PreparationSignals = {
  /** Notions de la préparation précédente que le modèle n'a pas rendues, gardées (vanishedNotions). */
  kept: string[];
  /** Épreuves lues d'un bloc (aucun exercice reconnu) : leur part ne va à aucune notion. */
  unsplit: string[];
  /** Exercices d'annale qu'aucune notion ne cite (« Final 2024 #3 ») : leur part revient aux autres. */
  uncited: string[];
};

/** Les citations rangées d'une notion (`topics.supports`), [] si illisibles. */
function storedKeys(raw: string | null | undefined): string[] {
  try { return raw ? (JSON.parse(raw) as unknown[]).map(String) : []; } catch { return []; }
}

/** Une notion de la préparation précédente que celle-ci ne rend plus sous le même libellé. */
type PreviousNotion = { id: number; label: string; supports: string[]; evidence: string[]; worked: boolean };

/** Ce que la préparation a fait des notions qu'elle ne rend plus : gardées (dont les incertaines), reprises sous un autre nom. */
type Settled = { kept: CitedNotion[]; moved: Succession[]; uncertain: Succession[] };

type MasteryCols = { score: number | string | null; attempts: number | string; last_score: number | string | null; last_done_at: string | null; due_at: string | null; ease: number | string; interval_days: number | string; last_exam_id: number | string | null };

/**
 * La maîtrise d'une notion qui en reprend d'autres : tentatives additionnées, score moyen pondéré par les tentatives,
 * échéance, facilité et dernier score de la plus récente. Deux copies identiques (une notion découpée puis réunie
 * de nouveau) ne comptent qu'une fois : l'aller-retour entre deux découpages ne gonfle pas l'historique. Pur.
 */
function mergedMastery(rows: MasteryCols[]): MasteryCols | null {
  const seen = new Set<string>();
  const distinct = rows.filter((r) => {
    const key = JSON.stringify([Number(r.attempts), r.score == null ? null : Number(r.score), r.last_score == null ? null : Number(r.last_score), r.last_done_at]);
    return seen.has(key) ? false : (seen.add(key), true);
  });
  if (!distinct.length) return null;
  if (distinct.length === 1) return distinct[0];
  const latest = [...distinct].sort((a, b) => String(b.last_done_at ?? "").localeCompare(String(a.last_done_at ?? "")))[0];
  const attempts = distinct.reduce((n, r) => n + Number(r.attempts || 0), 0);
  const scored = distinct.filter((r) => r.score != null);
  const w = scored.reduce((n, r) => n + Math.max(1, Number(r.attempts || 0)), 0);
  const score = scored.length ? Math.round((scored.reduce((n, r) => n + Number(r.score) * Math.max(1, Number(r.attempts || 0)), 0) / w) * 10) / 10 : null;
  return { ...latest, attempts, score, last_exam_id: latest.last_exam_id ?? distinct.find((r) => r.last_exam_id != null)?.last_exam_id ?? null };
}

/** Vrai si la table a la colonne (une table absente n'en a aucune) : rien d'autre à lire dans une transaction Postgres. */
const hasCol = async (table: string, col: string) => (await q.columns(table)).includes(col);

/**
 * L'historique de l'étudiant passe des notions reprises (`moves` : ancienne → nouvelles) aux nouvelles : maîtrise
 * (statut, tentatives, score, échéance de révision), faiblesses et retours (par libellé), exercices d'annale
 * rattachés et chapitre du plan ; puis l'ancienne disparaît. Une notion découpée donne son historique à chaque
 * morceau ; les faiblesses, retours et exercices vont au morceau le plus proche. Dans la transaction de l'appelant.
 */
async function inheritHistory(moves: { from: { id: number; label: string }; to: { id: number; label: string }[] }[]): Promise<void> {
  if (!moves.length) return;
  const cols = `score, attempts, last_score, last_done_at, due_at, ease, interval_days, last_exam_id`;
  const mastery = async (id: number) => q.get<MasteryCols>(`SELECT ${cols} FROM mastery WHERE topic_id = ?`, id);
  const sources = new Map<number, MasteryCols[]>();
  for (const m of moves) {
    const row = await mastery(m.from.id);
    if (row) for (const t of m.to) sources.set(t.id, [...(sources.get(t.id) ?? []), row]);
  }
  for (const [id, rows] of sources) {
    const own = await mastery(id);
    const r = mergedMastery(own ? [own, ...rows] : rows);
    if (!r) continue;
    await q.run(
      `INSERT INTO mastery (topic_id, ${cols}) VALUES (?,?,?,?,?,?,?,?,?)
         ON CONFLICT(topic_id) DO UPDATE SET score=excluded.score, attempts=excluded.attempts, last_score=excluded.last_score,
           last_done_at=excluded.last_done_at, due_at=excluded.due_at, ease=excluded.ease, interval_days=excluded.interval_days,
           last_exam_id=excluded.last_exam_id`,
      id, r.score, r.attempts, r.last_score, r.last_done_at, r.due_at, r.ease, r.interval_days, r.last_exam_id,
    );
  }
  const weaknesses = await hasCol("weaknesses", "topic");
  const feedback = await hasCol("feedback", "topic");
  const exercises = await hasCol("exam_exercises", "topic_id");
  const chapters = await hasCol("topics", "plan_chapter_id");
  for (const { from, to } of moves) {
    const main = to[0];
    if (weaknesses) await q.run(`UPDATE weaknesses SET topic = ? WHERE lower(topic) = lower(?)`, main.label, from.label);
    if (feedback) await q.run(`UPDATE feedback SET topic = ? WHERE lower(topic) = lower(?)`, main.label, from.label);
    if (exercises) await q.run(`UPDATE exam_exercises SET topic_id = ? WHERE topic_id = ?`, main.id, from.id);
    if (chapters) await q.run(`UPDATE topics SET plan_chapter_id = (SELECT o.plan_chapter_id FROM topics o WHERE o.id = ?) WHERE id = ? AND plan_chapter_id IS NULL`, from.id, main.id);
    await q.run(`DELETE FROM mastery WHERE topic_id = ?`, from.id);
    await q.run(`DELETE FROM topics WHERE id = ?`, from.id);
  }
}

/**
 * La preuve d'un exercice indexé : sa page dans l'épreuve (stable d'une indexation à l'autre, l'id ne l'est pas) ;
 * "" sans page connue (toute l'épreuve ne serait qu'une preuve). Une page partagée par plusieurs notions ne prouve
 * rien (`ambiguousPages`).
 */
const pageKey = (e: { exam_title: string | null; exam_page: number | string | null }) => (e.exam_page == null || e.exam_page === "" ? "" : `page:${e.exam_title ?? ""}#${e.exam_page}`);

/** Les pages qui portent des exercices de plusieurs notions (`owners` : notion → ses pages). */
function ambiguousPages(owners: Iterable<Iterable<string>>): Set<string> {
  const seen = new Map<string, number>();
  for (const keys of owners) for (const k of new Set(keys)) seen.set(k, (seen.get(k) ?? 0) + 1);
  return new Set([...seen].filter(([k, n]) => k.startsWith("page:") && n > 1).map(([k]) => k));
}

type FreshNotion = { id: number; label: string; keys: string[]; anchored: boolean };
type Remaining = { p: PreviousNotion; s: Succession };

/**
 * Les notions de la préparation précédente que celle-ci ne rend plus sous le même libellé (`previous`), face aux
 * notions qu'elle vient d'écrire (`fresh`, ids en base, `anchored` : libellé déjà là avant) : celles que leurs
 * PREUVES rattachent sûrement à des nouvelles (`successions` : renommée, découpée, réunie) leur passent leur
 * historique et disparaissent. `live` : les preuves de ce corpus (un support retiré, une annale retirée ne
 * prouvent plus rien). `grouped` : ancienne → nouvelle que le modèle a dit la même dans cette passe (chemin index :
 * le libellé brut de l'ancienne est un membre du type nouveau). Rend les reprises et les autres, avec leur rapprochement (incertain ou aucun). Dans la
 * transaction de l'appelant.
 */
async function takeOver(previous: PreviousNotion[], fresh: FreshNotion[], live: (k: string) => boolean, grouped: Map<string, string> = new Map()): Promise<{ moved: Succession[]; rest: Remaining[] }> {
  const succ = successions(previous.map((p) => ({ label: p.label, keys: p.evidence.filter(live) })), fresh)
    .map((s) => (grouped.has(s.label) ? { label: s.label, to: [grouped.get(s.label)!], sure: true } : s));
  const byLabel = new Map(fresh.map((f) => [f.label, f]));
  const moves: { from: PreviousNotion; to: { id: number; label: string }[] }[] = [];
  const moved: Succession[] = [];
  const rest: Remaining[] = [];
  previous.forEach((p, k) => {
    const s = succ[k];
    const to = s.to.map((l) => byLabel.get(l)).filter((f): f is FreshNotion => !!f);
    if (s.sure && to.length) {
      moves.push({ from: p, to });
      moved.push(s);
    } else rest.push({ p, s });
  });
  await inheritHistory(moves);
  return { moved, rest };
}

/** Une notion précédente gardée : jamais tombée cette fois, poids plancher, ses supports et preuves encore là. */
async function keepFloor(p: PreviousNotion, live: (k: string) => boolean): Promise<CitedNotion> {
  const supports = [...new Set(p.supports)].filter(live);
  const evidence = [...supports, ...[...new Set(p.evidence)].filter((k) => isExamEvidence(k) && live(k))];
  await q.run(
    `UPDATE topics SET exam_count = 0, exam_weight = ?, source = CASE WHEN source = 'final' THEN 'cours' ELSE source END, supports = ? WHERE id = ?`,
    UNSEEN_WEIGHT_MIN, evidence.length ? JSON.stringify(evidence) : null, p.id,
  );
  return { label: p.label, supports };
}

async function dropNotion(id: number): Promise<void> {
  await q.run(`DELETE FROM mastery WHERE topic_id = ?`, id);
  await q.run(`DELETE FROM topics WHERE id = ?`, id);
}

/**
 * Les notions précédentes qu'aucune nouvelle ne reprend sûrement (`rest` de takeOver) :
 *  - un de leurs supports est signalé sans notion (`cited` : citations de cette passe) : le thème est dit, elle
 *    part, sauf si l'étudiant l'a travaillée ;
 *  - rapprochement incertain, départ silencieux (`vanishedNotions`, #172 : supports toujours montrés, rien de
 *    signalé) ou travaillée : gardée (keepFloor), et l'étape le dit ;
 *  - sinon elle part.
 * `shown` : tous les supports montrés. Dans la transaction de l'appelant.
 */
async function settleRest(rest: Remaining[], freshLabels: string[], shown: ShownSupport[], cited: string[], live: (k: string) => boolean): Promise<{ kept: CitedNotion[]; uncertain: Succession[] }> {
  const shownKeys = new Set(shown.map((s) => s.key));
  const signaled = uncoveredKeys(checkedSupports(shown), cited);
  const silent = new Set(vanishedNotions(rest.map(({ p }) => ({ label: p.label, supports: p.supports })), freshLabels, shownKeys, signaled).map((x) => x.label));
  const kept: CitedNotion[] = [];
  const uncertain: Succession[] = [];
  for (const { p, s } of rest) {
    const quiet = !signaledBy(p.supports.filter((k) => shownKeys.has(k)), signaled);
    if (!(p.worked || (quiet && (s.to.length > 0 || silent.has(p.label))))) {
      await dropNotion(p.id);
      continue;
    }
    if (s.to.length) uncertain.push(s);
    kept.push(await keepFloor(p, live));
  }
  return { kept, uncertain };
}

/** Ce que l'étape de la préparation dit des notions précédentes : reprises, gardées, rapprochements incertains. */
const settledNote = (s: Settled) => `${successionNote(s.moved)}${keptNote(s.kept.map((k) => k.label))}${uncertainNote(s.uncertain)}`;

/**
 * Classe chaque exercice des vrais finals en un TYPE/MÉTHODE et en compte la fréquence → un
 * profil d'examen pondéré, complété par les séries et le plan du cours. Une passe LLM (+ vision
 * sur les vrais finals si le cours a des images-étalon). Persiste dans `topics` (UPSERT par label
 * → la maîtrise déjà accumulée est préservée).
 */
/**
 * Pourquoi le corpus est vide, dit à l'étudiant (banc du 04/11, synth-scan : « ingère d'abord le cours
 * avec npm run ingest » pour un PDF scanné déposé). Des supports sans aucun texte lu sont, dans les
 * faits, des scans ou des images : la lecture des scans n'est pas prise en charge.
 */
async function emptyCorpusReason(): Promise<string> {
  const unread = await q.all<{ title: string }>(
    `SELECT s.title FROM sources s WHERE NOT EXISTS (SELECT 1 FROM items i WHERE i.source_id = s.id AND length(i.text) > 3) ORDER BY ${await corpusOrderBy({ sources: "s" })} LIMIT 5`,
  ).catch(() => []);
  if (unread.length) {
    return `Aucun texte lisible dans les supports du cours (${unread.map((u) => u.title).join(", ")}) : ce sont sans doute des PDF scannés ou des images, que Cortex ne sait pas encore lire. Dépose une version avec du texte (PDF exporté depuis le logiciel, DOCX, notes), puis relance la préparation.`;
  }
  return "Aucun support dans ce cours : dépose les supports (cours, séries, annales), puis relance la préparation.";
}

/**
 * Origine d'une notion : « final » dès qu'un exercice d'annale lui est rattaché ; une notion que le
 * modèle dit tombée sans en citer aucun redevient « cours » quand les poids sont calculés.
 */
function topicSource(declared: string | undefined, computed: { count: number } | undefined): string {
  if (!computed) return declared ?? "final";
  if (computed.count > 0) return "final";
  return !declared || declared === "final" ? "cours" : declared;
}

export async function analyzeBlueprint(opts: { onStep?: (m: string, p: number) => void } = {}): Promise<AnalyzeResult> {
  await ensureProgramSchema();
  const step = opts.onStep ?? (() => {});
  step("Lecture du corpus (finals + séries + plan du cours)…", 10);
  const corpus = await gatherForBlueprint();
  if (!corpus.finals && !corpus.series && !corpus.plan) throw new Error(await emptyCorpusReason());

  const p = profile();
  // Les archétypes du cours = la liste des types que le GÉNÉRATEUR sait produire. On demande au LLM
  // de rattacher chaque type repéré à l'un d'eux (champ `archetype`) → la boucle d'entraînement
  // pourra régénérer un exo NEUF du bon type.
  const archetypeList = p.archetypes
    .map((a) => `  - id="${a.id}" · ${a.category} · ${a.concept} (mots-clés : ${a.topics.join(", ")})`)
    .join("\n");
  // Vision : si le cours a des images-étalon (vrais finals rendus), le LLM les REGARDE.
  const vision = p.visionBlock?.() ?? "";
  // Libellés dans la langue du cours : « SHS Conceptual Link (D1) » dans un cours en français (HUM-285).
  const lang = await courseLanguageName();

  const prompt = [
    p.qaIntro(),
    `Tu dresses la CARTE D'EXAMEN de la matière : la taxonomie TYPÉE des exercices qui tombent, avec leur POIDS (emphase) à l'examen, dérivée des VRAIS finals — pas inventée.`,
    ``,
    vision ? vision : ``,
    vision ? `` : ``,
    DATA_RULE,
    ``,
    dataBlock(`EXERCICES DES VRAIS FINALS / MIDTERMS (vérité terrain pour les POIDS)`, [
      { src: "annales", text: corpus.finals || "(aucun final ingéré — déduis alors les types du plan + des séries, poids estimés)" },
    ]),
    ``,
    dataBlock(`SÉRIES D'EXERCICES (types au programme, même s'ils ne sont pas encore tombés)`, [
      { src: "séries", text: corpus.series || "(aucune série)" },
    ]),
    ``,
    dataBlock(`PLAN / SCOPE DU COURS (notes du staff)`, [{ src: "plan", text: corpus.plan || "(aucun plan)" }]),
    ``,
    `═══ TYPES QUE LE GÉNÉRATEUR SAIT PRODUIRE (rattache chaque type à l'un d'eux via "archetype", ou "" si aucun) ═══`,
    archetypeList,
    ``,
    `═══ TA TÂCHE ═══`,
    ...(corpus.annales.weights.length ? [`Dans les annales, chaque exercice commence par son repère entre crochets : [A1-E4 · 25 pts] = épreuve A1, exercice 4, barème lu dans l'énoncé.`] : []),
    ...(corpus.shown.length ? [supportMarksRule(corpus.shown)] : []),
    `1) Classe CHAQUE exercice des past-exams en un TYPE/MÉTHODE précis (ex. « intégrale double — Fubini / changement de variable », « plus court chemin — Dijkstra / Bellman-Ford », « programmation dynamique — récurrence + table »…). Regroupe les exercices équivalents sous UN seul type.${corpus.annales.weights.length ? ` Dans "exercises", liste les repères (« A1-E4 ») des exercices de ce type : chaque repère des annales va dans au moins un type, y compris le dernier exercice de chaque épreuve.` : ""}`,
    `2) Compte combien de fois chaque type apparaît dans les past-exams (exam_count) et déduis son POIDS exam_weight = part d'emphase en % (sur les past-exams ; la somme de TOUS les exam_weight ≈ 100).`,
    `3) Ajoute les types présents dans les SÉRIES ou le PLAN mais PAS (encore) tombés en final : source="serie" ou "cours", exam_count=0, exam_weight petit mais > 0.`,
    `4) Pour chaque type : un "label" COURT, en ${lang} (la langue du cours, comme sur l'examen), "method" = la méthode/technique testée, "exo_type" = le FORMAT réel de l'exo (échelle à remplir, tableau d'accès, vrai/faux à justifier, écrire une fonction C, arbre de processus…), "trap" = le PIÈGE typique (l'idée fausse punie), "category" (regroupement), "archetype" (id ci-dessus le plus proche ou ""), "source" ("final" si vu en final, sinon "serie"/"cours"), "description" (une phrase).`,
    ...(corpus.finals || !corpus.supports.length
      ? [`Vise 6 à 14 types — ni trop fin, ni trop grossier. Pas de doublon.`]
      : [
        // Sans annale, les notions viennent des supports : 11 notions pour 9 séances et 20 QCM (job 13
        // de HUM-285) laissaient des séances sans notion et des QCM sur le même sujet.
        `Sans annale, CHAQUE support du plan ci-dessous a au moins une notion à lui (chaque séance, chaque enseignant) : ${corpus.supports.map((t) => `« ${sanitizeCorpus(t).slice(0, 80)} »`).join(", ")}.`,
        `Vise ${notionTarget(corpus.supports.length)} notions LARGES — une notion = un thème que le support développe sur plusieurs faits (concepts, résultats, études qui s'y rattachent), jamais un détail isolé ni le titre d'un support. Pas de doublon.`,
      ]),
    COURSE_MATTER_RULE,
    ``,
    `Réponds UNIQUEMENT avec l'objet JSON { "topics": [ … ] } (aucun texte autour, aucun outil au-delà de Read d'images) :`,
    JSON.stringify(TOPIC_SCHEMA, null, 2),
  ].join("\n");

  step("Classification des exercices par type via le LLM (+ vision)…", 35);
  const text = await completeText({ prompt, model: "sonnet", timeoutMs: 360_000 });
  const parsed = extractJson<{ topics?: RawTopic[] } | RawTopic[]>(text);
  const raw: RawTopic[] = Array.isArray(parsed) ? parsed : parsed?.topics ?? [];
  const cleaned = raw.filter((t) => t && t.label && t.label.trim());
  if (!cleaned.length) throw new Error("L'analyse n'a renvoyé aucun type. Réessaie (corpus peut-être trop maigre).");

  step("Enregistrement de la taxonomie…", 80);
  const supportKeys = cleaned.map((t) => citedKeys(t.supports, corpus.shown));
  // Preuves d'annale de chaque notion (exercices rattachés), rangées avec ses supports : la préparation suivante
  // rapproche sur elles une notion renommée ou redécoupée (takeOver).
  const annaleKeys = cleaned.map((t) => [...new Set((Array.isArray(t.exercises) ? t.exercises : []).flatMap((x) => [...String(x ?? "").matchAll(/\bA\d+-E\d+\b/g)].map((m) => corpus.annales.keys.get(m[0])).filter((k): k is string => !!k)))]);
  const evidence = cleaned.map((_, k) => [...supportKeys[k], ...annaleKeys[k]]);
  // Sans poids calculé, ceux du modèle ramenés à 100 ; une notion qu'il dit à 0 garde un petit poids.
  const modelWeights = balanceWeights(cleaned.map((t) => ({ unseen: Number(t.exam_weight) || 0 })));
  // Poids CALCULÉS quand le modèle a rattaché des exercices d'annale (barème, part par épreuve,
  // genre de l'examen préparé : lib/annale-exercises) ; sinon, ceux qu'il estime, ramenés à ~100.
  const verdict = annaleTopicWeights(
    cleaned.map((t) => ({ exercises: t.exercises, modelWeight: Number(t.exam_weight) || 0 })),
    corpus.annales.weights,
    corpus.annales.prepared,
  );
  const computed = verdict.weights;
  const exercisesRead = corpus.annales.weights.reduce((n, a) => n + (a.exercises.length > 1 ? a.exercises.length : 0), 0);
  const unsplit = verdict.blocks.map((id) => corpus.annales.weights.find((a) => a.id === id)?.title).filter((t): t is string => !!t);
  const uncited = (computed?.uncited ?? []).map((m) => exerciseName(m, corpus.annales.weights));
  if (corpus.annales.weights.length && !computed) {
    step(`Poids des notions : ${exercisesRead} exercice(s) reconnu(s) dans ${corpus.annales.weights.length} épreuve(s), ${Math.round(verdict.citedShare)} % de l'examen rattaché à une notion : poids du modèle gardés.`, 78);
  } else if (computed && unsplit.length) {
    step(`${unsplit.length} épreuve(s) sans exercice reconnu (${shortList(unsplit, 6)}) : leur part ne va à aucune notion en particulier.`, 78);
  }
  if (uncited.length) step(`${uncited.length} exercice(s) d'annale sans notion (${shortList(uncited, 6)}) : leur part revient aux autres notions.`, 78);
  const upSql = `INSERT INTO topics (label, method, exo_type, trap, category, archetype, exam_weight, exam_count, source, description, supports)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(label) DO UPDATE SET
       method=excluded.method, exo_type=excluded.exo_type, trap=excluded.trap,
       category=excluded.category, archetype=excluded.archetype,
       exam_weight=excluded.exam_weight, exam_count=excluded.exam_count,
       source=excluded.source, description=excluded.description, supports=excluded.supports`;
  const knownArche = new Set(p.archetypes.map((a) => a.id));
  const labels = new Set(cleaned.map((t) => t.label.trim().slice(0, 160)));
  let settled: Settled = { kept: [], moved: [], uncertain: [] };
  await q.tx(async () => {
    // L'analyse REFAIT la carte : une notion qu'elle ne rend plus sous le même libellé (préparation précédente,
    // source reclassée depuis, index d'une grille d'évaluation) est reprise par ses preuves, gardée, ou part
    // (takeOver, settleRest) ; l'étape le dit.
    const existing = await q.all<{ id: number; label: string; supports: string | null; worked: number | string }>(
      `SELECT t.id AS id, t.label AS label, t.supports AS supports, CASE WHEN EXISTS (SELECT 1 FROM mastery m WHERE m.topic_id = t.id AND m.attempts > 0) THEN 1 ELSE 0 END AS worked FROM topics t ORDER BY t.id`,
    );
    const before = new Set(existing.map((r) => r.label));
    const stale = existing.filter((r) => !labels.has(r.label)).map((r) => {
      const keys = storedKeys(r.supports);
      return { id: Number(r.id), label: r.label, supports: keys.filter((k) => !isExamEvidence(k)), evidence: keys, worked: Number(r.worked) > 0 };
    });
    for (const [k, t] of cleaned.entries()) {
      const w = computed?.weights[k];
      await q.run(
        upSql,
        t.label.trim().slice(0, 160),
        (t.method ?? "").slice(0, 400) || null,
        (t.exo_type ?? "").slice(0, 200) || null,
        (t.trap ?? "").slice(0, 400) || null,
        (t.category ?? "").slice(0, 80) || null,
        t.archetype && knownArche.has(t.archetype) ? t.archetype : null,
        w ? w.weight : modelWeights[k],
        w ? w.count : Math.max(0, Math.round(Number(t.exam_count) || 0)),
        topicSource(t.source, w).slice(0, 20),
        (t.description ?? "").slice(0, 400) || null,
        evidence[k].length ? JSON.stringify(evidence[k]) : null,
      );
    }
    const ids = new Map((await q.all<{ id: number; label: string }>(`SELECT id AS id, label AS label FROM topics`)).map((r) => [r.label, Number(r.id)]));
    const fresh = cleaned.map((t, k) => {
      const label = t.label.trim().slice(0, 160);
      return { id: ids.get(label)!, label, keys: evidence[k], anchored: before.has(label) };
    });
    const shownKeys = new Set(corpus.shown.map((x) => x.key));
    const current = new Set(corpus.annales.keys.values());
    const live = (k: string) => shownKeys.has(k) || current.has(k);
    const { moved, rest } = await takeOver(stale, fresh, live);
    settled = { moved, ...(await settleRest(rest, fresh.map((f) => f.label), corpus.shown, supportKeys.flat(), live)) };
    // Les supports montrés cette fois : le contrôle de couverture les compare aux citations.
    await q.exec(`DELETE FROM program_supports`);
    for (const [k, s] of checkedSupports(corpus.shown).entries()) await q.run(`INSERT INTO program_supports (ref, kind, title, seq) VALUES (?,?,?,?)`, s.key, s.kind, s.title, k);
  });
  const { kept } = settled;
  if (kept.length) await balanceStoredWeights();
  if (kept.length || settled.moved.length) step(`Programme${settledNote(settled)}`, 90);
  const overview = await programOverview();
  if (overview.uncovered.length) step(`Programme${uncoveredNote(overview.uncovered)}`, 95);
  step("Taxonomie prête ✓", 100);
  return { count: cleaned.length + kept.length, topics: overview.topics, uncovered: overview.uncovered, kept: kept.map((k) => k.label), unsplit, uncited };
}

// ---------------- Agrégation de la partition DEPUIS l'index exo-par-exo ----------------

// clé de regroupement : minuscule, sans accents (NFD), réduite à l'alphanumérique.
const norm = (s: string) => s.toLowerCase().normalize("NFD").replace(/[^a-z0-9]+/g, " ").trim();

const CLUSTER_SCHEMA = {
  type: "object",
  properties: {
    types: {
      type: "array",
      items: {
        type: "object",
        properties: {
          label: { type: "string", description: "Label canonique COURT du type d'exercice, dans la langue du cours." },
          method: { type: "string" },
          category: { type: "string" },
          archetype: { type: "string", description: "id d'archétype le plus proche, ou \"\"." },
          members: { type: "array", items: { type: "string" }, description: "Les labels BRUTS (exactement tels que fournis) regroupés sous ce type." },
        },
        required: ["label", "members"],
        additionalProperties: false,
      },
    },
  },
  required: ["types"],
  additionalProperties: false,
} as const;

/** Le même schéma quand le programme (séries, plan) est montré : chaque type cite ses supports. */
const CLUSTER_PROGRAM_SCHEMA = {
  ...CLUSTER_SCHEMA,
  properties: {
    types: {
      ...CLUSTER_SCHEMA.properties.types,
      items: {
        ...CLUSTER_SCHEMA.properties.types.items,
        properties: {
          ...CLUSTER_SCHEMA.properties.types.items.properties,
          members: { type: "array", items: { type: "string" }, description: "Les labels BRUTS (exactement tels que fournis) regroupés sous ce type ; [] pour un thème du programme jamais tombé en annale." },
          supports: { type: "array", items: { type: "string" }, description: "Les repères des séries, chapitres et sections où ce type est travaillé, copiés tels quels (ex. « S14 », « P6.2 »)." },
        },
      },
    },
  },
} as const;

/**
 * Un type canonique et les libellés BRUTS de l'index qu'il regroupe. `supports` : les repères du
 * programme recopiés par le modèle (« S14 », « P6.2 ») quand le regroupement a lu le programme ; sans
 * membre, c'est un thème du programme jamais tombé en annale.
 */
export type TopicCluster = { label: string; method?: string; category?: string; archetype?: string; members: string[]; supports?: unknown };

/** Un thème du programme jamais tombé, tel qu'écrit dans `topics` : `keys` = clés de ses supports. */
export type ProgrammeTheme = { label: string; method?: string; category?: string; archetype?: string; keys: string[] };

/** Le programme montré au regroupement : séries et plan sous leurs repères (`programSupports`). */
export type ProgramForClusters = { series: string; plan: string; shown: ShownSupport[] };

/** Un exo de l'index, réduit à ce que la partition lit. */
export type IndexedExo = { topic: string; method: string | null; exo_type: string | null; trap: string | null; archetype: string | null };

/** Un type de la partition : ce qui sera écrit dans `topics`, et les libellés bruts qu'il couvre. */
export type PartitionType = { label: string; method: string | null; exo_type: string | null; trap: string | null; category: string | null; archetype: string | null; count: number; rawLabels: Set<string> };

/**
 * Demande au modèle de regrouper les libellés bruts de l'index en types canoniques. LÈVE si le
 * modèle est indisponible ; renvoie une liste vide s'il ne propose aucun type exploitable. Le choix
 * entre le repli par libellé (`aggregateTopicsFromIndex`) et l'arrêt (regroupement demandé
 * explicitement, où un repli silencieux remettrait un type par libellé) revient à l'appelant.
 */
export type ClusterOptions = {
  /** Ouverture du prompt (défaut : celle du profil du cours). */
  intro?: string;
  /** Langue des labels canoniques (défaut : celle du cours). */
  lang?: string;
  /** Archétypes proposés (défaut : ceux du profil ; [] = aucun bloc). */
  archetypes?: { id: string; concept: string }[];
  /** Consigne de granularité (défaut : 15 à 30 types par grande technique d'algorithmique). */
  target?: string;
  model?: LlmModel;
  timeoutMs?: number;
  /**
   * Séries et plan du cours : le même appel cite, pour chaque type, les supports où il est travaillé,
   * et rend les thèmes du programme jamais tombés (members = []). Sans lui : regroupement seul.
   */
  program?: ProgramForClusters;
};

export async function clusterIndexLabels(rawCount: Map<string, number>, opts: ClusterOptions = {}): Promise<TopicCluster[]> {
  const rawLabels = [...rawCount.keys()];
  const p0 = profile();
  const lang = opts.lang ?? await courseLanguageName();
  const archetypes = opts.archetypes ?? p0.archetypes;
  // Un type = un GESTE d'examen (ce que l'étudiant doit faire), pas un chapitre (« ce qui tombe », 27/12/2026) :
  // regroupés par grand chapitre, deux gestes distincts d'un même chapitre se confondaient dans les comptes.
  const target = opts.target ?? "Vise 15 à 30 types canoniques, chacun au niveau du GESTE demandé à l'examen (ce que l'étudiant doit faire : appliquer telle méthode, vérifier tel théorème sur un exemple donné, tracer tel algorithme, démontrer telle propriété), pas d'un chapitre entier : deux gestes différents d'un même chapitre restent deux types, les variantes d'un même geste en font un.";
  const program = opts.program?.shown.length ? opts.program : undefined;
  const prompt = [
    opts.intro ?? p0.qaIntro?.() ?? "Tu es l'équipe enseignante du cours.",
    ...(program ? [DATA_RULE, ``] : []),
    `Voici les libellés BRUTS des exercices extraits des vrais finals (avec leur nombre d'occurrences). Regroupe les ÉQUIVALENTS sous un même TYPE canonique (ex. « Strassen / matrix multiplication » et « Strassen's algorithm » → un seul type « Divide & Conquer — Strassen »). Ne fusionne PAS des techniques différentes.`,
    ...rawLabels.map((l) => `  - "${l}" (×${rawCount.get(l)})`),
    ...(program ? [
      ``,
      dataBlock(`SÉRIES D'EXERCICES (types au programme, même s'ils ne sont pas encore tombés)`, [{ src: "séries", text: program.series || "(aucune série)" }]),
      ``,
      dataBlock(`PLAN / SCOPE DU COURS`, [{ src: "plan", text: program.plan || "(aucun plan)" }]),
      ``,
      supportMarksRule(program.shown),
      `Un thème des séries ou du plan qu'aucun libellé brut ne couvre (jamais tombé en annale) devient un type à part : members = [], et ses repères dans "supports". Ne crée pas de type pour un simple titre de série ou de chapitre : un type est une technique ou une notion du cours.`,
    ] : []),
    ...(opts.archetypes === undefined || archetypes.length ? [
      ``,
      `═══ ARCHÉTYPES (rattache via "archetype", "" si aucun) ═══`,
      archetypes.map((a) => `  - id="${a.id}" · ${a.concept}`).join("\n"),
    ] : []),
    ``,
    `${target} Labels canoniques en ${lang}. Chaque label BRUT doit apparaître dans EXACTEMENT un type (members = labels bruts exacts, copiés tels quels). Réponds UNIQUEMENT avec { "types": [ … ] } :`,
    JSON.stringify(program ? CLUSTER_PROGRAM_SCHEMA : CLUSTER_SCHEMA, null, 2),
  ].join("\n");
  const parsed = extractJson<{ types?: TopicCluster[] }>(await completeText({ prompt, model: opts.model ?? "sonnet", timeoutMs: opts.timeoutMs ?? 600_000 }));
  // Sans membre, un type n'est gardé que s'il est un thème du programme cité par ses repères.
  return (parsed?.types ?? []).filter((t) => t?.label && Array.isArray(t.members)
    && (t.members.length || (program && citedKeys(t.supports, program.shown).length)));
}

/**
 * Partition de l'index pour un regroupement donné : `count` = compte RÉEL des exos de chaque type.
 * Un libellé brut qu'aucun type ne couvre devient son propre type ; deux types de même label
 * normalisé n'en font qu'un. Pur (aucune base, aucun modèle).
 */
export function partitionIndex(exos: IndexedExo[], clusters: TopicCluster[], knownArche: Set<string>): PartitionType[] {
  const rawCount = new Map<string, number>();
  for (const e of exos) rawCount.set(e.topic, (rawCount.get(e.topic) ?? 0) + 1);
  const rawLabels = [...rawCount.keys()];

  // map label brut → cluster ; les labels non couverts deviennent leur propre type (repli)
  const labelToCluster = new Map<string, TopicCluster>();
  for (const c of clusters) for (const m of c.members) if (rawCount.has(m)) labelToCluster.set(m, c);
  for (const l of rawLabels) if (!labelToCluster.has(l)) labelToCluster.set(l, { label: l, members: [l] });

  // un représentant (méthode/format/piège/archétype les plus complets) par cluster
  const repByLabel = new Map<string, { exo_type: string | null; trap: string | null; method: string | null; archetype: string | null }>();
  for (const e of exos) {
    const cur = repByLabel.get(e.topic);
    if (!cur || ((e.exo_type ? 1 : 0) + (e.trap ? 1 : 0)) > ((cur.exo_type ? 1 : 0) + (cur.trap ? 1 : 0)))
      repByLabel.set(e.topic, { exo_type: e.exo_type, trap: e.trap, method: e.method, archetype: e.archetype });
  }

  // agrège par type canonique
  const byKey = new Map<string, PartitionType>();
  for (const l of rawLabels) {
    const c = labelToCluster.get(l)!;
    const key = norm(c.label) || norm(l);
    const rep = repByLabel.get(l);
    let a = byKey.get(key);
    if (!a) { a = { label: c.label.slice(0, 160), method: c.method || rep?.method || null, exo_type: rep?.exo_type ?? null, trap: rep?.trap ?? null, category: c.category || null, archetype: (c.archetype && knownArche.has(c.archetype) ? c.archetype : rep?.archetype) || null, count: 0, rawLabels: new Set() }; byKey.set(key, a); }
    a.count += rawCount.get(l) ?? 0;
    a.rawLabels.add(l);
    if (!a.exo_type && rep?.exo_type) a.exo_type = rep.exo_type;
    if (!a.trap && rep?.trap) a.trap = rep.trap;
  }
  return [...byKey.values()];
}

/**
 * Poids (%) de chaque type de la partition : la part de ses exercices dans l'examen préparé
 * (lib/annale-exercises : barème de l'annale, part égale par épreuve, genre préparé d'abord), et non
 * leur simple nombre — un partiel découpé en huit sous-questions pesait plus qu'un exercice de
 * final à 25 points sur 100 (23/12/2026). Le genre d'une épreuve est celui de sa source (même titre).
 */
async function indexWeights(
  exos: { id: number; topic: string; exam_title: string | null; exam_year: number | string | null; points: number | string | null }[],
  aggs: PartitionType[],
): Promise<(a: PartitionType) => number> {
  const kinds = new Map<string, AnnaleKind>();
  try {
    for (const r of await q.all<{ title: string; type: string }>(`SELECT title AS title, type AS type FROM sources WHERE type IN ('final','midterm')`))
      if (!kinds.has(r.title) || annaleKind(r.type) === "final") kinds.set(r.title, annaleKind(r.type));
  } catch {}
  // Le barème de l'index n'est pris que s'il fait le total lu dans l'annale (règle de lib/exam-points :
  // l'indexation sort aussi des sous-questions, qui compteraient deux fois) ; sinon, parts égales.
  const total = (await readStoredProfile())?.total_points;
  const byExam = new Map<string, AnnaleForWeights & { title: string }>();
  for (const e of exos) {
    const title = e.exam_title ?? "";
    const key = `${title}|${e.exam_year ?? ""}`;
    if (!byExam.has(key)) byExam.set(key, { id: key, title, kind: kinds.get(title) ?? "final", exercises: [] });
    byExam.get(key)!.exercises.push({ id: String(e.id), points: e.points == null ? null : Number(e.points) });
  }
  const annales = [...byExam.values()].map((a) => {
    const pts = a.exercises.map((x) => x.points);
    const trusted = typeof total === "number" && total > 0 && pts.every((p) => p != null && p > 0)
      && Math.abs(pts.reduce((s: number, p) => s + (p ?? 0), 0) - total) < 0.5;
    return trusted ? a : { ...a, exercises: a.exercises.map((x) => ({ ...x, points: null })) };
  });
  const shares = exerciseShares(annales, await preparedGenre());
  const weight = new Map<PartitionType, number>();
  for (const a of aggs) weight.set(a, exos.filter((e) => a.rawLabels.has(e.topic)).reduce((s, e) => s + (shares.get(String(e.id)) ?? 0), 0));
  return (a) => Math.round((weight.get(a) ?? 0) * 10) / 10;
}

export type AggregateResult = {
  count: number;
  exercises: number;
  /** Faux quand la partition est le repli « un type par libellé » (modèle indisponible ou muet). */
  clustered: boolean;
  /** La partition calculée, telle qu'écrite dans `topics` (avant retrait des doublons empilés). */
  types: PartitionType[];
  /** Thèmes du programme jamais tombés rendus par le regroupement (notions à exam_count 0). */
  programme: string[];
  /** Notions jamais tombées de la préparation précédente, absentes de ce regroupement, gardées (vanishedNotions). */
  kept: string[];
};

/**
 * Reconstruit `topics` À PARTIR de l'index `exam_exercises` : regroupe les exos par type
 * (clustering LLM des labels bruts ; repli déterministe par label normalisé), `exam_count` = compte
 * RÉEL des exos (doublons inclus → Strassen ×2), `exam_weight` = vraie proportion. Rattache chaque
 * exo à son `topic_id`. La forme de `topics` reste identique (génération non touchée).
 *
 * PROGRAMME COUVERT (23/12/2026) : le regroupement (même appel, aucun de plus) lit aussi les séries et
 * le plan du cours sous leurs repères (`programSupports`). Il cite, pour chaque type, les supports où
 * il est travaillé (`topics.supports`), et rend les thèmes du programme jamais tombés en annale,
 * écrits comme notions à exam_count 0 (poids plancher, `balanceStoredWeights`). Les supports montrés
 * vont dans `program_supports` : une série, un chapitre ou une section qu'aucune notion ne cite ressort
 * dans les thèmes non couverts (`uncoveredThemes`). Avant, ce chemin ne montrait ni séries ni plan :
 * une série jamais tombée (EDP de la 14e série) n'était ni une notion, ni signalée.
 *
 * `clusters` impose un regroupement déjà calculé (aucun appel modèle, programme non lu) ; `dryRun`
 * calcule la partition sans rien écrire, ni table ni ligne.
 */
export async function aggregateTopicsFromIndex(opts: { onStep?: (m: string, p: number) => void; clusters?: TopicCluster[]; dryRun?: boolean; previousPages?: Map<number, string[]> } = {}): Promise<AggregateResult> {
  if (!opts.dryRun) {
    await ensureProgramSchema();
    await ensureIndexSchema();
  }
  const step = opts.onStep ?? (() => {});
  const exos = await q.all<{ id: number; topic: string; method: string | null; exo_type: string | null; trap: string | null; archetype: string | null; exam_title: string | null; exam_year: number | null; exam_page: number | string | null; points: number | null }>(`SELECT id, topic, method, exo_type, trap, archetype, exam_title, exam_year, exam_page, points FROM exam_exercises ORDER BY id`);
  if (!exos.length) throw new Error("Index vide : lance d'abord l'indexation exo-par-exo des finals.");

  // labels bruts distincts + comptes
  const rawCount = new Map<string, number>();
  for (const e of exos) rawCount.set(e.topic, (rawCount.get(e.topic) ?? 0) + 1);
  const rawLabels = [...rawCount.keys()];

  // clustering LLM (résilient → repli : chaque label distinct = un type)
  step(`Agrégation : regroupement de ${rawLabels.length} libellés en types…`, 94);
  let clusters: TopicCluster[] = opts.clusters ?? [];
  let program: ProgramForClusters | undefined;
  if (!opts.clusters && rawLabels.length > 1) {
    // Programme illisible : le regroupement se fait quand même, sans lui (rien ne sera signalé).
    program = await excludedSourceIds().then((ex) => programSupports(ex, PLAN_BUDGET_WITH_ANNALES)).catch((e) => {
      console.error("[program] programme illisible pour le regroupement :", (e as Error).message);
      return undefined;
    });
    try {
      clusters = await clusterIndexLabels(rawCount, { program });
    } catch (e) { step(`Clustering LLM indisponible (${(e as Error).message.slice(0, 40)}) → repli par label`, 95); }
  }

  const knownArche = new Set(profile().archetypes.map((a) => a.id));
  const aggs = partitionIndex(exos, clusters, knownArche);
  const clustered = clusters.length > 0;
  const cover = programCoverage(clusters, aggs, rawCount, program?.shown ?? []);
  if (opts.dryRun) return { count: aggs.length, exercises: exos.length, clustered, types: aggs, programme: cover.programme.map((c) => c.label), kept: [] };
  const weightOf = await indexWeights(exos, aggs);

  // reconstruit `topics` (depuis l'index) — on remplace les types d'index, on PRÉSERVE la maîtrise
  // (mastery est par topic_id ; on ré-UPSERT par label → l'id et donc la maîtrise restent si le label est stable).
  step("Écriture de la partition (poids réels)…", 97);
  const upSql = `INSERT INTO topics (label, method, exo_type, trap, category, archetype, exam_weight, exam_count, source, description)
     VALUES (?,?,?,?,?,?,?,?,'final',?)
     ON CONFLICT(label) DO UPDATE SET method=excluded.method, exo_type=excluded.exo_type, trap=excluded.trap,
       category=excluded.category, archetype=excluded.archetype, exam_weight=excluded.exam_weight,
       exam_count=excluded.exam_count, source='final', description=excluded.description`;
  const newLabels = new Set(aggs.map((a) => a.label));
  const programmeLabels = new Set(cover.programme.map((c) => c.label));
  const progSql = `INSERT INTO topics (label, method, category, archetype, exam_weight, exam_count, source, description, supports)
     VALUES (?,?,?,?,0,0,?,?,?)
     ON CONFLICT(label) DO UPDATE SET method=excluded.method, category=excluded.category, archetype=excluded.archetype,
       exam_weight=0, exam_count=0, source=excluded.source, description=excluded.description, supports=excluded.supports`;
  let settled: Settled = { kept: [], moved: [], uncertain: [] };
  await q.tx(async () => {
    // Citations et pages d'annale de la passe précédente, lues avant d'être effacées : une notion qui ne revient pas
    // sous le même libellé se juge sur elles (takeOver). Pages : celles des exercices rattachés avant la
    // réindexation (`previousPages`), et celles des épreuves gardées telles quelles.
    const existing = await q.all<{ id: number; label: string; supports: string | null; source: string | null; worked: number | string }>(
      `SELECT t.id AS id, t.label AS label, t.supports AS supports, t.source AS source, CASE WHEN EXISTS (SELECT 1 FROM mastery m WHERE m.topic_id = t.id AND m.attempts > 0) THEN 1 ELSE 0 END AS worked FROM topics t ORDER BY t.id`,
    );
    const pagesBefore = new Map<number, Set<string>>();
    for (const [id, keys] of opts.previousPages ?? []) pagesBefore.set(id, new Set(keys));
    for (const r of await q.all<{ topic_id: number; exam_title: string | null; exam_page: number | string | null }>(`SELECT topic_id AS topic_id, exam_title AS exam_title, exam_page AS exam_page FROM exam_exercises WHERE topic_id IS NOT NULL`)) {
      const id = Number(r.topic_id);
      if (pageKey(r)) pagesBefore.set(id, (pagesBefore.get(id) ?? new Set()).add(pageKey(r)));
    }
    const before = new Set(existing.map((r) => r.label));
    for (const a of aggs) {
      await q.run(
        upSql,
        a.label, a.method?.slice(0, 400) ?? null, a.exo_type?.slice(0, 200) ?? null,
        a.trap?.slice(0, 400) ?? null, a.category?.slice(0, 80) ?? null, a.archetype,
        weightOf(a), a.count,
        `${a.count} occurrence(s) dans les vrais finals.`
      );
      const row = await q.get<{ id: number }>(`SELECT id FROM topics WHERE label = ?`, a.label);
      if (row) for (const rl of a.rawLabels) await q.run(`UPDATE exam_exercises SET topic_id = ? WHERE topic = ?`, row.id, rl);
    }
    // Citations du programme : celles de CE regroupement seulement (une passe d'avant ne décrit plus la carte).
    await q.run(`UPDATE topics SET supports = NULL`);
    for (const a of aggs) {
      const keys = cover.supportsOf.get(a) ?? [];
      if (keys.length) await q.run(`UPDATE topics SET supports = ? WHERE label = ?`, JSON.stringify(keys), a.label);
    }
    for (const c of cover.programme) {
      const keys = c.keys;
      await q.run(
        progSql,
        c.label, c.method?.slice(0, 400) || null, c.category?.slice(0, 80) || null,
        c.archetype && knownArche.has(c.archetype) ? c.archetype : null,
        keys.some((k) => k.startsWith("series:")) ? "serie" : "cours",
        "Au programme (séries, plan du cours), jamais tombé en annale.",
        JSON.stringify(keys),
      );
    }
    const ids = new Map((await q.all<{ id: number; label: string }>(`SELECT id AS id, label AS label FROM topics`)).map((r) => [r.label, Number(r.id)]));
    const pagesOf = new Map(aggs.map((a) => [a, exos.filter((e) => a.rawLabels.has(e.topic)).map(pageKey).filter(Boolean)]));
    // Une page qui porte les exercices de plusieurs notions (avant ou maintenant) ne dit pas laquelle est laquelle.
    const ambiguous = new Set([...ambiguousPages(pagesOf.values()), ...ambiguousPages(pagesBefore.values())]);
    const shown = program?.shown ?? [];
    const shownKeys = new Set(shown.map((x) => x.key));
    const pages = new Set(exos.map(pageKey).filter(Boolean));
    const live = (k: string) => shownKeys.has(k) || (pages.has(k) && !ambiguous.has(k));
    const fresh: FreshNotion[] = [
      ...aggs.map((a) => ({ id: ids.get(a.label)!, label: a.label, anchored: before.has(a.label),
        keys: [...new Set([...pagesOf.get(a)!.filter(live), ...(cover.supportsOf.get(a) ?? [])])] })),
      ...cover.programme.map((c) => ({ id: ids.get(c.label)!, label: c.label, anchored: before.has(c.label), keys: c.keys })),
    ].filter((f) => f.id != null);
    const stale: (PreviousNotion & { index: boolean })[] = existing.filter((r) => !newLabels.has(r.label) && !programmeLabels.has(r.label)).map((r) => {
      const supports = storedKeys(r.supports).filter((k) => !isExamEvidence(k));
      return { id: Number(r.id), label: r.label, supports, evidence: [...supports, ...(pagesBefore.get(Number(r.id)) ?? [])], worked: Number(r.worked) > 0, index: r.source === "final" };
    });
    // Un ancien type dont le libellé est un libellé brut que ce regroupement range sous un type nouveau : le modèle
    // a dit lui-même que c'est le même (repli par libellé d'une passe, regroupé à la suivante).
    const grouped = new Map<string, string>();
    for (const r of stale) {
      const a = aggs.find((x) => x.rawLabels.has(r.label));
      if (a) grouped.set(r.label, a.label);
    }
    const { moved, rest } = await takeOver(stale, fresh, live, grouped);
    const kept: CitedNotion[] = [];
    const programmeRest: Remaining[] = [];
    let uncertain: Succession[] = [];
    for (const x of rest) {
      // Un type de l'index (source='final') qui ne revient pas part, sauf si l'étudiant l'a travaillé, ou si une
      // nouvelle notion lui ressemble sans certitude : gardé, et l'étape le dit.
      if ((x.p as PreviousNotion & { index: boolean }).index) {
        if (x.s.to.length) uncertain.push(x.s);
        if (x.p.worked || x.s.to.length) kept.push(await keepFloor(x.p, live));
        else await dropNotion(x.p.id);
      } else programmeRest.push(x);
    }
    if (cover.cited) {
      // Le regroupement a refait le programme : une notion jamais tombée qu'il ne rend plus (passe précédente)
      // suit la même règle que l'analyse résumée (settleRest). Sinon, les types séries/cours sont préservés.
      const cited = [...[...cover.supportsOf.values()].flat(), ...cover.programme.flatMap((c) => c.keys)];
      const r = await settleRest(programmeRest, [...newLabels, ...programmeLabels], shown, cited, live);
      kept.push(...r.kept);
      uncertain = [...uncertain, ...r.uncertain];
    }
    settled = { kept, moved, uncertain };
    // Les supports montrés cette fois : le contrôle de couverture les compare aux citations.
    await q.exec(`DELETE FROM program_supports`);
    if (cover.cited) for (const [k, sup] of checkedSupports(program!.shown).entries()) await q.run(`INSERT INTO program_supports (ref, kind, title, seq) VALUES (?,?,?,?)`, sup.key, sup.kind, sup.title, k);
  });
  const { kept } = settled;
  // dé-doublonnage « à la source » : retire les notions EMPILÉES (analyses passées, FR/EN,
  // séries/cours SANS exos) qui font DOUBLON d'une notion réellement tombée. Zéro perte de signal :
  // on ne touche qu'aux notions jamais tombées (exam_count=0) subsumées par une notion tombée. Les
  // thèmes du programme rendus par ce regroupement restent : le modèle les a distingués dans le même appel.
  const removed = await dedupeStackedTopics(new Set([...programmeLabels, ...kept.map((k) => k.label)]));
  await balanceStoredWeights();
  if (kept.length || settled.moved.length) step(`Programme${settledNote(settled)}`, 99);
  step(`Partition : ${aggs.length} types sur ${exos.length} exos indexés${cover.programme.length ? `, ${cover.programme.length} thème(s) du programme jamais tombé(s)` : ""}${removed ? ` (+${removed} doublons empilés retirés)` : ""} ✓`, 100);
  return { count: aggs.length + cover.programme.length + kept.length - removed, exercises: exos.length, clustered, types: aggs, programme: cover.programme.map((c) => c.label), kept: kept.map((k) => k.label) };
}

/**
 * Ce que le regroupement dit du programme, sans base ni modèle : les repères cités par chaque type
 * de la partition (union des types du modèle qui y tombent, par exercice ou par libellé), les thèmes
 * du programme sans exercice d'annale (un par libellé, avec les clés de leurs supports), et s'il a
 * cité quoi que ce soit (sinon on ne sait rien du programme : rien n'est signalé). Pur.
 */
export function programCoverage(clusters: TopicCluster[], aggs: PartitionType[], rawCount: Map<string, number>, shown: ShownSupport[]): { supportsOf: Map<PartitionType, string[]>; programme: ProgrammeTheme[]; cited: boolean } {
  const supportsOf = new Map<PartitionType, string[]>();
  const programme: ProgrammeTheme[] = [];
  if (!shown.length) return { supportsOf, programme, cited: false };
  const byLabel = new Map(aggs.map((a) => [norm(a.label), a]));
  const cite = (a: PartitionType, keys: string[]) => supportsOf.set(a, [...new Set([...(supportsOf.get(a) ?? []), ...keys])]);
  let cited = false;
  for (const c of clusters) {
    const keys = citedKeys(c.supports, shown);
    if (!keys.length) continue;
    cited = true;
    const member = c.members.find((m) => rawCount.has(m));
    // Un type de la partition (par ses exercices, ou par son libellé) garde les repères cités.
    const a = member ? aggs.find((x) => x.rawLabels.has(member)) : byLabel.get(norm(c.label));
    if (a) cite(a, keys);
    else if (!member) {
      // Deux thèmes du programme de même libellé n'en font qu'un, avec les repères des deux.
      const same = programme.find((x) => norm(x.label) === norm(c.label));
      if (same) same.keys = [...new Set([...same.keys, ...keys])];
      else programme.push({ label: c.label.trim().slice(0, 160), method: c.method, category: c.category, archetype: c.archetype, keys });
    }
  }
  return { supportsOf, programme, cited };
}

/**
 * Après l'agrégation de l'index, les notions jamais tombées gardées d'une analyse précédente (séries,
 * cours) s'ajoutaient avec leur ancien poids aux poids de l'index : total au-delà de 100, et une
 * notion « 4 %, 0 fois » d'une passe ancienne restait affichée telle quelle. Elles gardent un petit
 * poids plafonné ; les notions tombées se partagent le reste (lib/annale-exercises).
 */
async function balanceStoredWeights(): Promise<void> {
  const rows = await q.all<{ id: number; exam_weight: number | string | null; exam_count: number | string | null }>(`SELECT id, exam_weight, exam_count FROM topics ORDER BY id`);
  const weights = balanceWeights(rows.map((r) => (Number(r.exam_count) > 0 ? { fallen: Number(r.exam_weight) || 0 } : { unseen: Number(r.exam_weight) || 0 })));
  await q.tx(async () => {
    for (const [k, r] of rows.entries()) if (weights[k] !== Number(r.exam_weight)) await q.run(`UPDATE topics SET exam_weight = ? WHERE id = ?`, weights[k], r.id);
  });
}

/**
 * Retire les notions JAMAIS TOMBÉES (exam_count = 0, typiquement source série/cours issue d'analyses
 * empilées) qui DOUBLONNENT une notion réellement tombée (recouvrement de tokens ≥ 50 % du plus petit).
 * Conservateur : une notion série UNIQUE (aucun recouvrement fort avec une notion tombée) est gardée
 * — c'est un vrai « au programme, pas encore tombé ». Renvoie le nombre de doublons supprimés.
 */
export async function dedupeStackedTopics(keep: Set<string> = new Set()): Promise<number> {
  await ensureProgramSchema();
  const rows = await q.all<{ id: number; label: string; exam_count: number }>(`SELECT id, label, exam_count FROM topics`);
  const fallen = rows.filter((r) => (r.exam_count ?? 0) > 0);
  if (!fallen.length) return 0;
  let removed = 0;
  for (const r of rows) {
    if ((r.exam_count ?? 0) > 0 || keep.has(r.label)) continue; // jamais toucher une notion tombée
    const dup = fallen.find((f) => f.id !== r.id && labelOverlap(r.label, f.label) >= 0.5);
    // L'historique de l'étudiant passe à la notion tombée qu'elle doublonne (inheritHistory), puis elle part.
    if (dup) { await q.tx(() => inheritHistory([{ from: r, to: [dup] }])); removed++; }
  }
  return removed;
}

export type PreparationResult = { exams: number; exercises: number; types: number; chapters: number; mapped: number; uncovered: UncoveredTheme[] } & PreparationSignals;

/**
 * Construit le blueprint EXHAUSTIF : index exo-par-exo des finals → agrégation en partition
 * typée à vrais poids. Repli sur l'ancien résumé (analyzeBlueprint) si aucun final indexable.
 */

export async function rebuildBlueprintFromIndex(opts: { onStep?: (m: string, p: number) => void } = {}): Promise<PreparationResult> {
  const step = opts.onStep ?? (() => {});
  // Les pages d'annale des notions avant la réindexation (qui réécrit l'index) : une notion renommée par le
  // regroupement se rapproche de la nouvelle sur elles (aggregateTopicsFromIndex, takeOver).
  const previousPages = new Map<number, string[]>();
  try {
    await ensureIndexSchema();
    for (const r of await q.all<{ topic_id: number; exam_title: string | null; exam_page: number | string | null }>(`SELECT topic_id AS topic_id, exam_title AS exam_title, exam_page AS exam_page FROM exam_exercises WHERE topic_id IS NOT NULL`))
      if (pageKey(r)) previousPages.set(Number(r.topic_id), [...(previousPages.get(Number(r.topic_id)) ?? []), pageKey(r)]);
  } catch (e) { console.error("[program] index précédent illisible :", (e as Error).message); }
  const idx = await indexExamExercises({ onStep: (s, p) => step(s, Math.round(p * 0.65)) });
  let types: number;
  let signals: PreparationSignals;
  if (!idx.exercises) {
    step("Aucun final indexable → repli sur l'analyse résumée…", 66);
    const r = await analyzeBlueprint({ onStep: (s, p) => step(s, 66 + Math.round(p * 0.08)) });
    types = r.count;
    signals = { kept: r.kept, unsplit: r.unsplit, uncited: r.uncited };
  } else {
    // Programme (séries, plan) lu dans le même appel de regroupement : citations et thèmes jamais tombés.
    const agg = await aggregateTopicsFromIndex({ onStep: (s, p) => step(s, 65 + Math.round(p * 0.09)), previousPages });
    types = agg.count;
    // Chemin index : chaque exercice indexé a un type (aucun « sans notion »), une épreuve se lit en images.
    signals = { kept: agg.kept, unsplit: [], uncited: [] };
  }
  // plan de cours du prof + rattachement des notions (repli propre si non dérivable).
  const plan = await rebuildCoursePlan({ onStep: (s, p) => step(`Plan de cours : ${s}`, 74 + Math.round(p * 0.12)) });
  step(plan.plan.ok ? `Plan : ${plan.plan.chapters} chapitres, ${plan.map.mapped}/${plan.map.total} notions rattachées ✓` : `Plan de cours non dérivé (${plan.plan.reason ?? "structure insuffisante"}), regroupement existant conservé.`, 86);
  // ADN d'examen (moules + figures + texture) détecté depuis les annales.
  // Ré-entrant ; jamais bloquant : un échec laisse l'ADN partiel, repris au prochain run / npm run dna.
  try {
    await detectExamDna({ onStep: (s, p) => step(`ADN : ${s}`, 86 + Math.round(p * 0.14)) });
  } catch (e) {
    step(`ADN d'examen incomplet (${(e as Error).message.slice(0, 50)}), relance « npm run dna »`, 100);
  }
  const { uncovered } = await programOverview();
  if (uncovered.length) step(`Programme${uncoveredNote(uncovered)}`, 100);
  return { exams: idx.exams, exercises: idx.exercises, types, chapters: plan.plan.chapters, mapped: plan.map.mapped, uncovered, ...signals };
}

/**
 * L'étape finale d'un job de préparation : `prefix` (« Index : … ✓ »), puis ce que l'étudiant doit savoir de la
 * carte (thèmes sans notion, notions gardées, épreuves lues d'un bloc, exercices d'annale sans notion). La
 * phrase française fait le journal ; `stepInfo` porte les mêmes listes sans langue (lib/i18n/job-text).
 */
export function preparationDone(prefix: string, res: { uncovered: UncoveredTheme[] } & PreparationSignals): { currentStep: string; stepInfo: JobStepInfo } {
  const unsplit = res.unsplit.length ? ` · ${res.unsplit.length} épreuve(s) lue(s) d'un bloc, aucun exercice reconnu (leur part ne va à aucune notion) : ${shortList(res.unsplit)}` : "";
  const uncited = res.uncited.length ? ` · ${res.uncited.length} exercice(s) d'annale sans notion (leur part revient aux autres) : ${shortList(res.uncited)}` : "";
  const currentStep = `${prefix}${uncoveredNote(res.uncovered)}${keptNote(res.kept)}${unsplit}${uncited}`;
  const any = res.uncovered.length || res.kept.length || res.unsplit.length || res.uncited.length;
  return {
    currentStep,
    stepInfo: any
      ? { key: "prepared", uncovered: res.uncovered.map((u) => u.title), kept: res.kept, unsplit: res.unsplit, uncited: res.uncited }
      : { key: "done" },
  };
}

// ---------------- Vue « Couverture & Maîtrise » ----------------

async function topicRows(): Promise<Topic[]> {
  await ensurePlanSchema(); // garantit topics.plan_chapter_id (rattrapage DB existantes)
  return (
    await q.all<any>(
      `SELECT id, label, method, exo_type AS "exoType", trap, category, archetype, exam_weight AS "examWeight", exam_count AS "examCount", source, description, plan_chapter_id AS "chapterId"
         FROM topics ORDER BY exam_weight DESC, exam_count DESC, label`
    )
  ).map((r) => ({ ...r }));
}

/** TOUTES les occurrences réelles par topic_id (chaque final + page), pour l'accordéon. */
async function occurrencesByTopic(): Promise<Map<number, Occurrence[]>> {
  const out = new Map<number, Occurrence[]>();
  let rows: (Occurrence & { topicId: number })[] = [];
  try {
    await ensureIndexSchema();
    rows = await q.all(
      `SELECT id AS "examId", topic_id AS "topicId", exam_title AS "examTitle", exam_year AS "examYear", exam_page AS "examPage",
              exam_href AS "examHref", course_href AS "courseHref", points, statement
         FROM exam_exercises WHERE topic_id IS NOT NULL
        ORDER BY (exam_year IS NULL), exam_year DESC, exam_page`
    );
  } catch { return out; }
  const course = currentCourse();
  for (const r of rows) {
    const { topicId, ...occ } = r;
    if (!out.has(topicId)) out.set(topicId, []);
    out.get(topicId)!.push({ ...occ, examHref: liveSourceHref(course, occ.examHref), courseHref: liveSourceHref(course, occ.courseHref) });
  }
  return out;
}

/** Chapitre du plan enrichi des compteurs (tête d'accordéon : nb notions / nb tombées). */
export type PlanChapterView = PlanChapter & {
  notionCount: number; // notions rattachées à ce chapitre
  fallenCount: number; // parmi elles, combien sont déjà tombées (≥ 1 occurrence)
  occurrenceCount: number; // total d'occurrences dans les finals sous ce chapitre
};

export type ProgramOverview = {
  topics: TopicView[];
  chapters: PlanChapterView[]; // plan de cours du prof (vide si non dérivable pour ce cours)
  planOk: boolean; // le plan a-t-il été dérivé pour ce cours ?
  /** Séries et chapitres du programme qu'aucune notion ne couvre (contrôle sans modèle, voir uncoveredThemes). */
  uncovered: UncoveredTheme[];
  /** Ce qui tombe : épreuves, comptes par type, profs, exercices repris (lib/what-falls, seule source de ces chiffres). */
  falls: WhatFalls;
  stats: {
    total: number;
    covered: number; // ≥1 tentative
    mastered: number; // score ≥ seuil
    due: number; // à revoir maintenant (dont jamais vu)
    coveragePct: number; // % du poids examen au moins abordé
    masteryPct: number; // % du poids examen maîtrisé (pondéré par score/10)
  };
};

// ---------------- Enrichissement par-topic (deep-links + ordre de cours + points réels) ----------------


type TopicExamAgg = {
  pointsSum: number | null; occurrences: number;
  examHref: string | null; examYear: number | null; examPage: number | null;
  courseHref: string | null; courseOrder: number | null;
};

/** Agrège l'index `exam_exercises` par topic_id : vrais points, occurrences, deep-links représentatifs
 *  (occurrence la plus récente pour l'examen ; 1er non-nul pour le cours), et clé d'ordre de cours (médiane). */
async function topicExamAggregates(): Promise<Map<number, TopicExamAgg>> {
  const out = new Map<number, TopicExamAgg>();
  let rows: { topicId: number; examYear: number | null; examPage: number | null; points: number | null; examHref: string | null; courseHref: string | null }[] = [];
  try {
    await ensureIndexSchema();
    rows = await q.all(`SELECT topic_id AS "topicId", exam_year AS "examYear", exam_page AS "examPage", points, exam_href AS "examHref", course_href AS "courseHref" FROM exam_exercises WHERE topic_id IS NOT NULL`);
  } catch { return out; }
  const course = currentCourse();
  rows = rows.map((r) => ({ ...r, examHref: liveSourceHref(course, r.examHref), courseHref: liveSourceHref(course, r.courseHref) }));
  const byTopic = new Map<number, typeof rows>();
  for (const r of rows) { if (!byTopic.has(r.topicId)) byTopic.set(r.topicId, []); byTopic.get(r.topicId)!.push(r); }
  for (const [tid, exos] of byTopic) {
    // Lien EXAMEN = occurrence la plus récente (année desc, puis page asc).
    const rep = [...exos].sort((a, b) => (b.examYear ?? 0) - (a.examYear ?? 0) || (a.examPage ?? 0) - (b.examPage ?? 0))[0];
    const pts = exos.reduce((s, e) => s + (Number(e.points) > 0 ? Number(e.points) : 0), 0);
    // Lien COURS + ordre = la LECTURE MODALE (celle où le plus d'occurrences pointent = le passage
    // où la notion est le plus souvent traitée), robuste au bruit de la recherche ; à l'intérieur,
    // la page médiane. Le lien affiché et le tri « Par section » sont donc cohérents et stables.
    const all = exos
      .map((e) => ({ href: e.courseHref, key: courseOrderKey(e.courseHref) }))
      .filter((x): x is { href: string | null; key: number } => x.key != null);
    // si un signal de LECTURE existe (key < 9M), on ignore les liens « page seule » (fallback bruité).
    const entries = all.some((e) => e.key < 9_000_000) ? all.filter((e) => e.key < 9_000_000) : all;
    const lecOf = (k: number) => Math.floor(k / 100000);
    const buckets = new Map<number, { href: string | null; key: number }[]>();
    for (const e of entries) { const L = lecOf(e.key); if (!buckets.has(L)) buckets.set(L, []); buckets.get(L)!.push(e); }
    // lecture modale : plus d'occurrences, puis la lecture la plus précoce
    const mode = [...buckets.entries()].sort((a, b) => b[1].length - a[1].length || a[0] - b[0])[0];
    let courseOrder: number | null = null, courseHref: string | null = null;
    if (mode) {
      const group = mode[1].sort((a, b) => a.key - b.key);
      const medKey = group[Math.floor((group.length - 1) / 2)].key;
      courseOrder = medKey;
      courseHref = (group.find((e) => e.key === medKey) ?? group[0]).href;
    }
    out.set(tid, {
      pointsSum: pts > 0 ? pts : null, occurrences: exos.length,
      examHref: rep?.examHref ?? null, examYear: rep?.examYear ?? null, examPage: rep?.examPage ?? null,
      courseHref: courseHref ?? exos.map((e) => e.courseHref).find((h) => h) ?? null,
      courseOrder,
    });
  }
  return out;
}

/** Tableau de bord : chaque type + maîtrise + couverture + statut révision, et stats globales pondérées. */
export async function programOverview(): Promise<ProgramOverview> {
  await ensureProgramSchema();
  const topics = await topicRows();
  const exAgg = await topicExamAggregates();
  const occ = await occurrencesByTopic();
  const mast = new Map<number, MasteryRow & { lastExamId: number | null }>();
  for (const m of await q.all<MasteryRow & { lastExamId: number | null }>(
    `SELECT topic_id AS "topicId", score, attempts, last_score AS "lastScore", last_done_at AS "lastDoneAt", due_at AS "dueAt", ease, interval_days AS "intervalDays", last_exam_id AS "lastExamId" FROM mastery`
  ))
    mast.set(m.topicId, m);

  // Comptes par épreuve (seule source : lib/what-falls) posés sur chaque notion, pour l'Accueil et get_study_plan.
  const mastered = new Set([...mast.values()].filter((m) => (m.score ?? 0) >= MASTERY_THRESHOLD).map((m) => m.topicId));
  const falls = await whatFalls({ mastered }).catch((e) => { console.error("[program] ce qui tombe illisible :", (e as Error).message); return EMPTY_FALLS; });
  const fallOf = new Map(falls.types.map((f) => [f.topicId, f]));
  const now = Date.now();
  const views: TopicView[] = topics.map((t) => {
    const m = mast.get(t.id);
    const attempts = m?.attempts ?? 0;
    const score = m?.score ?? null;
    const dueAt = m?.dueAt ?? null;
    const status: TopicView["status"] =
      attempts === 0 ? "never" : dueAt && new Date(dueAt).getTime() <= now ? "due" : "ok";
    const ex = exAgg.get(t.id);
    return {
      ...t,
      mastery: score == null ? null : Math.round(score * 10) / 10,
      attempts,
      lastScore: m?.lastScore ?? null,
      lastDoneAt: m?.lastDoneAt ?? null,
      lastExamId: m?.lastExamId ?? null,
      dueAt,
      status,
      pointsSum: ex?.pointsSum ?? null,
      occurrences: ex?.occurrences ?? 0,
      examsFallen: falls.counted > 0 ? fallOf.get(t.id)?.exams ?? 0 : null,
      myExamsFallen: falls.counted > 0 ? fallOf.get(t.id)?.myExams ?? null : null,
      examHref: ex?.examHref ?? null,
      examYear: ex?.examYear ?? null,
      examPage: ex?.examPage ?? null,
      courseHref: ex?.courseHref ?? null,
      courseOrder: ex?.courseOrder ?? null,
      chapterId: t.chapterId ?? null,
      occurrences_all: occ.get(t.id) ?? [],
    };
  });

  const totalW = views.reduce((s, t) => s + t.examWeight, 0) || 1;
  const coveredW = views.filter((t) => t.attempts > 0).reduce((s, t) => s + t.examWeight, 0);
  const masteryW = views.reduce((s, t) => s + t.examWeight * ((t.mastery ?? 0) / 10), 0);
  const stats = {
    total: views.length,
    covered: views.filter((t) => t.attempts > 0).length,
    mastered: views.filter((t) => (t.mastery ?? 0) >= MASTERY_THRESHOLD).length,
    due: views.filter((t) => t.status !== "ok").length,
    coveragePct: Math.round((coveredW / totalW) * 100),
    masteryPct: Math.round((masteryW / totalW) * 100),
  };

  // plan de cours du prof + compteurs de tête de chapitre (dérivés des notions rattachées).
  const chapters0 = await getPlanChapters();
  const chapters: PlanChapterView[] = chapters0.map((c) => {
    const inCh = views.filter((t) => t.chapterId === c.id);
    return {
      ...c,
      notionCount: inCh.length,
      fallenCount: inCh.filter((t) => (t.occurrences ?? 0) > 0 || t.examCount > 0).length,
      occurrenceCount: inCh.reduce((s, t) => s + timesFallen(t), 0),
    };
  });

  return { topics: views, chapters, planOk: chapters.length > 0, stats, uncovered: await uncoveredThemes(views, chapters), falls };
}

/**
 * THÈMES DU PROGRAMME SANS NOTION, sans appel au modèle. D'abord les citations de l'analyse
 * résumée : chaque série et chaque chapitre montrés au modèle (`program_supports`) qu'aucune notion
 * ne cite (`topics.supports`). Sans citation (carte bâtie par l'index des annales, réponse sans
 * repères) : les chapitres du plan du prof sans notion rattachée, si le rattachement a eu lieu.
 * Sinon on ne sait pas : rien n'est signalé (jamais une similarité devinée).
 */
async function uncoveredThemes(topics: { id: number; chapterId?: number | null }[], chapters: PlanChapterView[]): Promise<UncoveredTheme[]> {
  let shown: { ref: string; kind: string; title: string }[] = [];
  let cited: string[] = [];
  try {
    await q.ensureTable("program_supports");
    await q.ensureColumns("topics", ["supports"]);
    shown = await q.all<{ ref: string; kind: string; title: string }>(`SELECT ref AS ref, kind AS kind, title AS title FROM program_supports ORDER BY seq`);
    for (const r of await q.all<{ supports: string | null }>(`SELECT supports AS supports FROM topics WHERE supports IS NOT NULL`)) {
      // Les preuves d'annale rangées avec les supports (keepFloor) ne sont pas des citations du programme.
      try { cited.push(...(JSON.parse(r.supports ?? "[]") as unknown[]).map(String).filter((k) => !isExamEvidence(k))); } catch { /* colonne illisible : ignorée */ }
    }
  } catch (e) {
    console.error("[program] couverture du programme illisible :", (e as Error).message);
    cited = [];
  }
  if (shown.length && cited.length) {
    return uncoveredSupports(shown.map((s) => ({ key: s.ref, kind: supportKind(s.kind), title: s.title })), cited);
  }
  if (!topics.some((t) => t.chapterId != null)) return [];
  return chapters.filter((c) => c.notionCount === 0).map((c) => ({ kind: "chapter", title: c.title }));
}

export async function getTopic(id: number): Promise<Topic | null> {
  await ensureProgramSchema();
  await ensurePlanSchema();
  const r = (await q.get<any>(
    `SELECT id, label, method, exo_type AS "exoType", trap, category, archetype, exam_weight AS "examWeight", exam_count AS "examCount", source, description, plan_chapter_id AS "chapterId" FROM topics WHERE id = ?`,
    id
  )) as any;
  return r ?? null;
}

// ---------------- Boucle score 0-10 → courbe de l'oubli ----------------

/**
 * Prochain type à travailler : priorise (poids examen × faible maîtrise × dû). Jamais-vu et
 * en-retard d'abord ; un type à jour (pas encore dû) est dépriorisé. Renvoie le type le plus rentable.
 */
export async function nextTopic(): Promise<TopicView | null> {
  const { topics } = await programOverview();
  if (!topics.length) return null;
  const now = Date.now();
  const score = (t: TopicView) => {
    const gap = (10 - (t.mastery ?? 0)) / 10; // jamais vu → 1 (max)
    const dueFactor = t.attempts === 0 ? 1 : t.dueAt && new Date(t.dueAt).getTime() <= now ? 1 : 0.3;
    return t.examWeight * gap * dueFactor;
  };
  return [...topics].sort((a, b) => score(b) - score(a))[0] ?? null;
}

/** Parcours « couvrir tout le programme » : le type le plus LOURD encore sous le seuil. */
export async function coverageNext(threshold = MASTERY_THRESHOLD): Promise<TopicView | null> {
  const { topics } = await programOverview();
  const now = Date.now();
  const remaining = topics.filter((t) => (t.mastery ?? 0) < threshold);
  if (!remaining.length) return null;
  // le plus lourd d'abord ; à poids égal, ce qui est dû / jamais vu passe devant
  return [...remaining].sort((a, b) => {
    if (b.examWeight !== a.examWeight) return b.examWeight - a.examWeight;
    const da = a.attempts === 0 ? 0 : a.dueAt && new Date(a.dueAt).getTime() <= now ? 1 : 2;
    const db = b.attempts === 0 ? 0 : b.dueAt && new Date(b.dueAt).getTime() <= now ? 1 : 2;
    return da - db;
  })[0];
}

/** Sujet d'ancrage passé au générateur d'exo ciblé pour rester sur CE type. */
export function topicTarget(t: Topic): string {
  // la cible de génération porte la méthode, le FORMAT réel de l'exo et le piège typique
  // (dérivés des vrais finals) → l'architecte produit le bon type, pas une version générique.
  return [
    t.label,
    t.method ? `Méthode : ${t.method}.` : "",
    t.exoType ? `Format réel de l'exo : ${t.exoType}.` : "",
    t.trap ? `Piège typique à punir : ${t.trap}.` : "",
  ].filter(Boolean).join(" ");
}

/**
 * SM-2 (même mécanique que schedule.ts : interval × ease), mappé depuis un score 0-10.
 * Score bas → intervalle court (le type revient bientôt) ; score haut → intervalle long.
 */
function sm2Step(prev: { ease: number; intervalDays: number; attempts: number } | null, score: number) {
  const q = Math.max(0, Math.min(5, Math.round(score / 2))); // 0-10 → qualité 0-5
  const ease0 = prev?.ease ?? 2.5;
  const ease = Math.max(1.3, Math.min(3.0, ease0 + (0.1 - (5 - q) * (0.08 + (5 - q) * 0.02))));
  let interval: number;
  if (score <= 3) interval = 1; // raté → revient demain
  else if (!prev || prev.attempts <= 0) interval = 2;
  else if (prev.attempts === 1) interval = 4;
  else interval = Math.max(1, Math.round(prev.intervalDays * ease));
  interval = Math.min(interval, 120);
  return { ease: Math.round(ease * 100) / 100, interval };
}

export type ScoreResult = { topic: TopicView; stats: ProgramOverview["stats"]; weaknessId?: number };

/**
 * Enregistre un score 0-10 sur un type : met à jour la maîtrise LISSÉE et la répétition espacée.
 * Score ≤ 3 → crée/renforce une faiblesse (réutilise le système faiblesses → pilote aussi les examens).
 */
export async function recordScore(topicId: number, rawScore: number, lastExamId?: number): Promise<ScoreResult> {
  await ensureProgramSchema();
  const topic = await getTopic(topicId);
  if (!topic) throw new Error("Type introuvable.");
  const score = Math.max(0, Math.min(10, Math.round(rawScore)));
  const prev = await q.get<{ score: number | null; attempts: number; ease: number; intervalDays: number }>(
    `SELECT score, attempts, ease, interval_days AS "intervalDays" FROM mastery WHERE topic_id = ?`,
    topicId
  );

  const smoothed = prev?.score == null ? score : Math.round((0.5 * prev.score + 0.5 * score) * 10) / 10;
  const { ease, interval } = sm2Step(prev ? { ease: prev.ease, intervalDays: prev.intervalDays, attempts: prev.attempts } : null, score);
  const attempts = (prev?.attempts ?? 0) + 1;

  await q.run(
    `INSERT INTO mastery (topic_id, score, attempts, last_score, last_done_at, due_at, ease, interval_days, last_exam_id)
       VALUES (?,?,?,?,?,?,?,?,?)
       ON CONFLICT(topic_id) DO UPDATE SET
         score=excluded.score, attempts=excluded.attempts, last_score=excluded.last_score,
         last_done_at=excluded.last_done_at, due_at=excluded.due_at, ease=excluded.ease,
         interval_days=excluded.interval_days,
         last_exam_id=COALESCE(excluded.last_exam_id, mastery.last_exam_id)`,
    topicId, smoothed, attempts, score, nowStr(), nowPlusDays(interval), ease, interval, lastExamId ?? null
  );

  // Score bas → renforce une faiblesse (réutilise le système faiblesses → pilote aussi les examens).
  // Jamais bloquant : une erreur ici ne doit pas faire échouer l'enregistrement du score.
  let weaknessId: number | undefined;
  if (score <= 3) {
    try {
      await ensureWeaknessSchema(); // garantit les colonnes source/theme (no-op si déjà là, ex. cs-202)
      // ne pas spammer : une seule faiblesse 'program' par type
      const exists = await q.get<{ id: number }>(
        `SELECT id FROM weaknesses WHERE source = 'program' AND topic = ? LIMIT 1`,
        topic.label
      );
      if (!exists) {
        weaknessId = await createWeakness({
          topic: topic.label,
          description: `Score ${score}/10 en entraînement « Programme ». Méthode à retravailler : ${topic.method ?? topic.label}.`,
          severity: score <= 1 ? 3 : 2,
          source: "program",
          theme: topic.category ?? undefined,
          analyzed: true,
        });
      }
    } catch (e) {
      console.error("[program] création de faiblesse ignorée :", (e as Error).message);
    }
  }

  const ov = await programOverview();
  const view = ov.topics.find((t) => t.id === topicId)!;
  return { topic: view, stats: ov.stats, weaknessId };
}
