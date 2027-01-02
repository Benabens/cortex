import { q } from "@/db/q";
import { EXAM_SOURCE_TYPES } from "@/lib/exam-format";
import { normalize, tokenize } from "@/lib/text";
import { excludedSourceIds, materialLabel } from "@/lib/source-scope";
import { corpusOrderBy } from "@/lib/corpus-order";
import { lectureOfCourseHref } from "@/lib/course-order";
import { readStoredProfile } from "@/lib/exam-format";
import { splitExercises } from "@/lib/annale-exercises";
import { isSolutionName } from "@/lib/exam-names";

/**
 * COUVERTURE DES CHAPITRES — les questions d'un examen se répartissent sur
 * TOUS les chapitres du cours, au prorata de leur poids d'examen. Avant, les
 * notions étaient prises par poids décroissant (pickCoverage : 60 % de tête) :
 * sur CS-290, trois préparations successives avaient laissé quatre variantes
 * d'une même notion de Fairness 1 en tête, et 5 examens sur 5 ne portaient que
 * sur Fairness 1.
 *
 * Le chapitre d'une notion : celui du plan du cours (topics.plan_chapter_id)
 * quand il existe, sinon le support du cours (note, slides, série…) où ses
 * mots les plus rares apparaissent. Sans au moins deux chapitres, rien n'est
 * réparti (l'appelant garde son ordre par poids).
 */

export type CoverageTopic = { label: string; method: string | null; weight: number; chapter: string | null; repeat?: boolean; subTheme?: string | null };

const UNCLASSIFIED = "(non classé)";

/** Racines des mots d'un libellé : 5 premières lettres, pour rapprocher « paradox »/« paradoxe », « sensitive »/« sensibles ». */
function roots(label: string): Set<string> {
  return new Set(tokenize(label, 3).map((w) => (w.length >= 5 ? w.slice(0, 5) : w)));
}

/**
 * Deux libellés sont des variantes d'une même notion s'ils partagent au moins
 * 40 % de leurs racines — y compris d'une langue à l'autre (mock 4 de CS-290 :
 * « Simpson's paradox / confounder » et « Paradoxe de Simpson — Berkeley »).
 */
export function variants(a: string, b: string): boolean {
  const x = roots(a);
  const y = roots(b);
  const inter = [...x].filter((w) => y.has(w)).length;
  const union = new Set([...x, ...y]).size;
  return union > 0 && inter / union >= 0.4;
}

/**
 * Sous-thèmes nommés d'une notion : les énumérations entre parenthèses de son libellé ou de
 * sa méthode (au moins trois éléments séparés par « , » ou « / »). CS-290 : « nommer le
 * phénomène (filter bubble, illusory truth effect, mis/dis/malinformation, reinforcing vs
 * balancing loop) » — le générateur prenait toujours le premier, les boucles jamais.
 */
export function subThemes(label: string, method: string | null): string[] {
  const out: string[] = [];
  for (const src of [label, method ?? ""]) {
    for (const m of src.matchAll(/\(([^()]{6,})\)/g)) {
      const parts = m[1].split(/\s*,\s*|\s+\/\s+/).map((x) => x.trim()).filter((x) => x.length >= 3);
      if (parts.length >= 3) out.push(...parts);
    }
  }
  return [...new Set(out)];
}

/** Un texte déjà posé (énoncé, thème) parle-t-il de ce sous-thème : au moins la moitié de ses mots. */
function mentions(text: string, sub: string): boolean {
  const words = tokenize(normalize(sub), 4);
  const want = words.length ? words : tokenize(normalize(sub), 2);
  if (!want.length) return false;
  const have = new Set(tokenize(normalize(text), 2));
  return want.filter((w) => have.has(w)).length * 2 >= want.length;
}

/**
 * Poids d'un chapitre : ses notions DISTINCTES (une variante ne compte qu'une fois), sommées
 * puis divisées par la racine de leur nombre. Un chapitre découpé en vingt notions (ou préparé
 * trois fois) ne prend pas l'examen pour autant : CS-290, 7 QCM sur 12 en Fairness 1.
 */
function chapterWeight(topics: CoverageTopic[]): number {
  const distinct: CoverageTopic[] = [];
  for (const t of [...topics].sort((a, b) => b.weight - a.weight)) if (!distinct.some((d) => variants(d.label, t.label))) distinct.push(t);
  const sum = distinct.reduce((s, t) => s + Math.max(0, t.weight), 0);
  return sum ? sum / Math.sqrt(distinct.length) : topics.length;
}

