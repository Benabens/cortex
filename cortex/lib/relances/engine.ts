import { RULES } from "./rules";
import { DAY, HOUR, atLocal, isLocalSunday, localDay, localHour, zoneOrParis } from "./time";
import type { Decision, Exam, FactKind, LogEntry, Outcome, Pause, PlanInput, Reason, RuleId, SentMail, Settings, StudentFacts } from "./types";

/**
 * MOTEUR DES RELANCES, pur : mêmes entrées, mêmes décisions, sans base, sans horloge, sans réseau.
 * Le planning « À venir », le journal, la relecture des 30 jours, le simulateur et le contrôle refait
 * juste avant l'envoi passent TOUS par `plan` : aucune règle ne vit ailleurs.
 */

type Candidate = {
  rule: RuleId;
  factAt: number;
  factRef: string;
  dueAt: number;
  at: number;
  log: LogEntry[];
  daysBefore?: number;
  exams?: Exam[];
  /** Rappel d'examen : l'examen annoncé ; une fois passé, le rappel n'a plus de sens. */
  deadline?: number;
};

const minute = (t: number) => new Date(t).toISOString().slice(0, 16);

/** Valeur stable dans [0, 1[ tirée d'une chaîne (FNV-1a + brassage), pour étaler les heures d'envoi. */
export function hash01(s: string): number {
  let h = 2166136261;
  for (const c of s) {
    h ^= c.charCodeAt(0);
    h = Math.imul(h, 16777619);
  }
  h ^= h >>> 15;
  h = Math.imul(h, 2246822507);
  h ^= h >>> 13;
  return (h >>> 0) / 4294967296;
}

function delayMs(rule: RuleId, cfg: Settings): number {
  const r = RULES[rule];
  const d = cfg.delays[rule] ?? r.delay;
  return d * (r.unit === "j" ? DAY : HOUR);
}

/** Échéances du rappel d'examen (jours avant), et l'écart minimal entre deux rappels (jours). */
// Du plus loin au plus proche : un palier expire quand le suivant (indice + 1) est dû.
export const EXAM_REMINDER_DAYS = [14, 7, 2] as const;
export const EXAM_REMINDER_GAP_DAYS = 3;
/** « Sept jours sans venir » ne part que si un examen tombe dans cette fenêtre (jours). */
export const COMEBACK_EXAM_WINDOW_DAYS = 60;

/**
 * Examens qu'un rappel envoyé à `t` cite : ceux des 14 prochains jours, plus ceux dont une échéance
 * (14, 7, 2 jours) tombe dans les 3 jours suivants, puisque leur propre rappel sera regroupé avec lui.
 */
function examsSoon(s: StudentFacts, t: number): Exam[] {
  const absorbed = (x: Exam) => EXAM_REMINDER_DAYS.some((n) => x.at - n * DAY >= t && x.at - n * DAY < t + EXAM_REMINDER_GAP_DAYS * DAY);
  return s.exams.filter((x) => x.at > t && (x.at - t <= EXAM_REMINDER_DAYS[0] * DAY || absorbed(x))).sort((a, b) => a.at - b.at);
}

/**
 * Tous les mails qu'appellent les faits, avant toute retenue. Pas de rattrapage : un fait antérieur
 * à `since` (première mise en marche) n'appelle rien.
 */
