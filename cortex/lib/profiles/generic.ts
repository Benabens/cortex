import { q } from "@/db/q";
import type { Archetype } from "@/lib/archetypes";
import { genericRefImageFor, genericVisionBlock } from "@/lib/course-vision";
import { courseExtracts } from "@/lib/course-extracts";
import type { BlueprintRequest, CourseProfile, Slot } from "@/lib/course-profile";
import { getCourse } from "@/lib/courses";
import { annaleShapeFor, courseMaterialTitles, durationLabel, examBudgetFor, formatContextFor } from "@/lib/exam-format";
import { excludedSourceIds } from "@/lib/source-scope";
import { LATEX_FORMULA_RULE } from "@/lib/tex-rich";
import { genericDirectivesBlock, languageName, type GenericStyle } from "@/lib/profiles/generic-directives";
import { getExamDna, pickCoverage, sampleMolds } from "@/lib/exam-dna";
import { annaleBlocks, assignChapters, focusChapters, spreadOverChapters } from "@/lib/coverage";

/**
 * Profil GÉNÉRIQUE pour un cours autre que cs-202 (algo, ml, …).
 * Réutilise le FRAMEWORK (format EPFL, garde, vérif à l'aveugle, grilles \rulelines, jobs)
 * mais SANS les macros/figures/directives propres à cs-202 (pas de \examtopo réseau ni d'inode OS).
 * Les figures sont dessinées en TikZ libre selon la matière (arbres, graphes, plots…).
 */

/** Notes/study-guide du cours ingérées (toutes les notes de la DB du cours). */
async function genericStaffNotes(max: number): Promise<string> {
  let rows: { text: string }[] = [];
  try {
    // Une note hors programme ou une archive d'organisation n'est pas de la matière (lib/source-scope).
    const excluded = await excludedSourceIds();
    rows = (await q.all<{ sid: number; text: string }>(
      `SELECT s.id sid, i.text FROM items i JOIN sources s ON s.id = i.source_id
       WHERE s.type = 'note' ORDER BY s.recency_weight DESC, s.title`
    )).filter((r) => !excluded.has(Number(r.sid)));
  } catch {}
  let out = rows.map((r) => r.text).join("\n\n");
  if (out.length > max) out = out.slice(0, max) + " […]";
  return out;
}

const GENERIC_LATEX_CONTRACT = [
  `═══ FORMAT DE SORTIE : LaTeX COMPILABLE (pdflatex/tectonic), PAS de HTML ═══`,
  `\`statement_tex\` et \`solution_tex\` contiennent du LaTeX (le CORPS seulement). N'écris NI \\documentclass, NI \\usepackage, NI \\begin{document}, NI l'en-tête de question, NI l'espace réponse (le système les ajoute).`,
  `Macros disponibles (utilise-les) :`,
  `  - \\subq{1.1}{Titre de la sous-question}{16}  → en-tête de sous-question avec points.`,
  `  - \\cn{1} \\cn{2} \\cn{3}  → énumérateurs entourés ① ② ③.`,
  `  - \\rulelines{6}  → APRÈS CHAQUE sous-question : un espace-réponse ligné (choisis le nb de lignes selon la charge attendue). JAMAIS un simple blanc.`,
  `Conventions LaTeX :`,
  `  - Listes : \\begin{itemize}...\\end{itemize} ; options a) b) c) : \\begin{enumerate}[label=\\alph*)]...\\end{enumerate}.`,
  `  - Code/pseudo-code : \\begin{lstlisting} ... \\end{lstlisting}. Maths : $...$ et \\[ ... \\] (aligne avec align*).`,
  `  - ${LATEX_FORMULA_RULE}`,
  `  - Tableaux À REMPLIR : \\begin{tabular}{|l|c|c|}\\hline ... \\\\\\hline \\end{tabular} avec des \\rule{2.5cm}{0.4pt} pour les cases vides.`,
  `  - FIGURES = vraies figures TikZ adaptées à la MATIÈRE (arbres, graphes, tableaux de DP, frontières de décision, courbes de perte, schémas), PLEINE LARGEUR, centrées, légendées \\figcaption{Figure N: ...}. Dessine chaque figure toi-même en TikZ (n'utilise aucune macro de figure prédéfinie).`,
  `RÈGLES DE COMPILATION : échappe \\% \\& \\# \\_ dans le texte ; équilibre accolades/environnements ; pas de markdown ; pas d'images externes ; LaTeX qui COMPILE du premier coup.`,
].join("\n");