/** Notions d'un chapitre par poids, les variantes d'une notion déjà prise renvoyées en fin de liste. */
function diverse(topics: CoverageTopic[]): CoverageTopic[] {
  const byWeight = [...topics].sort((a, b) => b.weight - a.weight);
  const first: CoverageTopic[] = [];
  const later: CoverageTopic[] = [];
  for (const t of byWeight) (first.some((f) => variants(f.label, t.label)) ? later : first).push(t);
  return [...first, ...later];
}

/**
 * n sujets répartis sur les chapitres : un par chapitre (les plus lourds
 * d'abord s'il y a moins de questions que de chapitres), le surplus au prorata
 * du poids (plus forts restes) ; dans un chapitre, ses notions par poids, une
 * reprise marquée `repeat` seulement quand il n'en reste plus. Ordre alterné
 * entre chapitres, pour que chaque lot en mêle plusieurs.
 */
export function spreadOverChapters(
  topics: CoverageTopic[],
  n: number,
  opts: { avoid?: string[]; asked?: string[]; prefer?: string[]; blocks?: string[][] } = {},
): CoverageTopic[] | null {
  if (n <= 0 || !topics.length) return null;
  const byChapter = new Map<string, CoverageTopic[]>();
  for (const t of topics) {
    const key = t.chapter ?? UNCLASSIFIED;
    byChapter.set(key, [...(byChapter.get(key) ?? []), t]);
  }
  // Au moins deux VRAIS chapitres ; les notions non rattachées forment alors un groupe de plus.
  const real = [...byChapter.keys()].filter((k) => k !== UNCLASSIFIED).length;
  if (real < 2) return null;
  // Blocs de l'annale modèle (`annaleBlocks`) : des chapitres voisins qui font UN exercice ensemble
  // comptent comme un seul groupe, du poids de ses chapitres (PHYS-114 : magnétisme, induction et
  // inductance, un exercice sur quatre, chacun trop léger seul pour entrer dans un examen de 4).
  const groups = new Map<string, { members: string[]; weight: number; topics: CoverageTopic[] }>();
  const inBlock = new Set<string>();
  // Seulement quand l'examen a moins d'exercices que de chapitres : sinon chacun est servi à part, et
  // fusionner ferait perdre des chapitres au bloc (son quota irait à ses notions les plus lourdes).
  for (const b of n < real ? (opts.blocks ?? []) : []) {
    const members = [...new Set(b)].filter((c) => c !== UNCLASSIFIED && byChapter.has(c) && !inBlock.has(c));
    if (members.length < 2) continue;
    for (const m of members) inBlock.add(m);
    groups.set(members.join(" + "), {
      members,
      weight: members.reduce((s, m) => s + chapterWeight(byChapter.get(m)!), 0),
      topics: members.flatMap((m) => byChapter.get(m)!),
    });
  }
  for (const [name, ts] of byChapter) if (!inBlock.has(name)) groups.set(name, { members: [name], weight: chapterWeight(ts), topics: ts });
  const avoid = opts.avoid ?? [];
  const asked = opts.asked ?? [];
  const isAsked = (x: string) => asked.some((a) => mentions(a, x));
  // Une notion à sous-thèmes nommés compte une fois par sous-thème (ceux pas encore posés dans
  // les examens précédents d'abord) : une reprise teste une AUTRE facette, ce n'est pas un doublon.
  const expand = (ts: CoverageTopic[]) => ts.flatMap((t) => {
    const all = subThemes(t.label, t.method);
    return all.length ? [...all.filter((x) => !isAsked(x)), ...all.filter(isAsked)].map((subTheme) => ({ ...t, subTheme })) : [t];
  });
  // Les notions sans chapitre passent après TOUS les vrais chapitres : dans un petit examen, elles ne
  // prennent jamais la place d'un chapitre non servi (PHYS-114 : « Champ d'une distribution chargée »,
  // sans chapitre, 4e exercice à la place du magnétisme, et doublon du chapitre Potentiel).
  const unclassified = (c: { name: string }) => Number(c.name === UNCLASSIFIED);
  // Chapitres nommés par l'étudiant (focusChapters) : dans un bloc, les notions d'un chapitre nommé d'abord.
  const prefer = new Set(opts.prefer ?? []);
  const namedFirst = (ts: CoverageTopic[]) => [...ts.filter((t) => t.chapter && prefer.has(t.chapter)), ...ts.filter((t) => !(t.chapter && prefer.has(t.chapter)))];
  const chapters = [...groups.entries()].map(([name, g]) => ({
    name,
    members: g.members,
    topics: g.members.length > 1 ? namedFirst(diverse(expand(g.topics))) : diverse(expand(g.topics)),
    weight: g.weight,
  })).sort((a, b) => unclassified(a) - unclassified(b) || b.weight - a.weight);
  // Chapitres nommés par l'étudiant : servis les premiers, par poids entre eux.
  const preferred = (c: { members: string[] }) => Number(c.members.some((m) => prefer.has(m)));
  if (prefer.size) chapters.sort((a, b) => unclassified(a) - unclassified(b) || preferred(b) - preferred(a) || b.weight - a.weight);

  const quota = new Map<string, number>();
  if (n < chapters.length) {
    for (const c of chapters.slice(0, n)) quota.set(c.name, 1);
  } else {
    for (const c of chapters) quota.set(c.name, 1);
    const rest = n - chapters.length;
    const total = chapters.reduce((s, c) => s + c.weight, 0);
    const ideal = chapters.map((c) => ({ c, x: (rest * c.weight) / total }));
    for (const { c, x } of ideal) quota.set(c.name, quota.get(c.name)! + Math.floor(x));
    let left = n - [...quota.values()].reduce((s, v) => s + v, 0);
    ideal.sort((a, b) => b.x - Math.floor(b.x) - (a.x - Math.floor(a.x)) || b.c.weight - a.c.weight);
    for (let i = 0; left > 0; i = (i + 1) % ideal.length, left--) quota.set(ideal[i].c.name, quota.get(ideal[i].c.name)! + 1);
  }

  // Tour par tour, un sujet par chapitre encore sous son quota : d'abord une notion qui n'est
  // la variante d'AUCUNE notion déjà prise dans l'examen (tous chapitres confondus) ni d'une
  // notion des examens précédents (`avoid`), puis une non reprise, puis une reprise marquée.
  // Une notion à sous-thèmes n'est « déjà posée » que pour les sous-thèmes que les énoncés des
  // examens précédents (`asked`) ont traités.
  const out: CoverageTopic[] = [];
  const taken = new Map<string, Set<CoverageTopic>>();
  const active = chapters.filter((c) => quota.get(c.name));
  // Part de chaque chapitre (n × poids / total) et charge prévue (quota + places reçues − cédées) :
  // une place cédée pour la nouveauté va au chapitre le MOINS servi, jamais au-delà de sa part
  // arrondie au supérieur (CS-290 : toutes partaient vers Fairness 1, le plus riche en notions).
  const totalWeight = chapters.reduce((s, c) => s + c.weight, 0) || 1;
  const share = new Map(chapters.map((c) => [c.name, (n * c.weight) / totalWeight]));
  const cap = new Map(chapters.map((c) => [c.name, Math.max(quota.get(c.name) ?? 0, Math.ceil(share.get(c.name)!))]));
  const load = new Map(chapters.map((c) => [c.name, quota.get(c.name) ?? 0]));
  for (let k = 0; out.length < n; k++) {
    let added = false;
    for (const c of active) {
      if (k >= quota.get(c.name)! || out.length >= n) continue;
      const mine = taken.get(c.name) ?? new Set<CoverageTopic>();
      const free = c.topics.filter((t) => !mine.has(t));
      const otherFacet = (o: CoverageTopic, t: CoverageTopic) => o.label === t.label && !!o.subTheme && !!t.subTheme && o.subTheme !== t.subTheme;
      const clash = (t: CoverageTopic) => out.some((o) => variants(o.label, t.label) && !otherFacet(o, t));
      const old = (t: CoverageTopic) => (t.subTheme ? isAsked(t.subTheme) : avoid.some((a) => variants(a, t.label)));
      // Plus que des variantes ou des notions déjà posées ici : la place va à un autre chapitre
      // qui a mieux (pas de doublon dans l'examen plutôt qu'un prorata exact) ; pour la seule
      // nouveauté, dans la limite de sa part.
      const elsewhere = (ok: (t: CoverageTopic) => boolean, capped: boolean): { pick: CoverageTopic; owner: string } | null => {
        let best: { pick: CoverageTopic; owner: string; served: number } | null = null;
        for (const d of chapters) {
          if (d.name === c.name || (capped && load.get(d.name)! >= cap.get(d.name)!)) continue;
          const t = d.topics.find((x) => !(taken.get(d.name)?.has(x)) && ok(x));
          const served = load.get(d.name)! / Math.max(share.get(d.name)!, 1e-9);
          if (t && (!best || served < best.served)) best = { pick: t, owner: d.name, served };
        }
        return best && { pick: best.pick, owner: best.owner };
      };
      const fresh = (t: CoverageTopic) => !clash(t) && !old(t);
      // Une autre facette d'une notion déjà donnée à l'examen n'est pas une notion neuve : une notion
      // = une question tant qu'il en reste (examen 4 de HUM-285), les facettes servent ensuite.
      const unseen = (t: CoverageTopic) => fresh(t) && !(t.subTheme && out.some((o) => o.label === t.label));
      // Ordre de préférence : notion neuve ici, neuve ailleurs, non doublon ici, non doublon ailleurs.
      // La PREMIÈRE question d'un chapitre y reste même sur une notion déjà posée : la couverture
      // de chaque chapitre passe avant la nouveauté (CS-290 : Safety 2 n'a qu'une notion).
      let pick: CoverageTopic | undefined = free.find(unseen);
      let owner = c.name;
      if (!pick && k > 0) {
        const moved = elsewhere(unseen, true);
        if (moved) {
          ({ pick, owner } = moved);
          load.set(owner, load.get(owner)! + 1);
          load.set(c.name, load.get(c.name)! - 1);
        }
      }
      pick ??= free.find(fresh) ?? (k === 0 ? free.find((t) => !clash(t)) : undefined);
      if (!pick) {
        const moved = elsewhere(fresh, true) ?? (free.some((t) => !clash(t)) ? null : elsewhere((t) => !clash(t), false));
        if (moved) {
          ({ pick, owner } = moved);
          load.set(owner, load.get(owner)! + 1);
          load.set(c.name, load.get(c.name)! - 1);
        } else pick = free.find((t) => !clash(t));
      }
      pick ??= free[0];
      if (pick) {
        const set = taken.get(owner) ?? new Set<CoverageTopic>();
        set.add(pick);
        taken.set(owner, set);
        out.push(pick);
      } else {
        out.push({ ...c.topics[k % c.topics.length], repeat: true });
      }
      added = true;
    }
    if (!added) break;
  }
  return out;
}