function candidates(s: StudentFacts, cfg: Settings, until: number, since: number, sent: SentMail[]): Candidate[] {
  const out: Candidate[] = [];
  const first = (k: FactKind) => s.facts.filter((e) => e.kind === k).sort((a, b) => a.at - b.at)[0];
  const add = (rule: RuleId, factAt: number, dueAt: number, factRef = minute(factAt), extra: Partial<Candidate> = {}) => {
    if (factAt >= since && dueAt <= until) out.push({ rule, factAt, factRef, dueAt, at: dueAt, log: [], ...extra });
  };
  const simple: Array<[RuleId, FactKind]> = [
    ["premier_cours", "signup"], ["brancher_assistant", "course"], ["apres_premier_examen", "mock"],
    ["paiement_interrompu", "checkout"], ["credits_bas", "credits_low"], ["pro_resilie", "cancel"],
  ];
  for (const [rule, kind] of simple) {
    const e = first(kind);
    if (e) add(rule, e.at, e.at + delayMs(rule, cfg));
  }
  const co = first("course");
  if (!co) return out;
  const exams = [...s.exams].sort((a, b) => a.at - b.at);
  for (const x of exams) {
    EXAM_REMINDER_DAYS.forEach((n, i) => {
      const t = x.at - n * DAY;
      // Un rappel perd son sens dès que le palier suivant est dû (ou l'examen passé).
      const next = EXAM_REMINDER_DAYS[i + 1];
      const deadline = next === undefined ? x.at : x.at - next * DAY;
      if (t > co.at) add("examen_proche", t, t, `${x.courseId ?? x.course}@${minute(x.at)}#J${n}`, { daysBefore: n, exams: examsSoon(s, t), deadline });
    });
    // Le dernier examen de la session : aucun autre dans les 10 jours qui suivent.
    if (!exams.some((y) => y.at > x.at && y.at - x.at <= 10 * DAY)) {
      add("apres_examens", x.at, x.at + DAY + 1.5 * HOUR, `${x.courseId ?? x.course}@${minute(x.at)}`, { exams: [x] });
    }
  }
  // Sept jours sans venir : une venue suivie de 7 jours de silence, un examen dans les 60 jours ; au plus un par 30 jours.
  const visits = s.facts.map((e) => e.at).sort((a, b) => a - b);
  let last = -Infinity;
  visits.forEach((a, i) => {
    if (a < co.at || a < since) return;
    const t = a + delayMs("sept_jours", cfg);
    if (visits[i + 1] !== undefined && visits[i + 1] < t) return;
    const ex = exams.find((x) => x.at > t && x.at - t < COMEBACK_EXAM_WINDOW_DAYS * DAY);
    // L'espacement compte aussi les vrais envois : la venue qui avait appelé le précédent peut ne plus être connue.
    const key = `${s.id}|sept_jours|${minute(a)}`;
    const recent = sent.some((m) => m.rule === "sept_jours" && m.key !== key && Math.abs(t - m.sentAt) <= 30 * DAY);
    if (ex && t - last > 30 * DAY && !recent) {
      last = t;
      add("sept_jours", a, t, minute(a), { exams: [ex] });
    }
  });
  return out;
}

/** Au-delà de ce délai après la livraison, un clic est humain ; avant, c'est un scanner de liens. */
export const ROBOT_CLICK_MS = 10_000;

/** Le clic d'un mail parti compte-t-il ? Un clic quelques secondes après la livraison vient d'un robot. */
export function humanClick(m: SentMail): boolean {
  return m.clickedAt !== null && m.clickedAt - (m.deliveredAt ?? m.sentAt) >= ROBOT_CLICK_MS;
}

/** Ce qu'on sait après coup d'un mail parti à `sentAt` : jamais « a marché », seulement « l'a fait ». */
function outcomeOf(s: StudentFacts, rule: RuleId, sentAt: number, click: boolean, now: number): Outcome {
  const w = RULES[rule].windowDays * DAY;
  const g = (...kinds: FactKind[]) => s.facts.some((e) => kinds.includes(e.kind) && e.at > sentAt && e.at - sentAt <= w && e.at <= now);
  let did: boolean;
  switch (rule) {
    case "premier_cours": did = g("course"); break;
    case "brancher_assistant": did = g("mcp"); break;
    case "apres_premier_examen": did = g("mock"); break;
    case "examen_proche":
    case "sept_jours": did = g("activity", "mock"); break;
    case "apres_examens": did = click || g("course"); break;
    case "pro_resilie": did = click; break;
    case "paiement_interrompu":
    case "credits_bas": did = g("purchase"); break;
  }
  if (did) return "fait";
  if (click) return "clic";
  return now - sentAt < w ? "trop_tot" : "sans_suite";
}