/**
 * LA STRUCTURE DE L'ANNALE MODÈLE dans la consigne de génération, quand son PDF l'a montrée
 * (lib/exam-format annaleShapeFor, lue par le code) ; vide sinon (la consigne reste celle d'avant,
 * à l'octet près). Sous-questions a) b) c) continues : UN seul niveau, numérotées à la suite,
 * l'énoncé intercalé entre elles, jamais une liste a) b) c) dans une sous-question (PHYS-114,
 * 01/01/2027 : « a) » seul sur sa ligne puis « a) b) c) »). Autant de sous-questions par exercice
 * que l'annale ; ses points. Prime sur les fourchettes générales (« 4-7 sous-questions »).
 */
export function annaleShapeLines(courseId: string): string[] {
  const shape = annaleShapeFor(courseId);
  if (!shape) return [];
  const out: string[] = [];
  if (shape.subqLabel && shape.subqLabel !== "N.k") {
    out.push(
      `  - Sous-questions sur UN SEUL niveau, numérotées à la suite dans l'exercice : \\subq{N.1}{…}{pts}, \\subq{N.2}{…}{pts}… (le rendu les imprime ${shape.subqLabel === "i)" ? "i), ii), iii)" : shape.subqLabel === "(a)" ? "(a), (b), (c)" : "a), b), c)"} comme l'annale). JAMAIS de liste \\begin{enumerate} de sous-questions dans une \\subq, ni d'étiquettes a) b) c) écrites à la main : chaque question est sa propre \\subq.`,
      `  - L'énoncé s'intercale entre les questions, comme dans l'annale : une donnée nouvelle (hypothèse, changement de situation) s'écrit en une phrase ENTRE deux \\subq, là où elle sert.`,
    );
  }
  if (shape.subqs?.length) {
    const list = shape.subqs.join(", ");
    out.push(`  - Autant de sous-questions que les exercices de l'annale (${list}) : chaque exercice en a entre ${Math.min(...shape.subqs)} et ${Math.max(...shape.subqs)}. Cette règle prime sur toute autre fourchette de sous-questions.`);
  }
  if (out.length) out.push(`  - Les points des \\subq d'un exercice font exactement les points de l'exercice.`);
  return out.length ? [`═══ STRUCTURE DE L'ANNALE MODÈLE (lue dans son PDF) ═══`, ...out] : [];
}

/**
 * ARCHÉTYPES NEUTRES pour un cours SANS module d'archétypes dédié : le squelette
 * minimal (un exercice d'examen creusé) — AUCUN contenu de matière. Tout le « caractère » du cours
 * (moules, figures, texture, style) vient alors de l'ADN détecté depuis SES annales.
 * = onboarding ZÉRO-CODE : ajouter un cours dans lib/courses.ts + déposer ses annales suffit.
 */
export function genericArchetypes(): Archetype[] {
  return [
    {
      id: "exam-exercise",
      category: "General",
      concept: "exercice d'examen du cours (artefact concret creusé par sous-questions)",
      structure: "UN artefact concret (problème, instance, jeu de données, programme, système) creusé par 4-6 sous-questions en escalier qui testent les interactions entre concepts.",
      grid: "espace de réponse ligné (\\rulelines) ou tableau à remplir selon la charge",
      figure: "si la question s'y prête : figure TikZ ou FIGURE SPEC (plot) dans l'idiome des annales du cours",
      trap: "un cas-limite/une idée fausse RÉELLE du cours (dérivée des annales), ré-instanciée sur le setup",
      weight: 1,
      topics: [],
    },
  ];
}

/**
 * ARCHÉTYPES DES MATIÈRES NON-STEM (SHS, droit, gestion…) : la question part
 * d'un élément précis du cours (conditions d'une définition, résultat d'étude,
 * tension entre acteurs) et se corrige avec une GRILLE. Aucun contenu de
 * matière : le cours apporte les notions, l'ADN de ses annales le style.
 */