/**
 * Deux mots de même racine : préfixe commun d'au moins 5 lettres et à trois lettres près du plus
 * court (« circuit »/« circuits », « magnétisme »/« magnétique ») ; « électrostatique » et
 * « électriques » restent distincts.
 */
function sameWord(a: string, b: string): boolean {
  let k = 0;
  while (k < a.length && k < b.length && a[k] === b[k]) k++;
  return a === b || k >= Math.max(5, Math.min(a.length, b.length) - 3);
}

/**
 * Chapitres que NOMME un focus qui en liste plusieurs (« un exercice par bloc : électrostatique,
 * circuits, magnétisme et induction, ondes » : PHYS-114, job 23 du 27/12). Un élément de la liste
 * va au chapitre dont le TITRE porte un de ses mots (deux points par mot), ou dont les notions en
 * portent au moins la moitié (un point) ; à égalité entre deux chapitres, il est ambigu. `unmatched` :
 * les éléments qui ne vont à aucun chapitre (l'appelant leur garde une place). Moins de deux
 * chapitres reconnus : aucun (un focus d'un seul thème reste un accent, lib/exam focusSlots).
 */
export function focusChapters(topics: CoverageTopic[], focus: string): { chapters: string[]; unmatched: number } {
  const none = { chapters: [], unmatched: 0 };
  const body = focus.includes(":") ? focus.slice(focus.lastIndexOf(":") + 1) : focus;
  const items = body.split(/\s*[,;/+&\n]\s*|\s+(?:et|and|und|e|y|ou|or|puis|then)\s+/i).map((x) => tokenize(x, 4)).filter((w) => w.length);
  if (items.length < 2) return none;
  const byChapter = new Map<string, { title: string[]; notions: string[] }>();
  for (const t of topics) {
    if (!t.chapter) continue;
    const c = byChapter.get(t.chapter) ?? { title: tokenize(t.chapter, 4), notions: [] };
    c.notions.push(...tokenize(t.label, 4));
    byChapter.set(t.chapter, c);
  }
  const chapters: string[] = [];
  let unmatched = 0;
  for (const words of items) {
    let best: { name: string; score: number } | null = null;
    let tie = false;
    for (const [name, c] of byChapter) {
      const inTitle = words.filter((w) => c.title.some((x) => sameWord(w, x))).length;
      const inNotions = words.filter((w) => c.notions.some((x) => sameWord(w, x))).length;
      if (!inTitle && inNotions * 2 < words.length) continue;
      const score = 2 * inTitle + inNotions;
      if (!best || score > best.score) { best = { name, score }; tie = false; } else if (score === best.score) tie = true;
    }
    if (!best || tie) unmatched++;
    else if (!chapters.includes(best.name)) chapters.push(best.name);
  }
  return chapters.length >= 2 ? { chapters, unmatched } : none;
}

