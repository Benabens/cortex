import { currentCourse } from "@/db/client";
import type { Archetype } from "@/lib/archetypes";

/**
 * Profil de génération PAR COURS : tous les morceaux de prompt/format spécifiques à une
 * matière (intro, structure, contrat LaTeX, archétypes, directives, ancrage visuel).
 *
 * ⚠️ Le profil cs-202 (lib/profiles/cs202.ts) renvoie EXACTEMENT les textes historiques
 * → le prompt cs-202 reste byte-identique. Les autres cours ont leur profil propre
 * (pas de \examtopo réseau ni d'inode OS forcés ; archétypes & figures de la matière).
 */
/** `matter` : le passage du sujet, sur un cours jamais préparé (lib/course-extracts). */
/** `focusBlock` : le chapitre nommé par le focus de l'étudiant que ce sujet couvre déjà (lib/coverage focusChapters). */
export type Slot = { category: string; points: number; brief: string; mold?: string | null; matter?: { src: string; text: string }; focusBlock?: string };

/** Ce que le job demande au blueprint : nombre de sujets et focus de l'étudiant (ignorés par les profils figés). */
export type BlueprintRequest = { count?: number; focus?: string };

export type CourseProfile = {
  /** Bloc de contraintes dures en tête du prompt. */
  directivesBlock(): string;
  /** Ancrage visuel (images-étalon). Vide si le cours n'en a pas. */
  visionBlock(): string;
  /** Texte des notes/study-guide ingérées (scope). */
  staffNotesText(max: number): Promise<string>;
  /** Image de la page-étalon du même type qu'un exo (vision ciblée), ou null. */
  refImageFor(category?: string, concept?: string): string | null;
  /** Contrat LaTeX (macros disponibles, conventions, grilles). */
  latexContract(): string;
  /** Archétypes de questions de la matière. */
  archetypes: Archetype[];
  /** Slots de repli (si le blueprint échoue). */
  examSlots(req?: BlueprintRequest): Promise<Slot[]>;
  /** Blueprint : slots pondérés (6 pour un profil figé, faiblesses × poids) ; un cours adaptatif suit le nombre et le focus demandés. */
  buildBlueprint(req?: BlueprintRequest): Promise<Slot[]>;
  /** Intro + structure du prompt complet (lignes). */
  promptIntroFull(): string[];
  /** Intro du prompt par lots (lignes). */
  promptIntroBatch(n: number): string[];
  /** Amorce du prompt d'un exercice ciblé (lignes). */
  exerciseLead(target: string, a: Archetype, pts: number, refImage: string | null): string[];
  /** Amorce du prompt de régénération d'un exercice (lignes). */
  regenLead(category: string | undefined, concept: string, points: number | undefined, diagnostic: string, refImage: string | null): string[];
  /** Intro courte pour drilling / vérification / correction (« Tu es … »). */
  qaIntro(): string;
  /** Niveau visé par un drill (« d'un vrai final EPFL » pour cs-202, les annales du cours sinon). */
  drillLevel(): string;
  /**
   * Guide de style d'enseignant, seulement si le cours en DÉCLARE un (cs-202) : sans lui, style
   * neutre, celui des annales du cours.
   */
  styleGuide?(category?: string): string[];
};

// Import paresseux des profils pour éviter tout cycle au chargement.
import { cs202Profile } from "@/lib/profiles/cs202";
import { algoProfile } from "@/lib/profiles/algo";
import { mlProfile } from "@/lib/profiles/ml";
import { makeGenericProfile, genericArchetypes } from "@/lib/profiles/generic";
import { DEFAULT_COURSE, tryGetCourse } from "@/lib/courses";

const PROFILES: Record<string, CourseProfile> = {
  "cs-202": cs202Profile,
  algo: algoProfile,
  ml: mlProfile,
};

// cache des profils génériques construits à la volée (onboarding zéro-code).
const GENERIC_CACHE = new Map<string, CourseProfile>();

/**
 * Profil d'un cours. Un cours ENREGISTRÉ (table `courses`) sans profil curaté
 * reçoit un PROFIL GÉNÉRIQUE à archétypes neutres (l'ADN détecté fait le reste) — il ne retombe
 * PLUS sur le profil du cours par défaut (défaut de généricité historique). Hors registre → défaut (historique).
 */
export function getProfile(courseId?: string): CourseProfile {
  const id = courseId ?? "";
  const hit = PROFILES[id];
  if (hit) return hit;
  // le profil curaté d'un cours est désormais une COLONNE (`profile_id`),
  // plus un id de cours : un cours créé depuis l'interface peut donc réutiliser un
  // profil existant, ou n'en avoir aucun (→ générique, dérivé de l'ADN des annales).
  const c = tryGetCourse(id);
  const curated = c?.profileId ? PROFILES[c.profileId] : undefined;
  if (curated) return curated;
  if (id && id !== DEFAULT_COURSE && c) {
    let g = GENERIC_CACHE.get(id);
    // adaptatif : langue de l'examen et archétypes selon le format résolu (lib/exam-format).
    if (!g) { g = makeGenericProfile(id, genericArchetypes(), { adaptive: true }); GENERIC_CACHE.set(id, g); }
    return g;
  }
  return PROFILES[DEFAULT_COURSE];
}

/** Profil du cours courant. */
export function profile(): CourseProfile {
  return getProfile(currentCourse());
}