const CONCEPT_CONDITIONS: Archetype = {
  id: "concept-conditions",
  category: "Compréhension",
  concept: "compréhension fine d'une notion : ses conditions de définition mises à l'épreuve",
  structure: "une situation inédite où UNE seule condition de la définition d'une notion du cours change (ou manque) ; 2-3 sous-questions : la notion s'applique-t-elle encore ? quelle condition fait basculer ? que deviendrait la conclusion si… ? Réponses JUSTIFIÉES par les conditions, pas par le nom de la notion.",
  grid: "espace de réponse ligné (\\rulelines) ; corrigé avec GRILLE (critères + points)",
  figure: "aucune, sauf un tableau court si le cours en utilise",
  trap: "un cas qui ressemble à la notion mais viole une condition précise de sa définition (même mesure, une condition change)",
  weight: 1,
  topics: [],
};

const STUDY_EVIDENCE: Archetype = {
  id: "study-evidence",
  category: "Résultats d'études",
  concept: "lecture critique d'un résultat d'étude du cours (auteurs, chiffres, conditions)",
  structure: "un résultat d'étude ou un chiffre PRÉCIS cité dans le cours, reformulé dans un court énoncé (dont une affirmation abusive) ; sous-questions : ce que l'étude montre exactement, ce qu'elle ne permet PAS de conclure (corrélation/causalité, population, condition), une application juste.",
  grid: "espace de réponse ligné (\\rulelines) ; corrigé avec GRILLE (critères + points)",
  figure: "aucune",
  trap: "le bon résultat attribué à la mauvaise étude, inversé, ou sur-généralisé au-delà de ses conditions",
  weight: 1,
  topics: [],
};

const ARGUMENTATION: Archetype = {
  id: "argumentation-essay",
  category: "Argumentation",
  concept: "question d'argumentation / essai : une thèse discutable tirée du cours",
  structure: "une question DISCUTABLE (pas de réponse unique) reliant au moins deux séances du cours ; consigne de longueur ; l'étudiant construit une thèse, des arguments appuyés sur des notions et études PRÉCISES du cours, un contre-argument et une conclusion nuancée.",
  grid: "GRILLE DE CORRECTION explicite : thèse claire, mobilisation exacte des notions (conditions), références précises (études, chiffres), contre-argument traité, structure — avec points par critère",
  figure: "aucune",
  trap: "la réponse facile qui récite les définitions sans les articuler ni discuter leurs limites",
  weight: 1,
  topics: [],
};

const TEXT_CRITIQUE: Archetype = {
  id: "text-critique",
  category: "Critique de texte",
  concept: "critique d'un court texte (analyse d'un tiers, extrait d'article, réponse d'IA) contenant des erreurs",
  structure: "un texte INÉDIT de 120-200 mots qui analyse une situation avec les notions du cours et contient 2-3 erreurs plausibles (notion mal appliquée, condition oubliée, résultat d'étude déformé, causalité abusive) ; l'étudiant les repère, les corrige avec le cours et propose une version juste.",
  grid: "GRILLE : chaque erreur repérée et corrigée (points), justification par le cours, qualité de la version corrigée",
  figure: "aucune",
  trap: "une erreur subtile (bonne notion, mauvaise condition) mêlée à une erreur visible",
  weight: 1,
  topics: [],
};

const ORAL_QUESTION: Archetype = {
  id: "oral-question",
  category: "Oral",
  concept: "question d'oral avec relances de l'examinateur",
  structure: "une question principale ouverte sur un thème du cours + 2-3 RELANCES (contre-exemple, limite d'une notion, lien avec une autre séance) ; le corrigé donne les attendus de chaque étape.",
  grid: "GRILLE : attendus de la réponse principale et de chaque relance, points par élément",
  figure: "aucune",
  trap: "une relance qui fait tomber la réponse récitée (cas où la notion ne s'applique plus)",
  weight: 1,
  topics: [],
};

/** Archétypes d'un cours sans profil curaté, selon le style de son examen. */
export function genericArchetypesFor(style: GenericStyle): Archetype[] {
  if (style === "essay") return [ARGUMENTATION, TEXT_CRITIQUE];
  if (style === "oral") return [ORAL_QUESTION];
  if (style === "humanities") return [CONCEPT_CONDITIONS, STUDY_EVIDENCE, TEXT_CRITIQUE, ARGUMENTATION];
  return genericArchetypes();
}