/**
 * Chapitre de chaque notion du cours courant : celui du plan du cours, sinon
 * le support du cours (hors annales) dont le texte porte ses mots les plus
 * rares (idf), ceux du libellé comptant double. null si rien ne la rattache.
 */
export async function assignChapters(
  topics: { label: string; method: string | null; weight: number; chapterId?: number | null }[],
  opts: { fillChapters?: boolean } = {},
): Promise<CoverageTopic[]> {
  if (topics.some((t) => t.chapterId != null)) {
    let titles = new Map<number, string>();
    try {
      titles = new Map((await q.all<{ id: number; title: string }>(`SELECT id, title FROM plan_chapters ORDER BY seq`)).map((r) => [Number(r.id), r.title]));
    } catch { /* pas de plan */ }
    if (titles.size) {
      let out: CoverageTopic[] = topics.map((t) => ({ label: t.label, method: t.method, weight: t.weight, chapter: t.chapterId != null ? titles.get(Number(t.chapterId)) ?? null : null }));
      if (out.some((t) => t.chapter == null)) out = await attachByEvidence(out).catch(() => out);
      return opts.fillChapters ? withEmptyChapters(out, [...titles.values()]) : out;
    }
  }
  let docs: { title: string; tokens: Set<string> }[] = [];
  try {
    const exam = new Set<string>(EXAM_SOURCE_TYPES);
    const excluded = await excludedSourceIds();
    const rows = await q.all<{ sid: number; title: string; type: string; text: string | null }>(
      `SELECT s.id sid, s.title, s.type, i.text FROM items i JOIN sources s ON s.id = i.source_id ORDER BY ${await corpusOrderBy({ sources: "s", items: "i" })}`,
    );
    const bySource = new Map<string, Set<string>>();
    for (const r of rows) {
      // Une archive (thèmes des posters, note hors programme) n'est pas un chapitre du cours.
      if (exam.has(r.type) || excluded.has(Number(r.sid)) || !r.text) continue;
      const set = bySource.get(r.title) ?? new Set<string>();
      for (const tok of tokenize(normalize(r.text), 4)) set.add(tok);
      bySource.set(r.title, set);
    }
    docs = [...bySource.entries()].map(([title, tokens]) => ({ title, tokens }));
  } catch { /* corpus illisible : aucun chapitre */ }
  if (docs.length < 2) return topics.map((t) => ({ label: t.label, method: t.method, weight: t.weight, chapter: null }));
  const df = (tok: string) => docs.reduce((n, d) => n + (d.tokens.has(tok) ? 1 : 0), 0);
  const assigned = topics.map((t) => {
    const words = new Map<string, number>();
    for (const tok of tokenize(t.method ?? "", 4)) words.set(tok, 1);
    for (const tok of tokenize(t.label, 4)) words.set(tok, 2);
    let best: { title: string; score: number; size: number } | null = null;
    for (const d of docs) {
      let score = 0;
      for (const [tok, w] of words) if (d.tokens.has(tok)) score += w / df(tok);
      // À égalité, le support le plus SPÉCIFIQUE (le moins de mots) : un polycopié qui contient
      // tout ne doit pas absorber les notions de chaque chapitre.
      if (score > 0 && (!best || score > best.score || (score === best.score && d.tokens.size < best.size))) best = { title: d.title, score, size: d.tokens.size };
    }
    return { label: t.label, method: t.method, weight: t.weight, chapter: best?.title ?? null };
  });
  return opts.fillChapters ? withEmptyChapters(assigned, docs.map((d) => d.title)) : assigned;
}