/** Groupe témoin : toujours les mêmes étudiants, environ `share` d'entre eux. */
export function inHoldout(studentId: string, share: number): boolean {
  return hash01(`holdout:${studentId}`) < share;
}

/**
 * Un mail pas encore parti face aux pauses générales. « retenu » : il était en attente à un moment
 * d'une pause (devenu dû pendant, ou déjà dû et encore valable quand elle a commencé) ; il ne part
 * pas à la reprise. « cache » : pause en cours et pas encore dû, rien n'est annoncé (il partira si la
 * reprise vient avant sa date). Un mail expiré avant la pause garde sa propre raison.
 */
function pauseVerdict(pauses: readonly Pause[], dueAt: number, now: number, keepMs: number): "retenu" | "cache" | null {
  let hidden = false;
  for (const p of pauses) {
    if (p.from > now || p.from >= dueAt + keepMs || (p.to !== null && p.to <= p.from)) continue;
    if (p.to === null && dueAt > now) { hidden = true; continue; }
    if (p.to === null || dueAt < p.to) return "retenu";
  }
  return hidden ? "cache" : null;
}

/** L'étudiant a-t-il déjà fait ce que le mail lui proposerait, entre le fait et `known` ? */
function alreadyDone(s: StudentFacts, c: Candidate, known: number): boolean {
  const has = (kind: FactKind, after = -Infinity) => s.facts.some((e) => e.kind === kind && e.at > after && e.at <= known);
  switch (c.rule) {
    case "premier_cours": return has("course");
    case "brancher_assistant": return has("mcp");
    case "apres_premier_examen": return s.facts.filter((e) => e.kind === "mock" && e.at <= known).length > 1;
    case "sept_jours": return s.facts.some((e) => e.at > c.factAt && e.at <= known);
    case "paiement_interrompu":
    case "credits_bas": return has("purchase", c.dueAt - 2 * DAY);
    default: return false;
  }
}