/** Style des sujets d'un cours : essai et oral suivent le format ; sinon la discipline décide. */
export function genericStyleFor(courseId: string): GenericStyle {
  const f = formatContextFor(courseId);
  if (f.kind === "essay") return "essay";
  if (f.kind === "oral") return "oral";
  return f.discipline === "humanities" ? "humanities" : "problems";
}

/** Nombre de sujets par défaut d'un examen à exercices générique (jamais un slot unique). */
const STYLE_SLOTS: Record<GenericStyle, number> = { problems: 4, humanities: 4, essay: 2, oral: 3 };

/**
 * Partage un barème entre des sujets selon leurs poids, par multiples de 5 quand il le permet
 * (plus fort reste, à égalité le premier) : la somme est exactement le total. 180 en 4 sujets égaux
 * → 45 chacun, et 35, 35, 30, 30, 25, 25 restent tels quels, comme avant ; 75 en 4 → 20, 20, 20, 15.
 */
export function splitPoints(total: number, weights: number[]): number[] {
  const n = weights.length;
  if (!n) return [];
  const sum = weights.reduce((s, w) => s + w, 0);
  const unit = total >= 5 * n ? 5 : 1;
  const units = Math.floor(total / unit);
  const exact = weights.map((w) => (units * w) / sum);
  const out = exact.map(Math.floor);
  const order = exact.map((e, i) => ({ i, frac: e - Math.floor(e) })).sort((a, b) => b.frac - a.frac || a.i - b.i);
  let rest = units - out.reduce((s, x) => s + x, 0);
  for (let k = 0; rest > 0; k = (k + 1) % n, rest--) out[order[k].i]++;
  const pts = out.map((u) => u * unit);
  pts[0] += total - units * unit;
  return pts;
}

/** Passage donné à chaque sujet d'un cours jamais préparé. */
const EXTRACT_CHARS = 1_800;

/**
 * Thème d'un sujet. `focusBlock` : le chapitre nommé par le focus de l'étudiant qu'il couvre ;
 * `focusRest` : il porte un bloc nommé qu'aucun chapitre n'a reconnu (le focus en entier pour thème).
 */
type Theme = { label: string; focusBlock?: string; focusRest?: boolean };

/**
 * Notions à couvrir, une par sujet : notions du programme, sinon titres des sources de cours.
 * Un examen écrit de n sujets couvre d'abord n chapitres DIFFÉRENTS, par poids décroissant, avant
 * d'en doubler un (lib/coverage spreadOverChapters) : PHYS-114, job 23 du 27/12, les deux notions
 * les plus lourdes, toutes deux d'électrostatique, passaient avant « Force magnétique et
 * induction » (16,9 %). Un focus qui nomme plusieurs chapitres les sert en premier. Sans au moins
 * deux chapitres, les notions par poids (pickCoverage), comme avant.
 */
async function coverageThemes(n: number, focus: string): Promise<Theme[]> {
  type Row = { label: string; method: string | null; weight: number | null; chapterId?: number | null };
  const order = `ORDER BY exam_weight DESC, exam_count DESC, label`;
  let rows: Row[] = [];
  try {
    rows = await q.all<Row>(`SELECT label, method, exam_weight AS weight, plan_chapter_id AS "chapterId" FROM topics ${order}`);
  } catch {
    // Base antérieure au plan de cours : libellés et poids seuls.
    try { rows = await q.all<Row>(`SELECT label, method, exam_weight AS weight FROM topics ${order}`); } catch {}
  }
  if (!rows.length) return pickCoverage(await courseMaterialTitles(), n).map((label) => ({ label }));
  const topics = await assignChapters(rows.map((r) => ({ label: r.label, method: r.method, weight: Number(r.weight ?? 0), chapterId: r.chapterId ?? null }))).catch(() => []);
  const { chapters: named, unmatched } = focus ? focusChapters(topics, focus) : { chapters: [], unmatched: 0 };
  // Chapitres voisins qui font un seul exercice de l'annale modèle : un bloc (lib/coverage annaleBlocks).
  const blocks = await annaleBlocks(topics).catch(() => []);
  const spread = spreadOverChapters(topics, n, { prefer: named, blocks });
  if (spread) {
    const themes: Theme[] = spread.map((t) => ({ label: t.label, ...(t.chapter && named.includes(t.chapter) ? { focusBlock: t.chapter } : {}) }));
    // Blocs nommés mais non reconnus : les derniers sujets libres les prennent, avec le focus pour thème.
    for (let i = themes.length - 1, left = unmatched; i >= 0 && left > 0; i--) {
      if (themes[i].focusBlock) continue;
      themes[i] = { label: focus, focusBlock: focus, focusRest: true };
      left--;
    }
    return themes;
  }
  return pickCoverage(rows.map((r) => r.label), n).map((label) => ({ label }));
}