/**
 * Une notion « de chapitre » (son titre) pour chaque chapitre qui n'en a aucune : banc moteur du
 * 04/11/2026 — sans annale, les notions sont des types d'exercice rattachés à quelques chapitres
 * seulement, et la répartition ignorait les autres (synth-40qcm : 4 chapitres sur 12 à 0 ; HUM-285 :
 * 10 sur 16). Poids : le plus faible des notions, pour ne pas peser plus que le cours.
 */
function withEmptyChapters(topics: CoverageTopic[], chapters: string[]): CoverageTopic[] {
  const covered = new Set(topics.map((t) => t.chapter).filter(Boolean));
  const weight = Math.max(1, Math.min(...topics.map((t) => t.weight).filter((w) => w > 0), Infinity));
  // Un chapitre nommé par un fichier (« Archive_2025-26_Thèmes_des_posters_2024.md ») ne devient jamais une notion (job 14 de HUM-285).
  const extra = chapters.filter((c) => !covered.has(c) && materialLabel(c)).map((c) => ({ label: c, method: null, weight: Number.isFinite(weight) ? weight : 1, chapter: c }));
  return [...topics, ...extra];
}

/** Le chapitre qui l'emporte nettement : au moins `ratio` fois le suivant et la moitié du total ; null sinon. */
function clearWinner(votes: Map<string, number>, ratio: number): string | null {
  const ranked = [...votes.entries()].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
  if (!ranked.length) return null;
  const total = ranked.reduce((s, [, v]) => s + v, 0);
  const [best, second] = [ranked[0][1], ranked[1]?.[1] ?? 0];
  return best >= ratio * second && best > second && best * 2 >= total ? ranked[0][0] : null;
}

