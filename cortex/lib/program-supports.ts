/**
 * SÉRIES ET CHAPITRES LUS EN ENTIER pour la carte d'examen (lib/program, analyse résumée), puis
 * CONTRÔLE DE COUVERTURE sans modèle.
 *
 * Avant (23/12/2026) : chaque support recevait max(300, budget / n) caractères, lus dans l'ordre,
 * puis la lecture s'arrêtait au budget. Avec 14 séries et leurs 14 corrigés (sources à part
 * entière), les séries 11 à 14 n'étaient jamais lues : le thème de la dernière série et du dernier
 * chapitre (équations aux dérivées partielles) n'entrait dans aucune notion, sans que rien ne le dise.
 *
 * Désormais : aucun support n'est abandonné. Chaque énoncé (série) ou chapitre (support du cours,
 * découpé à ses en-têtes « Chapitre n ») a sa part égale du budget, son titre et son repère
 * (`[S14]`, `[P7]`) toujours présents, ses exercices ou sa table des matières d'abord ; les corrigés
 * n'ont que ce qui reste. Le modèle cite, pour chaque notion, les repères où il l'a lue ; un repère
 * qu'aucune notion ne cite est un thème du programme non couvert, signalé tel quel.
 * Module pur : aucune base, aucun modèle.
 */
import { fairBudgets, fairSamples, spreadSample, splitExercises } from "@/lib/annale-exercises";

export type SupportKind = "series" | "chapter" | "section";
/** Ce que `readSupports` lit comme unité : une série ou un chapitre (une section est citée, jamais lue seule). */
export type ReadKind = Exclude<SupportKind, "section">;

/**
 * Un support tel que montré au modèle : clé stable (rangée en base), repère du prompt, titre lisible.
 * Une section a pour clé `<clé du chapitre>#<n>` et pour repère `<repère du chapitre>.<n>` (« P6.2 »).
 */
export type ShownSupport = { key: string; mark: string; kind: SupportKind; title: string; unchecked?: true };

/**
 * `unchecked` : un document d'appui (note de l'étudiant, document fourre-tout qui n'est pas une feuille
 * d'exercices) : lu et citable comme les autres, jamais un thème du programme à couvrir (`checkedSupports`).
 */
export type SupportDoc = { sid: number; title: string; text: string; solution: boolean; unchecked?: boolean };