/**
 * Construit un profil générique à partir des archétypes d'un cours.
 *
 * La fiche du cours est lue À L'USAGE, pas ici : depuis que les cours vivent en
 * base, ce module est évalué (via lib/profiles/algo|ml) avant que le cache des
 * cours ne soit rempli — une lecture immédiate ferait échouer le CHARGEMENT de
 * toute route important le moteur. Les textes produits, eux, sont inchangés.
 */
export function makeGenericProfile(courseId: string, archetypes: Archetype[], opts: { adaptive?: boolean } = {}): CourseProfile {
  const c = () => getCourse(courseId);
  // Sans code ni établissement, « l'équipe enseignante de  Data Structures () » laissait le modèle combler le trou.
  const matiere = () => [c().examCode, c().examName].map((x) => x.trim()).filter(Boolean).join(" ") + (c().university.trim() ? ` (${c().university.trim()})` : "");
  // Profil CURATÉ (algo, ml) : ses archétypes, et l'anglais de ses annales — inchangés.
  // Profil ADAPTATIF (cours créé sans profil) : langue et archétypes selon le format résolu.
  const adaptive = !!opts.adaptive;
  const style = (): GenericStyle => (adaptive ? genericStyleFor(courseId) : "problems");
  const language = () => (adaptive ? formatContextFor(courseId).language : "en");
  const LANG = () => languageName(language())[0];
  const currentArchetypes = () => (adaptive ? genericArchetypesFor(style()) : archetypes);

  /**
   * Cours adaptatif : N sujets (selon le style), archétypes en rotation, chacun
   * sur une notion DIFFÉRENTE du programme — plus jamais un slot unique qui
   * absorbe tout l'examen.
   */
  const adaptiveSlots = async (opts: BlueprintRequest = {}): Promise<Slot[]> => {
    const st = style();
    const archs = genericArchetypesFor(st);
    // Le nombre demandé, sinon celui du style : chaque sujet a sa notion (plus de sujets recopiés en boucle).
    const n = opts.count && opts.count > 0 ? Math.min(12, Math.floor(opts.count)) : STYLE_SLOTS[st];
    // Cours jamais préparé : un passage par sujet, à la place de notions qu'il n'a pas.
    const extracts = await courseExtracts(n, EXTRACT_CHARS);
    const themes = extracts.length ? [] : await coverageThemes(n, (opts.focus ?? "").trim());
    const dna = st === "problems" ? await getExamDna().catch(() => null) : null;
    const molds = sampleMolds(dna, n, {
      only: ["proof_analysis", "derivation", "design", "applied_scenario", "formula_computation", "code_trace", "table_fill", "figure_reading"],
    });
    const pts = splitPoints(examBudgetFor(courseId).points, Array(n).fill(1));
    return Array.from({ length: n }, (_, i) => {
      const a = archs[i % archs.length];
      const theme = themes.length ? themes[i % themes.length] : null;
      const extract = extracts.length ? extracts[i % extracts.length] : null;
      return {
        category: a.category,
        points: pts[i],
        mold: molds[i] ?? null,
        ...(extract ? { matter: { src: extract.src, text: extract.text } } : {}),
        ...(theme?.focusBlock ? { focusBlock: theme.focusBlock } : {}),
        brief: [
          `ARCHÉTYPE « ${a.id} » — ${a.concept}.`,
          theme?.focusRest
            ? `THÈME : « ${theme.label} » (demande de l'étudiant : un bloc qu'il y nomme et qu'aucun autre sujet ne couvre ; jamais une forme ni un nombre de questions).`
            : theme ? `THÈME : « ${theme.label} » (une notion différente pour chaque sujet).` : null,
          extract ? `THÈME : « ${extract.label} » (une notion précise de cet extrait de la MATIÈRE, dont l'exercice prend le nom, jamais « ${extract.label} »).` : null,
          `Construction : ${a.structure}`,
          `Grille de réponse : ${a.grid}.`,
          `Figure : ${a.figure}.`,
          `PIÈGE à inclure (ré-instancié sur TON setup, pas recopié) : ${a.trap}.`,
        ].filter(Boolean).join(" "),
      };
    });
  };

  const slotsFromArchetypes = async (opts: BlueprintRequest = {}): Promise<Slot[]> => {
    if (adaptive) return adaptiveSlots(opts);
    // 6 slots (ou moins) : archétypes triés par poids × boost faiblesses (boucle de rétroaction des faiblesses),
    // points dégressifs ≈ le barème de l'examen (180 pour un final de 3 h : 35, 35, 30, 30, 25, 25).
    let hay = "";
    try {
      hay = (await q.all<{ topic: string; description: string | null }>(
        `SELECT topic, description FROM weaknesses ORDER BY severity DESC LIMIT 10`
      ))
        .map((w) => `${w.topic} ${w.description ?? ""}`)
        .join(" ")
        .toLowerCase();
    } catch {}
    const boost = (a: Archetype) => (a.topics.some((t) => hay.includes(t)) ? 1.5 : 1);
    const sorted = [...archetypes].sort((a, b) => b.weight * boost(b) - a.weight * boost(a));
    const picks = sorted.slice(0, 6);
    // Poids des créneaux d'un final de 3 h : leur part du barème de l'examen (moins de 6 sujets : leur part seulement).
    const weights = [35, 35, 30, 30, 25, 25].slice(0, picks.length);
    const pts = splitPoints(Math.round((examBudgetFor(courseId).points * weights.reduce((s, w) => s + w, 0)) / 180), weights);
    // MOULES échantillonnés proportionnellement à l'ADN détecté du cours
    // (moules « ouverts » : un exam d'exercices n'a pas de statement_truefalse). Sans ADN → null.
    const dna = await getExamDna().catch(() => null);
    const molds = sampleMolds(dna, picks.length, {
      only: ["proof_analysis", "derivation", "design", "applied_scenario", "formula_computation", "code_trace", "table_fill", "figure_reading"],
    });
    return picks.map((a, i) => ({
      category: a.category,
      points: pts[i] ?? 20,
      mold: molds[i] ?? null,
      brief: [
        `ARCHÉTYPE « ${a.id} » — ${a.concept}.`,
        `Construction : ${a.structure}`,
        `Grille de réponse : ${a.grid}.`,
        `Figure : ${a.figure}.`,
        `PIÈGE à inclure (ré-instancié sur TON setup, pas recopié) : ${a.trap}.`,
      ].join(" "),
    }));
  };

  /** Principe de construction d'un sujet, selon le style (le texte « problems » est l'historique). */
  const principle = () =>
    style() === "problems"
      ? `UN artefact concret creusé par des sous-questions \\subq{N.M}{...}{pts} en escalier qui testent les INTERACTIONS, avec AU MOINS UN VRAI PIÈGE et des NOMBRES NON RONDS.`
      : `UN élément PRÉCIS du cours (notion et conditions de sa définition, résultat d'étude, tension entre acteurs) à MOBILISER pour justifier, nuancer ou critiquer — sous-questions \\subq{N.M}{...}{pts}, et une GRILLE de correction dans le corrigé.`;
  /** Barème et durée de l'examen, et seuil d'une « grosse question » (25 points sur 180). */
  const budget = () => {
    const b = examBudgetFor(courseId);
    return { ...b, line: `~${b.points} points au total, ${durationLabel(b.minutes)}.`, big: Math.max(5, Math.round((b.points * 25) / 180 / 5) * 5) };
  };
  const kindLabel = () => ({ problems: "exercices", humanities: "questions", essay: "sujets d'essai", oral: "questions d'oral" })[style()];

  return {
    directivesBlock: () => genericDirectivesBlock(matiere(), language(), style()),
    visionBlock: genericVisionBlock, // images-étalon rendues depuis les vrais examens du cours
    staffNotesText: genericStaffNotes,
    refImageFor: genericRefImageFor,
    latexContract: () => [GENERIC_LATEX_CONTRACT, ...annaleShapeLines(courseId)].join("\n"),
    get archetypes() { return currentArchetypes(); },
    examSlots: slotsFromArchetypes,
    buildBlueprint: slotsFromArchetypes,
    promptIntroFull: () => style() === "problems" ? [
      `Tu es l'équipe enseignante de ${matiere()}.`,
      `Tu rédiges un examen INÉDIT, EN ${LANG()}, indiscernable d'un vrai examen de ${c().examName} : même niveau et même format que ses annales. Les CONTRAINTES DURES ci-dessus priment sur tout.`,
      ``,
      `═══ STRUCTURE ═══`,
      `Plusieurs exercices indépendants, notés séparément, ${budget().line}`,
      `PRINCIPE : chaque grosse question (≥${budget().big} pts) = UN artefact concret (un problème, une instance, un jeu de données, un algorithme) creusé par 4-7 sous-questions \\subq{N.M}{...}{pts} EN ESCALIER (difficulté croissante) qui testent les INTERACTIONS entre concepts, avec AU MOINS UN VRAI PIÈGE (cas-limite) et des nombres NON RONDS. Profondeur > largeur.`,
    ] : [
      `Tu es l'équipe enseignante de ${matiere()}.`,
      `Tu rédiges un examen INÉDIT, EN ${LANG()}, indiscernable d'un vrai examen de ${c().examName}. Les CONTRAINTES DURES ci-dessus priment sur tout.`,
      ``,
      `═══ STRUCTURE ═══`,
      `Plusieurs ${kindLabel()} indépendants, chacun sur une notion différente du programme, ${budget().line}`,
      `PRINCIPE : ${principle()}`,
    ],
    promptIntroBatch: (n: number) => style() === "problems" ? [
      `Tu es l'équipe enseignante de ${matiere()}. Tu rédiges ${n} exercices INÉDITS, EN ${LANG()}, d'un examen indiscernable d'un vrai examen de ${c().examName} (${budget().line.slice(1, -1)}).`,
      `PRINCIPE : chaque exercice = ${principle()}`,
    ] : [
      `Tu es l'équipe enseignante de ${matiere()}. Tu rédiges ${n} ${kindLabel()} INÉDITS, EN ${LANG()}, d'un examen indiscernable d'un vrai examen de ${c().examName} (${budget().line.slice(1, -1)}).`,
      `PRINCIPE : chaque sujet = ${principle()}`,
    ],
    exerciseLead: (target: string, a: Archetype, pts: number, _refImage: string | null) => [
      `Tu rédiges UN SEUL ${style() === "problems" ? `exercice d'examen de ${matiere()}` : `sujet d'examen de ${matiere()}`} EN ${LANG()}, qualité examen, CIBLÉ sur : « ${target} ».`,
      `Archétype à RÉ-INSTANCIER (ne recopie pas) : ${a.concept}. Construction : ${a.structure} Grille de réponse : ${a.grid}. Figure : ${a.figure}. PIÈGE à inclure : ${a.trap}.`,
      style() === "problems"
        ? `Barème ~${pts} points. UN artefact concret creusé par des sous-questions \\subq{N.M}{...}{pts} en escalier, NOMBRES NON RONDS.`
        : `Barème ~${pts} points. ${principle()}`,
    ],
    regenLead: (category: string | undefined, concept: string, points: number | undefined, diagnostic: string, _refImage: string | null) => [
      `Régénère UN SEUL ${style() === "problems" ? `exercice d'examen de ${matiere()}` : `sujet d'examen de ${matiere()}`} EN ${LANG()}, catégorie « ${category} », concept proche de « ${concept} », barème ${points} points.`,
      `La version précédente a ce PROBLÈME à corriger : ${diagnostic}`,
      `Applique le PRINCIPE : ${principle()}`,
    ],
    qaIntro: () => `Tu es l'équipe enseignante de ${matiere()}.`,
    drillLevel: () => `des vrais examens du cours (ses annales)`,
  };
}