const parseKeys = (json: string | null | undefined): string[] => {
  try {
    const v = JSON.parse(json ?? "null");
    return Array.isArray(v) ? v.map(String) : [];
  } catch {
    return [];
  }
};

/**
 * RATTACHEMENT PAR LES PREUVES EN BASE, sans modèle, d'une notion que la préparation a laissée sans
 * chapitre alors que d'autres en ont un (PHYS-114 : « Champ d'une distribution chargée », tirée de
 * séries et d'annales rattachables, restait « sans chapitre » et prenait un exercice). Dans l'ordre,
 * la première preuve qui désigne NETTEMENT un chapitre décide :
 *  1. la lecture du cours que citent ses exercices indexés (exam_exercises.course_href) ;
 *  2. les séries et supports qu'elle partage avec des notions rattachées (topics.supports), un support
 *     cité par beaucoup de notions comptant peu ;
 *  3. les mots de son libellé, de sa méthode et de ses exercices, comparés à ceux de chaque chapitre
 *     (titre, notions, leurs exercices), les mots communs à beaucoup de chapitres comptant peu.
 * Aucune preuve nette : la notion reste sans chapitre.
 */
async function attachByEvidence(topics: CoverageTopic[]): Promise<CoverageTopic[]> {
  const orphans = topics.filter((t) => t.chapter == null);
  if (!orphans.length) return topics;
  const plan = await q.all<{ lecture_no: number | null; title: string }>(`SELECT lecture_no, title FROM plan_chapters ORDER BY seq`).catch(() => []);
  const byLecture = new Map(plan.filter((c) => c.lecture_no != null).map((c) => [Number(c.lecture_no), c.title]));
  let rows: { id: number; label: string; supports: string | null }[] = [];
  try {
    rows = await q.all(`SELECT id, label, supports FROM topics`);
  } catch {
    rows = (await q.all<{ id: number; label: string }>(`SELECT id, label FROM topics`).catch(() => [])).map((r) => ({ ...r, supports: null }));
  }
  const idOf = new Map(rows.map((r) => [r.label, Number(r.id)]));
  const keysOf = new Map(rows.map((r) => [r.label, parseKeys(r.supports)]));
  const exos = await q.all<{ topicId: number; statement: string | null; courseHref: string | null }>(
    `SELECT topic_id AS "topicId", statement, course_href AS "courseHref" FROM exam_exercises WHERE topic_id IS NOT NULL`,
  ).catch(() => []);
  const exosOf = new Map<number, typeof exos>();
  for (const e of exos) exosOf.set(Number(e.topicId), [...(exosOf.get(Number(e.topicId)) ?? []), e]);
  const placed = topics.filter((t) => t.chapter != null);

  // 2. Supports : qui cite quoi, parmi les notions rattachées.
  const citers = new Map<string, CoverageTopic[]>();
  for (const t of placed) for (const k of keysOf.get(t.label) ?? []) citers.set(k, [...(citers.get(k) ?? []), t]);
  // 3. Mots de chaque chapitre, et nombre de chapitres où paraît chaque mot.
  const words = (t: { label: string; method: string | null }) => [
    ...tokenize(t.label, 4), ...tokenize(t.method ?? "", 4),
    ...(exosOf.get(idOf.get(t.label) ?? -1) ?? []).flatMap((e) => tokenize(e.statement ?? "", 4)),
  ];
  const bag = new Map<string, Set<string>>();
  for (const t of placed) {
    const b = bag.get(t.chapter!) ?? new Set(tokenize(t.chapter!, 4));
    for (const w of words(t)) b.add(w);
    bag.set(t.chapter!, b);
  }
  const df = (w: string) => [...bag.values()].filter((b) => b.has(w)).length;

  const chapterOf = (t: CoverageTopic): string | null => {
    const mine = exosOf.get(idOf.get(t.label) ?? -1) ?? [];
    const lectures = new Map<string, number>();
    for (const e of mine) {
      const title = byLecture.get(lectureOfCourseHref(e.courseHref) ?? -1);
      if (title) lectures.set(title, (lectures.get(title) ?? 0) + 1);
    }
    const byLectureVote = clearWinner(lectures, 1);
    if (byLectureVote) return byLectureVote;
    const shared = new Map<string, number>();
    for (const k of keysOf.get(t.label) ?? []) {
      const who = citers.get(k) ?? [];
      for (const o of who) shared.set(o.chapter!, (shared.get(o.chapter!) ?? 0) + 1 / who.length);
    }
    const bySupports = clearWinner(shared, 1.5);
    if (bySupports) return bySupports;
    const lexical = new Map<string, number>();
    const own = new Set(words(t));
    for (const [chapter, b] of bag) {
      let score = 0;
      for (const w of own) if (b.has(w)) score += 1 / df(w);
      lexical.set(chapter, score);
    }
    return clearWinner(lexical, 1.5);
  };
  return topics.map((t) => (t.chapter == null ? { ...t, chapter: chapterOf(t) } : t));
}