export function plan(input: PlanInput): Decision[] {
  const { student: s, settings: cfg, now, until } = input;
  const tz = zoneOrParis(s.timezone);
  const since = input.since ?? cfg.firstStartedAt ?? now;
  const queue = candidates(s, cfg, until, since, input.history ?? []);
  const history = new Map((input.history ?? []).map((m) => [m.key, m]));
  const out: Decision[] = [];
  /** Mails partis ou appelés à partir : ce que comptent les limites et la règle des conseils sans clic. */
  const sent: Array<{ rule: RuleId; at: number; click: boolean }> = (input.history ?? []).map((m) => ({ rule: m.rule, at: m.sentAt, click: humanClick(m) }));
  let guard = 0;
  while (queue.length && guard++ < 2000) {
    queue.sort((a, b) => a.at - b.at || RULES[a.rule].priority - RULES[b.rule].priority);
    const c = queue.shift()!;
    const R = RULES[c.rule];
    const key = `${s.id}|${c.rule}|${c.factRef}`;
    const base = { key, rule: c.rule, studentId: s.id, factAt: c.factAt, dueAt: c.dueAt, log: c.log, daysBefore: c.daysBefore, exams: c.exams };

    // Déjà parti : c'est un fait, quels que soient les réglages d'aujourd'hui.
    const done = history.get(key);
    if (done) {
      out.push({ ...base, at: done.sentAt, status: "envoye", reason: null, outcome: outcomeOf(s, c.rule, done.sentAt, humanClick(done), now) });
      continue;
    }
    const mode = cfg.modes[c.rule];
    if (mode === "off") continue;
    // Pause générale : rien n'est mis de côté. Le service (« Pro résilié ») n'est pas arrêté par la pause.
    const paused = R.category === "service" ? null : pauseVerdict(input.pauses ?? [], c.dueAt, now, cfg.keepDays * DAY);
    if (paused === "cache") continue;
    if (paused === "retenu") {
      out.push({ ...base, at: c.dueAt, status: "retenu", reason: "en_pause" });
      continue;
    }
    // En vrai, un mail dû et pas parti partirait maintenant : fenêtre, dimanche et limites se jugent
    // à cet instant (un accord donné en retard ne fait pas partir deux mails d'un coup, la nuit).
    if (!input.simulate && c.at < now) c.at = now;

    // Fenêtre d'envoi, heure locale de l'étudiant, puis dimanche (sauf service).
    const jitter = hash01(s.id + c.rule);
    let t = c.at;
    const h = localHour(t, tz);
    if (h < cfg.hourFrom) t = atLocal(localDay(t, tz), cfg.hourFrom + jitter * 0.9, tz);
    else if (h >= cfg.hourTo) t = atLocal(localDay(t, tz) + 1, cfg.hourFrom + jitter * 0.9, tz);
    if (!cfg.sunday && R.category !== "service" && isLocalSunday(t, tz)) t = atLocal(localDay(t, tz) + 1, cfg.hourFrom + jitter * 0.9, tz);
    if (t !== c.at) {
      if (!c.log.length) c.log.push({ at: c.at, event: "hors_heures" });
      c.at = t;
      queue.push(c);
      continue;
    }

    // Ce qu'on sait au moment de décider : en simulation, un mail passé est jugé à son heure ;
    // en vrai, il part maintenant, donc tout ce qui s'est passé jusqu'à maintenant compte.
    const known = input.simulate ? Math.min(t, now) : now;
    const stop = (status: "retenu" | "annule" | "retire", reason: Reason, count?: number) => out.push({ ...base, at: t, status, reason, count });
    if (s.pausedAt !== null && s.pausedAt <= known) { stop("retenu", "suspendu"); continue; }
    if (s.bouncedAt !== null && s.bouncedAt <= known) { stop("retenu", "adresse_rejetee"); continue; }
    if (R.category === "conseil" && s.tipsOffAt !== null && s.tipsOffAt <= known) { stop("retenu", "refuse_conseils"); continue; }
    if (R.category === "rappel" && s.remindersOffAt !== null && s.remindersOffAt <= known) { stop("retenu", "refuse_rappels"); continue; }
    if (R.category === "offre" && s.offersOffAt !== null && s.offersOffAt <= known) { stop("retenu", "refuse_offres"); continue; }
    if (alreadyDone(s, c, known)) { stop("annule", "deja_fait"); continue; }
    if (R.category === "offre" && !s.paid && !s.offersOptIn) { stop("retenu", "offre_sans_accord"); continue; }
    if (cfg.holdout && (R.category === "conseil" || R.category === "offre") && inHoldout(s.id, cfg.holdoutShare)) { stop("retenu", "groupe_temoin"); continue; }
    if (c.rule === "examen_proche" && sent.some((x) => x.rule === "examen_proche" && x.at <= t && t - x.at < EXAM_REMINDER_GAP_DAYS * DAY)) {
      stop("annule", "regroupe");
      continue;
    }
    if (R.category === "conseil" && cfg.sleepAfter > 0) {
      const tips = sent.filter((x) => RULES[x.rule].category === "conseil" && x.at <= t).sort((a, b) => a.at - b.at).slice(-cfg.sleepAfter);
      if (tips.length === cfg.sleepAfter && tips.every((x) => !x.click) && t - tips[tips.length - 1].at < cfg.sleepDays * DAY) {
        stop("retenu", "sans_clic", cfg.sleepAfter);
        continue;
      }
    }
    if (R.category === "conseil" || R.category === "offre") {
      // Les rappels comptent ; le service non. Au-delà de la limite : reporté, puis abandonné.
      const counted = sent.filter((x) => RULES[x.rule].category !== "service" && x.at <= t).sort((a, b) => a.at - b.at);
      const week = counted.filter((x) => t - x.at < 7 * DAY);
      const sameDay = counted.filter((x) => localDay(x.at, tz) === localDay(t, tz)).length;
      const weeklyMax = Math.max(1, cfg.weeklyMax);
      let next = 0;
      let held: { event: LogEntry["event"]; reason: Reason; count: number } | null = null;
      if (week.length >= weeklyMax) {
        next = week[week.length - weeklyMax].at + 7 * DAY + 60_000;
        held = { event: "reporte_semaine", reason: "trop_de_mails_semaine", count: week.length };
      } else if (sameDay >= Math.max(1, cfg.dailyMax)) {
        next = atLocal(localDay(t, tz) + 1, cfg.hourFrom, tz);
        held = { event: "reporte_jour", reason: "deja_un_mail_ce_jour", count: sameDay };
      }
      if (held) {
        if (next - c.dueAt > cfg.keepDays * DAY) {
          stop("retenu", held.reason, held.count);
          continue;
        }
        c.log.push({ at: t, event: held.event });
        c.at = next;
        queue.push(c);
        continue;
      }
    }
    if (input.skipped?.has(key)) { stop("retire", "retire"); continue; }

    const waiting = mode === "ask" && !input.approved?.has(key);
    if (t <= now && !input.simulate) {
      // Dû et pas parti : il part maintenant, sauf s'il a trop attendu (rien ne part en retard),
      // ou si l'examen qu'il annonce est déjà passé.
      if (now - c.dueAt > cfg.keepDays * DAY || (c.deadline !== undefined && c.deadline <= now)) {
        stop("retenu", waiting ? "pas_valide_a_temps" : "trop_tard");
        continue;
      }
    }
    if (t <= now && input.simulate) {
      const click = input.simulate.click(key, c.rule);
      sent.push({ rule: c.rule, at: t, click });
      out.push({ ...base, at: t, status: "envoye", reason: null, outcome: outcomeOf(s, c.rule, t, click, now) });
      continue;
    }
    sent.push({ rule: c.rule, at: t, click: false });
    out.push({ ...base, at: t, status: waiting ? "a_valider" : t <= now ? "a_envoyer" : "prevu", reason: null });
  }
  return out;
}