/** En-têtes de chapitre en début de ligne : « Chapitre 3 », « Chapter III », « Lecture 7 », « Partie 2 ». */
const CHAPTER_HEAD = /^[\s#*>•\-–—|]*(?:chapitre|chapter|chap\.|kapitel|capitolo|cap[ií]tulo|partie|part|lecture|le[çc]on|lesson|cours)\s*(\d{1,2}|[IVX]{1,5})(?![\p{L}\d])/iu;

const ROMAN: Record<string, number> = { I: 1, V: 5, X: 10 };
const numberOf = (s: string) => {
  if (/^\d+$/.test(s)) return Number(s);
  const r = s.toUpperCase();
  let n = 0;
  for (let k = 0; k < r.length; k++) {
    const v = ROMAN[r[k]] ?? 0;
    n += v < (ROMAN[r[k + 1]] ?? 0) ? -v : v;
  }
  return n;
};

/**
 * Les chapitres d'un support (polycopié), d'après ses en-têtes numérotés à la suite (1, 2, 3… : un
 * « voir le chapitre 2 » plus loin ou un pied de page répété ne coupe rien). Moins de deux : [] (le
 * support est un seul chapitre). Le texte avant le premier en-tête (page de titre, table des
 * matières, avant-propos) n'est dans aucun chapitre : il ferait passer le chapitre 1 pour lu sur sa
 * seule table.
 *
 * QUAND LA NUMÉROTATION REPART À 1, on compare les deux suites entre elles (longueur moyenne de leurs
 * blocs, sans le dernier, qui court jusqu'à la fin du texte ou à la suite d'après), jamais à un seuil
 * fixe : une table des matières, même détaillée (14 sous-sections par chapitre), a des blocs
 * nettement plus courts que le corps qu'elle annonce.
 *  - la nouvelle suite a des blocs nettement plus longs : la précédente était la table, on repart du corps ;
 *  - nettement plus courts : c'est une table placée en fin (ou un rappel), on l'ignore ;
 *  - comparables : une nouvelle partie (Partie I : chapitres 1-3, Partie II : chapitres 1-3), on garde les deux.
 * Un « Chapitre 1 » isolé (pied de page, rappel) ne forme pas une suite et ne coupe rien.
 */
const PART_RATIO = 2;

type Head = { line: number; n: number };

export function splitChapters(text: string): { title: string; text: string }[] {
  const lines = text.split("\n");
  // Longueur cumulée : le texte entre deux lignes se lit sans reparcourir le tableau.
  const at: number[] = [0];
  for (const l of lines) at.push(at[at.length - 1] + l.length + 1);
  /** Longueur moyenne des blocs d'une suite, le dernier exclu ; null s'il n'y en a aucun à mesurer. */
  const meanBlock = (run: Head[]) => (run.length < 2 ? null : (at[run[run.length - 1].line] - at[run[0].line]) / (run.length - 1));

  let kept: Head[] = []; // parties déjà closes
  let cur: Head[] = []; // suite en cours
  let next: Head[] = []; // suite qui a redémarré à 1 pendant que `cur` continue possiblement
  /** `next` a au moins deux en-têtes : décider entre `cur` et elle. */
  const resolve = () => {
    const a = meanBlock(cur);
    const b = meanBlock(next);
    if (a === null || b === null || b >= a * PART_RATIO) cur = next; // cur : table (ou simple mention) ; on repart du corps
    else if (b * PART_RATIO > a) { kept = kept.concat(cur); cur = next; } // longueurs comparables : une nouvelle partie
    // sinon : next est plus courte que cur, table en fin ou rappel : ignorée
    next = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const m = CHAPTER_HEAD.exec(lines[i]);
    if (!m || lines[i].trim().length > 120) continue;
    const n = numberOf(m[1]);
    const head = { line: i, n };
    const afterCur = cur.length ? n === cur[cur.length - 1].n + 1 : n === 1;
    const afterNext = next.length > 0 && n === next[next.length - 1].n + 1;
    // Les deux suites pourraient continuer : la redémarrée l'emporte dès qu'elle a deux en-têtes (c'est le corps).
    if (afterNext && (!afterCur || next.length >= 2)) next.push(head);
    else if (afterCur) cur.push(head);
    else if (n === 1) {
      if (next.length >= 2) resolve();
      next = [head];
    }
  }
  if (next.length >= 2) resolve();
  const heads = kept.concat(cur);
  if (heads.length < 2) return [];
  return heads.map((h, k) => ({
    title: lines[h.line].replace(/^[\s#*>•\-–—|]+/, "").trim().slice(0, 120),
    text: lines.slice(h.line, heads[k + 1]?.line ?? lines.length).join("\n").trim(),
  }));
}

/** Une ligne de titre (table des matières) : « 3.2 Séries de Fourier », « Section 4 », court. */
const OUTLINE_LINE = /^\s*(?:\d{1,2}(?:\.\d{1,2}){0,2}\.?\s+\p{Lu}|(?:chapitre|chapter|section|partie|part|lecture|le[çc]on|kapitel)\s+\d)/iu;

/** Les lignes de titre d'un texte, dans l'ordre, sans doublon, en `max` caractères au plus. */
export function outline(text: string, max: number): string {
  const seen = new Set<string>();
  const out: string[] = [];
  let used = 0;
  for (const raw of text.split("\n")) {
    const l = raw.trim();
    if (l.length > 90 || !OUTLINE_LINE.test(l) || seen.has(l)) continue;
    if (used + l.length + 3 > max) break;
    seen.add(l);
    out.push(l);
    used += l.length + 3;
  }
  return out.join(" · ");
}

/** Une section numérotée sur deux niveaux, seule sur sa ligne : « 6.2 Équations aux dérivées partielles ». */
const SECTION_LINE = /^\s*(\d{1,2})\.(\d{1,2})\.?\s+(\p{Lu}.*)$/u;
/** Au-delà, la liste des sections ne tient plus dans l'en-tête d'un chapitre : le chapitre seul porte le repère. */
const MAX_SECTIONS = 12;

/**
 * Les sections d'un chapitre, d'après ses titres numérotés « n.m Titre », dans l'ordre de leur numéro
 * à leur première apparition, chacune sous sa DERNIÈRE ligne (l'en-tête du corps, pas la ligne de la
 * table des matières qui porte points de conduite et numéro de page). Seul le numéro de chapitre le
 * plus fréquent compte : un « 2.1 » cité dans le chapitre 6 n'en est pas une section. Moins de deux,
 * ou plus de MAX_SECTIONS : [] (le chapitre est l'unité citée).
 */
export function chapterSections(text: string): string[] {
  const found: { major: string; num: string; line: string }[] = [];
  for (const raw of text.split("\n")) {
    const l = raw.trim();
    const m = l.length <= 90 ? SECTION_LINE.exec(l) : null;
    if (!m) continue;
    const num = `${m[1]}.${m[2]}`;
    const prev = found.find((x) => x.num === num);
    if (prev) prev.line = l;
    else found.push({ major: m[1], num, line: l });
  }
  const freq = new Map<string, number>();
  for (const x of found) freq.set(x.major, (freq.get(x.major) ?? 0) + 1);
  const major = [...freq.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  const out = found.filter((x) => x.major === major).map((x) => x.line);
  return out.length >= 2 && out.length <= MAX_SECTIONS ? out : [];
}

/**
 * Le texte d'un chapitre coupé à ses sections : l'introduction, puis chaque section depuis son titre.
 * Le titre d'une section est cherché seul sur sa ligne, à sa DERNIÈRE occurrence (une table des
 * matières le répète avant le corps) ; titres introuvables ou dans le désordre : null (pas de coupe).
 */
function splitAtSections(text: string, sections: string[]): { intro: string; parts: string[] } | null {
  const lines = text.split("\n").map((l) => l.trim());
  const at = sections.map((t) => lines.lastIndexOf(t));
  if (at.some((i, k) => i < 0 || (k > 0 && i <= at[k - 1]))) return null;
  const raw = text.split("\n");
  return { intro: raw.slice(0, at[0]).join("\n").trim(), parts: at.map((i, k) => raw.slice(i, at[k + 1] ?? raw.length).join("\n").trim()) };
}

/** Corps d'un chapitre en `n` caractères : sa table des matières (un tiers au plus), puis tout son texte échantillonné. */
function chapterBody(text: string, n: number, sections: { mark: string; line: string }[] = []): string {
  // Chapitre à sections : chacune à part égale, sous son repère (comme les exercices d'une série).
  const split = sections.length ? splitAtSections(text, sections.map((x) => x.line)) : null;
  if (split) {
    const texts = [split.intro, ...split.parts];
    const marks = ["", ...sections.map((x) => `[${x.mark}] `)];
    const shares = fairBudgets(texts.map((t) => t.length), Math.max(0, n - marks.reduce((m, x) => m + x.length + 1, 0)));
    return texts.map((t, k) => (t ? `${marks[k]}${sample(t, shares[k])}` : "")).filter(Boolean).join("\n");
  }
  if (text.length <= n) return text;
  const toc = outline(text, Math.floor(n / 3));
  return toc ? `${toc}\n${sample(text, Math.max(0, n - toc.length - 1))}` : sample(text, n);
}

/**
 * `n` caractères d'un texte : son début quand la part est petite (le titre et la première phrase
 * disent le thème ; quatre fenêtres de vingt caractères ne disent rien), réparti sur tout le texte sinon.
 */
const SPREAD_MIN = 600;
const sample = (text: string, n: number) => (n < SPREAD_MIN ? text.slice(0, Math.max(0, n)).trim() : spreadSample(text, n));

/**
 * Corps d'une série en `n` caractères : chaque exercice à part égale, son en-tête et son début d'abord,
 * sous son repère (`marks`, ceux de `seriesExercises`) quand la série en a.
 */
function seriesBody(text: string, n: number, marks: string[] = []): string {
  const exos = splitExercises(text);
  if (marks.length && marks.length === exos.length) {
    const heads = marks.map((m) => `[${m}] `);
    const parts = fairBudgets(exos.map((e) => e.text.length), Math.max(0, n - heads.reduce((s, h) => s + h.length + 1, 0)));
    return exos.map((e, k) => `${heads[k]}${sample(e.text, parts[k])}`).join("\n");
  }
  if (exos.length < 2 || text.length <= n) return sample(text, n);
  const parts = fairBudgets(exos.map((e) => e.text.length), Math.max(0, n - exos.length));
  return exos.map((e, k) => sample(e.text, parts[k])).join("\n");
}

/**
 * Les exercices d'une série, citables chacun (« [S14.2] ») : le thème net d'une série est dans ses énoncés,
 * pas dans son titre (« Série 14 »). Moins de deux, ou plus de MAX_SECTIONS : [] (la série est l'unité citée).
 */
function seriesExercises(text: string) {
  const exos = splitExercises(text);
  return exos.length >= 2 && exos.length <= MAX_SECTIONS ? exos : [];
}

/** Ce qu'un exercice dit de son thème : son titre et la première ligne de son énoncé (« Exercice 2 : Montrer que T est une distribution. »). */
function exerciseTheme(text: string): string {
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  const head = (lines[0] ?? "").replace(/[\s.:]+$/, "");
  const rest = lines[1] ?? "";
  const theme = rest ? `${head} : ${rest}` : head;
  return theme.length > 120 ? `${theme.slice(0, 119)}…` : theme;
}

/**
 * Le texte des supports d'un `kind` pour le prompt, et la liste des supports montrés. Énoncés (ou
 * chapitres) d'abord, chacun à part égale de `budget` (un court rend le reste aux autres), sous son
 * titre et son repère ; jamais abandonné : au pire, titre et repère seuls. Les corrigés se partagent
 * ensuite ce qui reste du budget, sans repère (ils redisent les exercices déjà lus).
 */
export function readSupports(docs: SupportDoc[], kind: ReadKind, budget: number): { text: string; shown: ShownSupport[] } {
  const prefix = kind === "series" ? "S" : "P";
  const units: { key: string; title: string; text: string; unchecked: boolean }[] = [];
  for (const d of docs.filter((x) => !x.solution)) {
    const parts = kind === "chapter" ? splitChapters(d.text) : [];
    const unchecked = !!d.unchecked;
    if (parts.length) parts.forEach((p, k) => units.push({ key: `chapter:${d.sid}:${k + 1}`, title: `${d.title} — ${p.title}`, text: p.text, unchecked }));
    else units.push({ key: `${kind}:${d.sid}`, title: d.title, text: d.text, unchecked });
  }
  const chapters: ShownSupport[] = units.map((u, k) => ({ key: u.key, mark: `${prefix}${k + 1}`, kind, title: u.title.slice(0, 200), ...(u.unchecked ? { unchecked: true as const } : {}) }));
  // Parties citables à part, jamais lues seules : les sections d'un chapitre (« [P6.2] », listées sous son
  // titre) et les exercices d'une série (« [S14.2] », devant chaque énoncé). Un document d'appui n'en a pas.
  const sections = units.map((u, k) => (u.unchecked ? [] : kind === "chapter"
    ? chapterSections(u.text).map((t) => ({ title: t, line: t }))
    : seriesExercises(u.text).map((e) => ({ title: exerciseTheme(e.text), line: "" }))
  ).map((x, j) => ({ key: `${chapters[k].key}#${j + 1}`, mark: `${chapters[k].mark}.${j + 1}`, kind: "section" as const, title: `${u.title} — ${x.title}`.slice(0, 200), line: x.line })));
  const shown: ShownSupport[] = chapters.flatMap((c, k) => [c, ...sections[k].map((x) => ({ key: x.key, mark: x.mark, kind: x.kind, title: x.title }))]);
  // Beaucoup de supports : jusqu'au double du budget, pour qu'il reste ~300 caractères à chacun.
  const total = Math.max(budget, Math.min(2 * budget, 300 * units.length));
  const heads = chapters.map((s, k) => `— [${s.mark}] ${s.title} —${kind === "chapter" && sections[k].length ? `\nSections : ${sections[k].map((x) => `[${x.mark}] ${x.line}`).join(" · ")}` : ""}`);
  const overhead = heads.reduce((n, h) => n + h.length + 2, 0);
  const parts = fairBudgets(units.map((u) => u.text.length), total - overhead);
  const body = (k: number, n: number) => (kind === "series" ? seriesBody(units[k].text, n, sections[k].map((x) => x.mark)) : chapterBody(units[k].text, n, sections[k]));
  let out = units.map((_, k) => `${heads[k]}\n${body(k, parts[k])}`.trim()).join("\n\n");
  const solutions = docs.filter((x) => x.solution);
  const left = total - out.length;
  if (solutions.length && left >= 600) {
    const solHeads = solutions.map((x) => `— (${x.title} · corrigé) —`);
    const bodies = fairSamples(solutions.map((x) => x.text), left - solHeads.reduce((n, h) => n + h.length + 3, 0));
    out += solutions.map((_, k) => `\n\n${solHeads[k]}\n${bodies[k]}`).join("");
  }
  return { text: out.trim(), shown };
}

/**
 * Les repères recopiés par le modèle (« [S14] », « P7 », « P6.2 ») ramenés aux clés des supports
 * montrés. Un repère de section inconnu compte pour son chapitre (« P6.9 » → P6).
 */
export function citedKeys(raw: unknown, shown: ShownSupport[]): string[] {
  const byMark = new Map(shown.map((s) => [s.mark, s.key]));
  const out = new Set<string>();
  for (const x of Array.isArray(raw) ? raw : []) {
    for (const m of String(x ?? "").matchAll(/\b([SP]\d{1,4})(?:\.(\d{1,2}))?\b/g)) {
      const key = (m[2] ? byMark.get(`${m[1]}.${m[2]}`) : undefined) ?? byMark.get(m[1]);
      if (key) out.add(key);
    }
  }
  return [...out];
}

/** La consigne des repères, la même pour l'analyse résumée et le regroupement de l'index. */
export function supportMarksRule(shown: ShownSupport[]): string {
  const sections = shown.some((s) => s.kind === "section" && s.key.startsWith("chapter:"));
  const exercises = shown.some((s) => s.kind === "section" && s.key.startsWith("series:"));
  const parts = [sections ? "[P6.2] = 2e section du chapitre P6" : "", exercises ? "[S3.2] = 2e exercice de la série S3" : ""].filter(Boolean);
  return `Dans les séries et le plan, chaque support commence par son repère entre crochets : [S3] = 3e série, [P2] = 2e chapitre ou support du cours${parts.length ? `, ${parts.join(", ")}` : ""}. Dans "supports", liste les repères des séries, des chapitres${sections ? " et des sections" : ""}${exercises ? " et des exercices de série" : ""} où ce type est travaillé : chaque repère va dans au moins un type, y compris la dernière série et le dernier chapitre (un thème du programme sans type est une lacune de la carte).${parts.length ? ` Quand un support a des repères plus fins (${parts.join(", ")}), cite ceux où le type est vraiment travaillé, pas le support entier : un exercice ou une section qui porte un autre thème que ce type doit avoir son propre type.` : ""}`;
}

/**
 * Les supports que le contrôle de couverture compare aux citations (rangés dans `program_supports`) :
 * tous ceux montrés au modèle, sauf les documents d'appui (une note de l'étudiant n'est pas un chapitre du cours).
 */
export const checkedSupports = <T extends { unchecked?: true }>(shown: T[]): T[] => shown.filter((s) => !s.unchecked);

/** Une notion et les clés des supports qu'elle cite (`topics.supports`). */
export type CitedNotion = { label: string; supports: string[] };

/** Mots signifiants d'un libellé (au moins 3 lettres, sans accents), moins `ignore`. */
const labelWords = (label: string, ignore: ReadonlySet<string>) =>
  new Set(label.toLowerCase().normalize("NFD").replace(/[^a-z0-9]+/g, " ").split(" ").filter((w) => w.length >= 3 && !ignore.has(w)));

/**
 * Part des mots du plus court des deux libellés qu'ils ont en commun (0 à 1), mots de `ignore` retirés. La mesure
 * du dé-doublonnage des notions (lib/program `dedupeStackedTopics`) et de `vanishedNotions`.
 */
export function labelOverlap(a: string, b: string, ignore: ReadonlySet<string> = new Set()): number {
  const x = labelWords(a, ignore);
  const y = labelWords(b, ignore);
  if (!x.size || !y.size) return 0;
  let inter = 0;
  for (const w of x) if (y.has(w)) inter++;
  return inter / Math.min(x.size, y.size);
}

/** Mots-outils (fr, en, de) qui ne disent rien d'une notion : « Heat AND wave », « séries DES fonctions ». */
const FUNCTION_WORDS: ReadonlySet<string> = new Set(["and", "the", "for", "with", "from", "via", "des", "les", "par", "pour", "sur", "aux", "une", "dans", "avec", "und", "der", "die", "das", "von", "mit"]);

/** Singulier approché d'un mot (en, fr) : « potentials », « identities », « intégrales » ; « analysis », « flux », « class » restent. */
const singular = (w: string) => (w.length <= 3 || /(?:ss|us|is)$/.test(w) ? w : /[^aeiou]ies$/.test(w) && w.length > 5 ? `${w.slice(0, -3)}y` : w.replace(/s$/, ""));

/**
 * Le libellé réduit à ce qui nomme la notion, pour `sameNotion` : sans accents, au singulier, sans le détail entre
 * parenthèses quand il reste au moins deux mots pour la nommer (« Fourier (séries) » garde le sien). MATH-203,
 * 28/12/2026 : « Potential fields » ne reprenait pas « Conservative fields and potentials », gardée en double.
 */
function coreLabel(label: string): string {
  const plain = label.normalize("NFD").replace(/\p{M}+/gu, "").toLowerCase();
  const short = plain.replace(/\([^()]*\)/g, " ");
  return (labelWords(short, FUNCTION_WORDS).size >= 2 ? short : plain).replace(/[a-z]+/g, singular);
}

/**
 * La même notion sous un autre libellé : PLUS de la moitié des mots signifiants du plus court en commun.
 * « Heat equation » / « Wave equation » (un mot sur deux) ou « Séries de Fourier » / « Transformée de Fourier »
 * sont deux notions ; « Fourier coefficients » / « Fourier coefficients of a square wave » une seule.
 */
const sameNotion = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase() || labelOverlap(coreLabel(a), coreLabel(b), FUNCTION_WORDS) > 0.5;

/**
 * Les notions de la préparation précédente que celle-ci ne rend plus et qu'on GARDE, parce que leur départ serait
 * SILENCIEUX : leurs supports (citations rangées) sont toujours montrés et contrôlés, aucun n'est signalé comme
 * thème sans notion (`signaled`, clés de `uncoveredKeys` sur les citations nouvelles : d'autres notions les citent),
 * et aucune notion nouvelle ne la reprend sous un libellé voisin. Le modèle oublie d'une fois sur l'autre un thème
 * au programme et range ses supports sous une autre notion (MATH-203, 27/12/2026 : notion des EDP présente à la
 * préparation 5, absente de la 6, mêmes documents, rien de signalé). Un support signalé dit déjà le thème : la
 * notion part. Sans supports connus, ou supports retirés du cours, on ne sait rien : elle part comme avant.
 * `shown` : TOUS les supports montrés, documents d'appui compris (une notion qui ne cite que des notes de cours
 * reste là tant que ces notes y sont). Rend chaque notion gardée avec ses seuls supports encore là. Pur.
 */
export function vanishedNotions(previous: CitedNotion[], labels: Iterable<string>, shown: Set<string>, signaled: Set<string> = new Set()): CitedNotion[] {
  const fresh = [...labels];
  return previous
    .map((p) => ({ label: p.label, supports: [...new Set(p.supports)].filter((k) => shown.has(k)) }))
    .filter((p) => p.supports.length
      && !signaledBy(p.supports, signaled)
      && !fresh.some((l) => sameNotion(l, p.label)));
}

/** Un des supports est signalé comme thème sans notion (lui ou son chapitre entier) : la règle de `vanishedNotions`. */
export const signaledBy = (supports: string[], signaled: Set<string>) => supports.some((k) => signaled.has(k) || signaled.has(parentKey(k)));

/**
 * Une notion et ses PREUVES : les clés des supports qu'elle cite (séries, exercices de série, chapitres, sections)
 * et des exercices d'annale qui lui sont rattachés (`annale:<source>#<n>`, lib/program ; `page:<épreuve>#<page>` pour
 * l'index). Mêmes preuves, même contenu, quel que soit le nom.
 */
export type Evidenced = { label: string; keys: string[] };

/** Ce que devient une notion de la préparation précédente : les nouvelles qui la reprennent (la plus proche d'abord), et si le rapprochement est sûr. */
export type Succession = { label: string; to: string[]; sure: boolean };

/**
 * La preuve `k` se lit dans `set` : la même, ou le support entier de la section `k`. Jamais l'inverse : un chapitre
 * cité en bloc n'est pas « dans » une notion qui n'en cite qu'une section (sinon une notion qui cite tout le chapitre
 * paraîtrait faite de l'ancienne notion d'une seule de ses sections).
 */
const within = (k: string, set: Set<string>) => set.has(k) || (k.includes("#") && set.has(parentKey(k)));

/** Les préfixes de preuve sans rapport avec le contrôle de couverture (exercices d'annale, pages de l'index) : jamais un support montré. */
export const isExamEvidence = (k: string) => k.startsWith("annale:") || k.startsWith("page:");

/**
 * Les notions nouvelles qui reprennent chaque notion de la préparation précédente, jugées sur leurs PREUVES ; le
 * libellé n'est qu'un indice. PHYS-114, 01/01/2027 : une préparation relancée sans nouveau document rendait 14
 * notions sous d'autres noms et d'autres découpages, et les 11 anciennes restaient à côté (« Circuits RC
 * transitoires à interrupteurs » et « Circuits RC : charge, décharge et énergie »), l'historique sur les anciennes.
 *
 * Pour une ancienne O et une nouvelle N : `cover` = part des preuves de O lues dans N, `purity` = part des preuves
 * de N lues dans O. Lien quand l'une des deux dépasse la moitié. Le lien est SÛR quand N vient surtout de O
 * (purity ≥ 0,5 : renommage, morceau d'une découpe, moitié d'une réunion), ou quand O est surtout dans N et que les
 * deux libellés ont un mot en commun (deux preuves communes au moins, un quart de N au moins), ou que N est faite aux trois quarts au moins des anciennes qu'elle contient
 * ainsi (réunion d'une petite notion et d'une plus grande). Une nouvelle qui porte
 * déjà le libellé d'une ancienne (`anchored`) la continue : elle ne reprend une autre ancienne que si leurs preuves
 * se recouvrent dans les deux sens, ou si elle la contient tout entière et qu'un mot les rapproche. C'est le cas de #172 : une notion
 * oubliée dont les repères sont rangés sous une notion qui garde son nom n'est pas réunie à elle, elle est gardée.
 * Une ancienne est reprise (`sure`) quand ses liens sûrs portent au moins la moitié de ses preuves ; sinon ses liens
 * sont un rapprochement incertain (`sure` faux, `to` non vide) : l'appelant la garde et le dit. Même libellé ou
 * presque (`sameNotion`, #216) : reprise, même sans preuve connue. Pur.
 */
export function successions(previous: Evidenced[], fresh: (Evidenced & { anchored?: boolean })[]): Succession[] {
  const others = fresh.map((n) => ({ n, set: new Set(n.keys) }));
  const keysOf = (p: Evidenced) => [...new Set(p.keys)];
  // Réunion : la part des preuves d'une nouvelle lue dans les anciennes qu'elle contient chacune à moitié au moins.
  const merged = new Map(others.map(({ n, set }) => {
    const inside = previous.map(keysOf).filter((keys) => keys.length && keys.filter((k) => within(k, set)).length / keys.length >= 0.5);
    const union = new Set(inside.flat());
    return [n.label, set.size ? [...set].filter((k) => within(k, union)).length / set.size : 0];
  }));
  return previous.map((p) => {
    const named = fresh.filter((n) => sameNotion(n.label, p.label)).map((n) => n.label);
    const keys = keysOf(p);
    if (!keys.length) return { label: p.label, to: named, sure: named.length > 0 };
    const own = new Set(keys);
    const core = coreLabel(p.label);
    const links = others.map(({ n, set }) => {
      const mine = keys.filter((k) => within(k, set));
      const theirs = [...set].filter((k) => within(k, own)).length;
      return { n, mine, cover: mine.length / keys.length, purity: set.size ? theirs / set.size : 0 };
    }).filter((l) => l.mine.length && (l.cover >= 0.5 || l.purity >= 0.5));
    // Le nom, simple indice : un mot en commun ne confirme qu'un lien appuyé sur deux preuves au moins, qui fait au
    // moins le quart de la nouvelle (« Loi de Faraday » n'est pas réunie à « Loi d'Ohm et circuits » sur un exercice).
    const hint = (l: (typeof links)[number]) => l.mine.length >= 2 && l.purity >= 0.25 && labelOverlap(core, coreLabel(l.n.label), FUNCTION_WORDS) > 0;
    const sure = links.filter((l) => (l.n.anchored
      ? (l.purity >= 0.5 && l.cover >= 0.5) || (l.cover === 1 && hint(l))
      : l.purity >= 0.5 || (l.cover >= 0.5 && (hint(l) || (merged.get(l.n.label) ?? 0) >= 0.75))));
    const order = (ls: typeof links) => [...ls].sort((x, y) => y.mine.length - x.mine.length || y.purity - x.purity).map((l) => l.n.label);
    const carried = new Set(sure.flatMap((l) => l.mine));
    // Même libellé ou presque : reprise, avec les autres nouvelles que ses preuves désignent (une réunion qui
    // porte le nom de l'une des deux ne laisse pas l'autre de côté).
    if (named.length) return { label: p.label, to: [...new Set([...order(sure), ...named])], sure: true };
    if (sure.length && carried.size / keys.length >= 0.5) return { label: p.label, to: order(sure), sure: true };
    return { label: p.label, to: order(links), sure: false };
  });
}

/** Ce qu'on ajoute à l'étape d'une préparation pour les notions reprises sous un autre nom ou découpage ; "" sinon. */
export function successionNote(done: Succession[]): string {
  if (!done.length) return "";
  const pairs = done.map((s) => `${shortList([s.label], 1)} → ${shortList(s.to, 2)}`);
  return ` · ${done.length} notion(s) de la préparation précédente rapprochée(s) par leurs preuves (mêmes exercices, séries, sections), historique repris : ${pairs.slice(0, 4).join(" ; ")}${pairs.length > 4 ? " ; …" : ""}`;
}

/** Ce qu'on ajoute à l'étape pour les notions gardées faute de rapprochement sûr ; "" sinon. */
export function uncertainNote(kept: Succession[]): string {
  if (!kept.length) return "";
  return ` · rapprochement incertain, notion(s) gardée(s) : ${kept.slice(0, 4).map((s) => `${shortList([s.label], 1)} (proche de ${shortList(s.to, 1)})`).join(" ; ")}${kept.length > 4 ? " ; …" : ""}`;
}

/** Ce qu'on ajoute à l'étape d'une préparation pour les notions gardées ; "" sinon. */
export function keptNote(labels: string[]): string {
  if (!labels.length) return "";
  return ` · ${labels.length} notion(s) de la préparation précédente gardée(s) (absentes de cette réponse du modèle, leurs supports sont toujours là) : ${shortList(labels)}`;
}

/** Les premiers noms d'une liste, raccourcis, « … » s'il en reste. */
export function shortList(list: string[], n = 4): string {
  const names = list.slice(0, n).map((x) => (x.length > 60 ? `${x.slice(0, 59)}…` : x));
  return `${names.join(", ")}${list.length > n ? ", …" : ""}`;
}

export type UncoveredTheme = { kind: SupportKind; title: string };

/** Le genre d'un support tel que rangé en base (`program_supports.kind`). */
export const supportKind = (x: string): SupportKind => (x === "series" ? "series" : x === "section" ? "section" : "chapter");

/** Le chapitre d'une section, d'après sa clé (`<clé du chapitre>#<n>`) ; la clé elle-même sinon. */
const parentKey = (key: string) => key.split("#")[0];

/**
 * Les supports qu'aucune notion ne cite, dans l'ordre où ils ont été montrés. Un chapitre dont une
 * section est citée est couvert ; un chapitre jamais cité est signalé seul (pas section par section).
 * Une section non citée n'est signalée que si le modèle a cité une AUTRE section du même chapitre :
 * un chapitre cité en bloc (« P6 ») dit qu'il est couvert, pas que ses sections ne le sont pas.
 * Aucune citation du tout (réponse sans repères, carte bâtie autrement) : on ne sait pas, rien n'est signalé.
 */
export function uncoveredSupports(shown: { key: string; kind: SupportKind; title: string }[], cited: Iterable<string>): UncoveredTheme[] {
  const keys = uncoveredKeys(shown, cited);
  return shown.filter((s) => keys.has(s.key)).map((s) => ({ kind: s.kind, title: s.title }));
}

/** Les clés des supports que `uncoveredSupports` signale. */
export function uncoveredKeys(shown: { key: string; kind: SupportKind }[], cited: Iterable<string>): Set<string> {
  const set = new Set(cited);
  if (!set.size) return new Set();
  const covered = new Set([...set].map(parentKey));
  const bySection = new Set([...set].filter((k) => k.includes("#")).map(parentKey));
  return new Set(shown.filter((s) => (s.kind === "section" ? bySection.has(parentKey(s.key)) && !set.has(s.key) : !covered.has(s.key))).map((s) => s.key));
}

/** Ce qu'on ajoute au résultat d'une préparation : « · 2 thème(s) du programme sans notion : Série 14, … » ; "" sinon. */
export function uncoveredNote(list: UncoveredTheme[]): string {
  if (!list.length) return "";
  return ` · ${list.length} thème(s) du programme sans notion : ${shortList(list.map((u) => u.title))}`;
}