/**
 * BLOCS DE L'ANNALE MODÈLE : les chapitres VOISINS (ordre du plan) qu'un même exercice de la dernière
 * annale du genre préparé couvre ensemble, quand chacun pèse moins que cet exercice. PHYS-114 :
 * magnétisme, induction et inductance forment l'exercice 3 (25 points sur 100) ; chacun à 5,7 % seul,
 * aucun n'entrait dans un examen de 4 exercices, et le blanc n'avait pas de magnétisme.
 *
 * L'annale modèle : celle de la mise en page relevée (`format_profile.layout.model`), sinon la plus
 * récente du genre préparé ; ses exercices d'après leurs en-têtes (lib/annale-exercises), sinon les
 * sections du format détecté. Un exercice couvre un chapitre quand il porte les mots de son titre ou
 * de ses notions (les mots de beaucoup de chapitres comptant peu), à la moitié au moins du chapitre le
 * mieux couvert. Rien de lisible, pas de plan, ou des chapitres non voisins : aucun bloc.
 */
export async function annaleBlocks(topics: CoverageTopic[]): Promise<string[][]> {
  const plan = (await q.all<{ title: string }>(`SELECT title FROM plan_chapters ORDER BY seq`).catch(() => [])).map((r) => r.title);
  const chapters = plan.filter((c) => topics.some((t) => t.chapter === c));
  if (chapters.length < 3) return [];
  const profile = await readStoredProfile().catch(() => null);
  if (!profile) return [];
  const model = profile.layout?.model ?? null;
  const genre = profile.annales_genre ?? "final";
  // L'énoncé, jamais son corrigé ; le modèle introuvable en base, la plus récente du genre.
  type Row = { sid: number | string; path: string | null; title: string | null; text: string | null };
  const statements = (rs: Row[]) => rs.filter((r) => !isSolutionName(r.path ?? "") && !isSolutionName(r.title ?? ""));
  const cols = `s.id AS sid, s.path AS path, s.title AS title, i.text AS text FROM items i JOIN sources s ON s.id = i.source_id`;
  let rows = model ? statements(await q.all<Row>(`SELECT ${cols} WHERE s.path = ? ORDER BY i.id`, `refs/${model}`).catch(() => [])) : [];
  if (!rows.length) rows = statements(await q.all<Row>(`SELECT ${cols} WHERE s.type = ? ORDER BY (s.year IS NULL), s.year DESC, s.id DESC, i.id`, genre).catch(() => []));
  const first = rows[0]?.sid;
  const text = rows.filter((r) => r.sid === first).map((r) => r.text ?? "").join("\n");
  const exercises = splitExercises(text);
  const units: { text: string; share: number }[] = exercises.length >= 2
    ? (() => {
      const known = exercises.every((e) => e.points != null && e.points > 0);
      const total = known ? exercises.reduce((s, e) => s + e.points!, 0) : exercises.length;
      return exercises.map((e) => ({ text: e.text, share: (100 * (known ? e.points! : 1)) / total }));
    })()
    : (profile.sections ?? []).length >= 2
      ? profile.sections.map((x) => ({ text: `${x.name} ${x.description ?? ""}`, share: 100 / profile.sections.length }))
      : [];
  if (!units.length) return [];

  // Mots d'une notion : ceux de 4 lettres et plus, et ses sigles (« RC transitoires », « RL/LC »).
  const notionWords = (label: string) => [...new Set([...tokenize(label, 4), ...(label.match(/\b[A-Z]{2,}\b/g) ?? []).map((x) => x.toLowerCase())])];
  // Le titre d'un chapitre compte comme une de ses notions (« Inductance », « Capacité »).
  const notions = [
    ...chapters.map((c) => ({ chapter: c, words: notionWords(c), title: true })),
    ...topics.filter((t) => t.chapter && chapters.includes(t.chapter)).map((t) => ({ chapter: t.chapter!, words: notionWords(t.label), title: false })),
  ].filter((t) => t.words.length);
  // Même mot, pluriel court compris (« onde »/« ondes », « force »/« forces ») : sameWord exige 5 lettres communes.
  const near = (a: string, b: string) => sameWord(a, b) || (Math.min(a.length, b.length) >= 4 && Math.abs(a.length - b.length) <= 2 && (a.startsWith(b) || b.startsWith(a)));
  // Part d'un chapitre dans l'examen (en %, quelle que soit l'échelle des poids), comparée à celle de l'exercice.
  const total = topics.reduce((s, t) => s + Math.max(0, t.weight), 0) || 1;
  const weightOf = (c: string) => (100 * topics.filter((t) => t.chapter === c).reduce((s, t) => s + Math.max(0, t.weight), 0)) / total;
  const blocks: string[][] = [];
  const used = new Set<string>();
  const words = units.map((u) => tokenize(u.text, 2));
  const inUnits = (w: string) => words.filter((have) => have.some((x) => near(w, x))).length;
  for (const have of words) {
    const u = units[words.indexOf(have)];
    // L'exercice traite une notion quand il en porte PLUS de la moitié des mots (son seul mot s'il n'en a
    // qu'un) : « Projectiles chargés » n'est pas traité par un exercice qui dit seulement « chargé ». Un
    // mot présent dans plus de la moitié des exercices de l'annale ne prouve rien ; un chapitre reconnu
    // à son SEUL titre exige que ce titre n'apparaisse dans aucun autre exercice (« circuit fermé »
    // dans un exercice d'induction ne fait pas du chapitre Circuits une partie du bloc).
    const hits = (t: (typeof notions)[number]) => t.words.filter((w) => have.some((x) => near(w, x)) && inUnits(w) * 2 <= units.length && (!t.title || inUnits(w) === 1)).length;
    const covered = chapters.filter((c) => notions.some((t) => t.chapter === c && hits(t) * 2 > t.words.length));
    if (covered.length > Math.ceil(chapters.length / 2)) continue;
    if (covered.length < 2 || covered.some((c) => used.has(c) || weightOf(c) >= u.share)) continue;
    // Voisins dans le plan : une suite sans trou. Un exercice qui mêle deux parties éloignées du cours
    // n'en fait pas un bloc (prudence : chaque chapitre reste servi à part).
    const at = covered.map((c) => plan.indexOf(c));
    if (Math.max(...at) - Math.min(...at) !== covered.length - 1) continue;
    for (const c of covered) used.add(c);
    blocks.push(covered);
  }
  return blocks;
}