/**
 * CONTRÔLE REFAIT JUSTE AVANT L'ENVOI, avec des faits relus à l'instant : le même moteur, sur
 * l'horizon `now`. `ok` seulement si ce mail est encore « à envoyer » (ni parti, ni retenu, ni
 * annulé, ni en attente d'accord, ni reporté) ; `decision` dit pourquoi sinon (null : le fait qui
 * l'appelait n'existe plus, ou la règle est coupée).
 */
export function checkBeforeSend(
  input: Omit<PlanInput, "until" | "simulate">,
  key: string,
): { ok: boolean; decision: Decision | null } {
  const decision = plan({ ...input, until: input.now }).find((d) => d.key === key) ?? null;
  return { ok: decision?.status === "a_envoyer", decision };
}

/**
 * Rien ne part sans la variable d'environnement RELANCES_ENABLED=1. Avec elle : l'interrupteur général
 * allumé, sauf pour le service (`rule` donnée), que la pause n'arrête pas. Sans `rule` : les deux.
 */
export function canSend(settings: Pick<Settings, "enabled">, env: Partial<Record<string, string | undefined>> = process.env, rule?: RuleId): boolean {
  if (env.RELANCES_ENABLED !== "1") return false;
  // Le service (« Pro résilié ») suit son propre mode : la pause générale ne l'arrête pas.
  return settings.enabled || (rule !== undefined && RULES[rule].category === "service");
}
