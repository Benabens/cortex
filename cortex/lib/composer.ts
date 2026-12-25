import { currentCourse } from "@/db/client";
import { getCourse } from "@/lib/courses";
import { getFormatProfile } from "@/lib/format";
import { durationOf, planMockExam, resolveExamFormat, usesAnnales } from "@/lib/exam-format";
import { profile } from "@/lib/course-profile";
import { examKindLabel } from "@/lib/exam-template";

/**
 * COMPOSEUR : à partir du FORMAT réel détecté du cours (`format_profile`), propose une
 * COMPOSITION pré-remplie que l'utilisateur n'a plus qu'à éditer (« [N] QCM + [M] ouvertes » pour un cours
 * QCM ; « [N] exercices calcul/trace » pour CS-202). Rien n'est hardcodé ML : tout vient du format.
 */
export type CompositionPlan = {
  course: string;
  /**
   * "qcm" = composeur QCM+ouvertes ; "exam" = composeur d'exercices (calcul/trace, essai, oral)
   * ou de questions composées ;
   * "unknown" = format d'examen inconnu : rien à composer, `summary` dit quoi déclarer.
   */
  kind: "qcm" | "exam" | "unknown";
  /** Phrase de transparence : ce qui a été détecté. */
  summary: string;
  /** Durée de l'épreuve (format résolu : annale, déclaration) ; null = inconnue. */
  durationMin: number | null;
  totalPoints: number | null;
  // kind === "qcm"
  qcm?: number;   // défaut = nb de SCQ+MCQ détectés
  open?: number;  // défaut = nb d'ouvertes détectées
  scq?: number;
  mcq?: number;
  // kind === "exam"
  exercises?: number;  // défaut = nb d'exercices du blueprint
  categories?: string[];
  /** Ce qu'on compte : « exercice » (problèmes), « sujet » (essai), « question » (oral). */
  unit?: "exercice" | "sujet" | "question";
};

/** Composition proposée pour le cours COURANT (lue du format détecté ; jamais de valeur en dur). */
export async function getComposition(): Promise<CompositionPlan> {
  const course = currentCourse();
  const c = getCourse(course);

  // Le MÊME aiguillage que le worker et le connecteur (lib/exam-format).
  const format = await resolveExamFormat();
  const plan = planMockExam(format, {});
  if (plan.generator === "none") {
    return { course, kind: "unknown", summary: plan.reason, durationMin: null, totalPoints: null };
  }

  // Profil d'annales : le format en vient, ou complète la déclaration (même genre, lib/exam-format).
  const fmt = usesAnnales(format) ? await getFormatProfile() : null;
  if (plan.generator === "qcm" && !fmt) {
    // Format déclaré ou lu dans les sources (pas d'annale) : la composition vient de lui.
    return {
      course,
      kind: "qcm",
      summary: format.summary,
      durationMin: durationOf(format),
      totalPoints: null,
      qcm: plan.qcmCount,
      open: plan.openCount,
      // Réponses multiples déclarées ou lues dans les sources : des MCQ ; sinon (unique, ou mixte sans proportion connue) des SCQ.
      scq: format.answerMode === "multiple" ? 0 : plan.qcmCount,
      mcq: format.answerMode === "multiple" ? plan.qcmCount : 0,
    };
  }
  if (plan.generator === "qcm" && fmt) {
    const types = fmt.question_types ?? [];
    const sum = (t: string) => types.filter((x) => x.type === t).reduce((s, x) => s + (x.approx_count || 0), 0);
    // Nombres du plan (annale bornée à QCM_MAX, aucune ouverte inventée) ; la part SCQ/MCQ de l'annale, ramenée au nombre retenu.
    const detected = sum("scq") + sum("mcq");
    const scq = detected > 0 ? Math.round((sum("scq") * plan.qcmCount) / detected) : 0;
    const mcq = detected > 0 ? plan.qcmCount - scq : 0;
    return {
      course,
      kind: "qcm",
      // Le résumé et le total du format résolu, écrits par le code (lib/exam-format) : ni le résumé
      // du modèle qui lit l'annale, ni son addition des points (64 pour un final de 62, MATH-203).
      summary: format.summary,
      durationMin: durationOf(format),
      totalPoints: format.totalPoints ?? null,
      qcm: plan.qcmCount,
      open: plan.openCount,
      scq,
      mcq,
    };
  }

  // Questions composées (mid-term de CS-290) : une question par section de l'annale modèle.
  if (plan.generator === "blocks") {
    return {
      course,
      kind: "exam",
      summary: format.summary,
      durationMin: durationOf(format),
      totalPoints: plan.totalPoints,
      exercises: plan.blockCount,
      categories: plan.sections.map((s) => s.name),
      unit: "question",
    };
  }

  // Cours à exercices (CS-202 : calcul/trace) : la compo = le blueprint (types pondérés des vrais finals).
  let slots: { category: string; points: number }[];
  try { slots = await profile().buildBlueprint(); } catch { slots = await profile().examSlots(); }
  const categories = Array.from(new Set(slots.map((s) => s.category)));
  const totalPoints = slots.reduce((s, x) => s + (x.points || 0), 0);
  const style = plan.generator === "exercises" ? plan.style : "problems";
  const exercises = (plan.generator === "exercises" ? plan.exerciseCount : null) ?? slots.length;
  return {
    course,
    kind: "exam",
    summary: format.basis === "annales"
      ? `${c.examCode} ${c.examName}, ${examKindLabel(c)} : ${slots.length} exercices (calcul/trace : ${categories.join(", ")}), ${format.durationMin ? `${format.durationMin} min, ` : ""}${totalPoints} pts`
      : format.summary,
    durationMin: durationOf(format),
    totalPoints,
    exercises,
    categories,
    unit: style === "essay" ? "sujet" : style === "oral" ? "question" : "exercice",
  };
}
