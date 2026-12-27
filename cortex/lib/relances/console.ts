import { COMEBACK_EXAM_WINDOW_DAYS, EXAM_REMINDER_DAYS, plan } from "./engine";
import { RULES, reasonText } from "./rules";
import { DAY, FALLBACK_TZ, HOUR, atLocal, localDay } from "./time";
import type { Decision, Fact, Outcome, Reason, RuleId, Settings, Status, StudentFacts } from "./types";

/**
 * RELANCES, la console (lot C) : ce que montrent les écrans de /admin/relances, rangé à partir des
 * décisions du moteur. Aucune règle ici : on trie, on groupe, on compte et on nomme ce que
 * `engine.ts` a décidé. Pur (ni base, ni horloge) : le serveur et le navigateur l'appellent tous deux.
 * Les jours se lisent à Paris, l'heure du propriétaire de la console.
 */

export const CONSOLE_TZ = FALLBACK_TZ;

const WEEKDAYS = ["dimanche", "lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi"];
const MONTHS = ["janv.", "févr.", "mars", "avr.", "mai", "juin", "juil.", "août", "sept.", "oct.", "nov.", "déc."];

function parts(t: number, tz: string): { weekday: number; day: number; month: number; hour: number; minute: number } {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short", day: "numeric", month: "numeric", hour: "numeric", minute: "numeric", hourCycle: "h23" })
      .formatToParts(new Date(t)).map((x) => [x.type, x.value]),
  );
  return { weekday: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(p.weekday), day: Number(p.day), month: Number(p.month) - 1, hour: Number(p.hour), minute: Number(p.minute) };
}

/** « 9 déc. » */
export function shortDate(t: number, tz = CONSOLE_TZ): string {
  const p = parts(t, tz);
  return `${p.day} ${MONTHS[p.month]}`;
}

/** « 09:05 » */
export function clock(t: number, tz = CONSOLE_TZ): string {
  const p = parts(t, tz);
  return `${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`;
}

/** « Aujourd'hui », « Demain », « Hier », sinon « Mercredi 30 déc. ». */
export function dayLabel(t: number, now: number, tz = CONSOLE_TZ): string {
  const d = localDay(t, tz) - localDay(now, tz);
  if (d === 0) return "Aujourd'hui";
  if (d === 1) return "Demain";
  if (d === -1) return "Hier";
  const w = WEEKDAYS[parts(t, tz).weekday];
  return `${w[0].toUpperCase()}${w.slice(1)} ${shortDate(t, tz)}`;
}

/** « 2 mails », « 1 mail » */
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n > 1 ? many : one}`;

// ---------------- À venir ----------------

export type UpcomingGroup = { rule: RuleId; at: number; items: Decision[] };
export type UpcomingDay = { day: number; label: string; count: number; groups: UpcomingGroup[] };
export type Upcoming = { toApprove: Decision[]; days: UpcomingDay[]; laterReminders: number };

/** Ce qui part dans les deux jours (aujourd'hui et demain) : prévu, dû maintenant, ou retiré (pour le remettre). */
const SHOWN = new Set(["prevu", "a_envoyer", "retire"]);

/**
 * L'écran « À venir » : les mails qui attendent ton accord, puis aujourd'hui et demain, jour par
 * jour et mail par mail. Au-delà, seuls les rappels d'examen sont déjà datés : on les compte.
 */
export function upcoming(decisions: Decision[], now: number, tz = CONSOLE_TZ): Upcoming {
  const today = localDay(now, tz);
  const toApprove = decisions.filter((d) => d.status === "a_valider").sort((a, b) => a.at - b.at);
  const soon = decisions.filter((d) => SHOWN.has(d.status) && localDay(d.at, tz) <= today + 1).sort((a, b) => a.at - b.at);
  const byDay = new Map<number, Decision[]>();
  for (const d of soon) {
    const k = Math.max(today, localDay(d.at, tz));
    byDay.set(k, [...(byDay.get(k) ?? []), d]);
  }
  const days = [...byDay.entries()].sort((a, b) => a[0] - b[0]).map(([day, list]): UpcomingDay => {
    const groups = new Map<RuleId, Decision[]>();
    for (const d of list) groups.set(d.rule, [...(groups.get(d.rule) ?? []), d]);
    return {
      day,
      label: dayLabel(Math.max(now, list[0].at), now, tz),
      count: list.filter((d) => d.status !== "retire").length,
      groups: [...groups.entries()].map(([rule, items]) => ({ rule, at: items[0].at, items })).sort((a, b) => a.at - b.at),
    };
  });
  const laterReminders = decisions.filter((d) => d.rule === "examen_proche" && d.status === "prevu" && localDay(d.at, tz) > today + 1).length;
  return { toApprove, days, laterReminders };
}

// ---------------- journal ----------------

/** Une ligne du journal : une décision finale (partie, retenue, annulée, retirée), avec ce qu'on en sait. */
export type JournalEntry = {
  key: string;
  studentId: string;
  rule: RuleId;
  status: Status;
  reason: Reason | null;
  count?: number;
  at: number;
  outcome?: Outcome;
};

export type StatusTone = "done" | "accent" | "neutral" | "warn";

/**
 * Ce que la console dit d'une décision. Un mail parti « l'a fait » (l'étudiant a fait ce que le mail
 * proposait, peut-être sans lui) ou « a cliqué » : jamais « a marché ».
 */
export function statusText(e: Pick<JournalEntry, "rule" | "status" | "reason" | "count" | "outcome">): { pill: string; tone: StatusTone; detail: string } {
  switch (e.status) {
    case "envoye":
      if (e.outcome === "fait") return { pill: "L'a fait", tone: "done", detail: `il ${RULES[e.rule].goal}` };
      if (e.outcome === "clic") return { pill: "A cliqué", tone: "accent", detail: "" };
      return { pill: "Parti", tone: "neutral", detail: e.outcome === "trop_tot" ? "trop tôt pour savoir" : e.outcome === "sans_suite" ? "sans suite" : "" };
    case "retenu": return { pill: "Retenu", tone: "warn", detail: e.reason ? reasonText(e.reason, e.count) : "" };
    case "annule": return { pill: "Inutile", tone: "neutral", detail: e.reason ? reasonText(e.reason, e.count) : "" };
    case "retire": return { pill: "Retiré", tone: "neutral", detail: reasonText("retire") };
    case "a_valider": return { pill: "À valider", tone: "accent", detail: "" };
    default: return { pill: "Prévu", tone: "neutral", detail: "" };
  }
}

/** Raison regroupée pour les compteurs et le filtre : les limites ensemble, les conseils sans clic ensemble. */
export function reasonGroup(reason: Reason): string {
  if (reason === "trop_de_mails_semaine" || reason === "deja_un_mail_ce_jour") return "Aurait fait trop de mails";
  if (reason === "sans_clic") return "N'ouvre plus nos conseils";
  return reasonText(reason);
}

/** Minuscules sans accents, pour chercher « lea » dans « Léa ». */
export const fold = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

export type JournalFilter = { q: string; status: "tous" | "partis" | "non"; why: string };

/**
 * L'écran « Journal » : recherche (étudiant, adresse, nom du mail), puis partis ou non envoyés, et la
 * raison choisie depuis « Ces 7 derniers jours ». Les compteurs suivent la recherche et la raison.
 */
export function journalView(rows: JournalEntry[], people: ReadonlyMap<string, string>, f: JournalFilter): { rows: JournalEntry[]; counts: Record<JournalFilter["status"], number> } {
  const q = fold(f.q.trim());
  const matched = rows.filter((r) => {
    if (q && !fold(`${people.get(r.studentId) ?? ""} ${RULES[r.rule].name}`).includes(q)) return false;
    return !f.why || (r.status !== "envoye" && r.reason !== null && reasonGroup(r.reason) === f.why);
  });
  const partis = matched.filter((r) => r.status === "envoye");
  const non = matched.filter((r) => r.status !== "envoye");
  return { rows: f.status === "partis" ? partis : f.status === "non" ? non : matched, counts: { tous: matched.length, partis: partis.length, non: non.length } };
}

export type LastWeek = { sent: number; held: number; reasons: Array<{ label: string; n: number }>; top: { studentId: string; n: number } | null };

/**
 * « Ces 7 derniers jours » : mails partis, mails non envoyés par raison, et l'étudiant qui en a reçu
 * le plus (hors mails de service, qui ne comptent pas dans la limite).
 */
export function lastWeek(rows: JournalEntry[], now: number): LastWeek {
  const recent = rows.filter((r) => r.at > now - 7 * DAY && r.at <= now);
  const sent = recent.filter((r) => r.status === "envoye");
  const held = recent.filter((r) => r.status !== "envoye");
  const reasons = new Map<string, number>();
  for (const r of held) if (r.reason) reasons.set(reasonGroup(r.reason), (reasons.get(reasonGroup(r.reason)) ?? 0) + 1);
  const per = new Map<string, number>();
  for (const r of sent) if (RULES[r.rule].category !== "service") per.set(r.studentId, (per.get(r.studentId) ?? 0) + 1);
  const [top] = [...per.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  return {
    sent: sent.length,
    held: held.length,
    reasons: [...reasons.entries()].map(([label, n]) => ({ label, n })).sort((a, b) => b.n - a.n || a.label.localeCompare(b.label)),
    top: top ? { studentId: top[0], n: top[1] } : null,
  };
}

// ---------------- réglages : pression ----------------

export type Pressure = { histogram: [number, number, number, number, number]; total: number; top: number };

/**
 * Ce que donnerait un réglage sur les décisions d'une relecture (`replay`) : pour chaque étudiant, le
 * plus de mails reçus sur 7 jours glissants, hors service ; en histogramme 0, 1, 2, 3, 4 et plus.
 */
export function pressure(decisions: Decision[], studentIds: string[]): Pressure {
  const sent = new Map<string, number[]>();
  for (const d of decisions) {
    if (d.status !== "envoye" || RULES[d.rule].category === "service") continue;
    sent.set(d.studentId, [...(sent.get(d.studentId) ?? []), d.at]);
  }
  const histogram: Pressure["histogram"] = [0, 0, 0, 0, 0];
  let top = 0;
  let total = 0;
  for (const id of new Set([...studentIds, ...sent.keys()])) {
    const ts = sent.get(id) ?? [];
    total += ts.length;
    const worst = Math.max(0, ...ts.map((t) => ts.filter((u) => u >= t && u - t < 7 * DAY).length));
    histogram[Math.min(4, worst)]++;
    top = Math.max(top, worst);
  }
  return { histogram, total, top };
}

// ---------------- parcours ----------------

const delayWords = (n: number, unit: "h" | "j") =>
  unit === "j" ? plural(n, "jour") : n === 24 ? "Un jour" : n === 48 ? "Deux jours" : plural(n, "heure");

/** Délai en vigueur d'une règle, dans son unité. */
export const ruleDelay = (rule: RuleId, s: Pick<Settings, "delays">) => s.delays[rule] ?? RULES[rule].delay;

/** Délais proposés dans le panneau d'un mail. */
export const delayChoices = (rule: RuleId) => (RULES[rule].unit === "h" ? [1, 2, 3, 6, 24, 48] : [5, 7, 10, 14]);
export const delayLabel = (rule: RuleId, n: number) => {
  const w = delayWords(n, RULES[rule].unit);
  return w[0].toLowerCase() + w.slice(1);
};

/** La règle d'un mail en une phrase, avec le délai réglé. */
/** « 14, 7 et 2 jours » : les échéances du rappel d'examen, lues dans le moteur. */
export function examReminderDays(): string {
  const n = [...EXAM_REMINDER_DAYS];
  return `${n.slice(0, -1).join(", ")} et ${n.at(-1)} jours`;
}

const ONE_IN: Record<number, string> = { 2: "deux", 3: "trois", 4: "quatre", 5: "cinq", 10: "dix", 20: "vingt" };

/** La part du groupe témoin dite en mots : « un étudiant sur dix », sinon en pourcentage. */
export function holdoutLine(share: number): string {
  const n = Math.round(1 / share);
  if (share > 0 && ONE_IN[n] && Math.abs(1 / n - share) < 1e-9) return `Un étudiant sur ${ONE_IN[n]} ne reçoit ni conseil ni offre`;
  return `${Math.round(share * 100)} % des étudiants ne reçoivent ni conseil ni offre`;
}

export function ruleSentence(rule: RuleId, s: Pick<Settings, "delays">): string {
  const R = RULES[rule];
  const d = ruleDelay(rule, s);
  if (rule === "examen_proche") return `${examReminderDays()} avant un examen. Tous les examens proches dans un seul mail.`;
  if (rule === "sept_jours") return `Il ne vient plus depuis ${d} jours et il a un examen dans les ${COMEBACK_EXAM_WINDOW_DAYS} jours.`;
  return `${delayWords(d, R.unit)} après qu'il ${R.when}${R.unless ? `, s'il ${R.unless}` : ""}.`;
}

/** L'étudiant inventé du simulateur : jours après l'inscription ; au-delà des bornes, « jamais ». */
export type SimInput = { course: number; mcp: number; mock: number; exam: number; weekly: boolean; click: boolean };
export const SIM_NEVER = { course: 20, mcp: 30, mock: 30, exam: 42 } as const;
export const SIM_DEFAULT: SimInput = { course: 2, mcp: 30, mock: 9, exam: 24, weekly: false, click: true };
/** Fenêtre montrée par le simulateur (six semaines). */
export const SIM_SPAN_DAYS = 45;

export function simStudent(sim: SimInput, T: number): StudentFacts {
  const tz = CONSOLE_TZ;
  const facts: Fact[] = [{ kind: "signup", at: T }];
  const exams: StudentFacts["exams"] = [];
  if (sim.course < SIM_NEVER.course) {
    const co = T + sim.course * DAY + (sim.course ? 0 : HOUR / 2);
    facts.push({ kind: "course", at: co });
    if (sim.mcp < SIM_NEVER.mcp) facts.push({ kind: "mcp", at: Math.max(co + HOUR / 5, T + sim.mcp * DAY) });
    if (sim.mock < SIM_NEVER.mock) facts.push({ kind: "mock", at: Math.max(co + HOUR, T + sim.mock * DAY) });
    const examAt = sim.exam < SIM_NEVER.exam ? atLocal(localDay(T, tz) + sim.exam, 8.5, tz) : null;
    if (examAt !== null) exams.push({ course: "CS-202", courseId: "sim-cs-202", at: examAt });
    if (sim.weekly) for (let t = co + 5 * DAY; t < (examAt ?? T + SIM_SPAN_DAYS * DAY); t += 5 * DAY) facts.push({ kind: "activity", at: t });
  }
  return {
    id: "simulateur", locale: "fr", timezone: tz, facts: facts.sort((a, b) => a.at - b.at), exams, paid: false, offersOptIn: false,
    offersOffAt: null, tipsOffAt: null, remindersOffAt: null, bouncedAt: null, pausedAt: null,
  };
}

/**
 * Le simulateur du parcours : l'étudiant inventé passe par LE moteur (`plan`, en simulation), avec
 * les réglages du moment. `sent` : ce qu'il recevrait ; `held` : ce qui serait retenu, et pourquoi.
 */
export function simulate(settings: Settings, sim: SimInput, T: number): { student: StudentFacts; sent: Decision[]; held: Decision[] } {
  const student = simStudent(sim, T);
  const ds = plan({ student, settings, now: T + 60 * DAY, until: T + SIM_SPAN_DAYS * DAY, since: T, simulate: { click: () => sim.click } }).sort((a, b) => a.at - b.at);
  return { student, sent: ds.filter((d) => d.status === "envoye"), held: ds.filter((d) => d.status === "retenu") };
}

// ---------------- pourquoi ----------------

/** Première lettre en minuscule, sauf un sigle (« CS-202 » reste tel quel). */
export const lowerFirst = (s: string) => (/^\p{Lu}[\p{Lu}\d -]/u.test(s) ? s : s.charAt(0).toLowerCase() + s.slice(1));

function elapsed(from: number, to: number): string {
  const h = (to - from) / HOUR;
  if (h < 1.5) return "une heure";
  if (h < 24) return `${Math.round(h)} h`;
  return plural(Math.round(h / 24), "jour");
}

const daysUntil = (at: number, from: number) => localDay(at, CONSOLE_TZ) - localDay(from, CONSOLE_TZ);

/** Sur quoi part ce mail, en une ligne, depuis les faits de l'étudiant et la décision du moteur. */
export function whyLine(d: Decision, s: Pick<StudentFacts, "facts">): string {
  const signup = s.facts.find((f) => f.kind === "signup")?.at ?? d.factAt;
  const exam = d.exams?.[0];
  let line: string;
  switch (d.rule) {
    case "premier_cours": line = `Inscrit depuis ${elapsed(signup, d.at)}, aucun cours`; break;
    case "brancher_assistant": line = "Cours créé, ni Claude ni ChatGPT branché"; break;
    case "apres_premier_examen": line = "Vient de recevoir son premier examen blanc"; break;
    case "examen_proche": line = (d.exams ?? []).map((x) => `${x.course} dans ${plural(daysUntil(x.at, d.at), "jour")}`).join(", ") || "Examen proche"; break;
    case "sept_jours": line = `Pas venu depuis ${plural(Math.round((d.at - d.factAt) / DAY), "jour")}${exam ? `, ${exam.course} dans ${plural(daysUntil(exam.at, d.at), "jour")}` : ""}`; break;
    case "apres_examens": line = `Son dernier examen${exam ? ` (${exam.course})` : ""} est passé`; break;
    case "paiement_interrompu": line = "A commencé un paiement sans le finir"; break;
    case "credits_bas": line = "Plus assez de crédits pour un examen blanc"; break;
    case "pro_resilie": line = "A résilié son abonnement"; break;
  }
  if (d.log.some((l) => l.event === "reporte_jour" || l.event === "reporte_semaine")) line += ". Reporté pour ne pas en envoyer deux de suite";
  return line;
}

// ---------------- l'histoire d'un étudiant ----------------

const FACT_TEXT: Record<Fact["kind"], string> = {
  signup: "S'inscrit", course: "Crée un cours", mcp: "Branche son assistant", mock: "Reçoit un examen blanc", activity: "S'entraîne",
  checkout: "Commence un paiement", purchase: "Paie", credits_low: "Presque plus de crédits", cancel: "Résilie",
};

export type StoryItem = {
  at: number;
  kind: "fact" | "sent" | "held" | "planned" | "now" | "exam";
  title: string;
  detail: string;
  rule?: RuleId;
  key?: string;
};

function sentDetail(e: Pick<JournalEntry, "rule" | "status" | "reason" | "outcome">): string {
  const t = statusText(e);
  if (e.outcome === "fait") return `Parti. L'a fait : ${t.detail}`;
  if (e.outcome === "clic") return "Parti. A cliqué";
  return t.detail ? `Parti, ${t.detail}` : "Parti";
}

/**
 * Le panneau d'un étudiant : ce qu'il a fait, ce qu'il a reçu ou pas (journal, et envois connus du
 * moteur), maintenant, puis ce qui l'attend (mails du planning, examens). Les venues sont résumées
 * en une ligne (la dernière, et combien : `visitCount` quand seule la dernière est fournie).
 */
export function story(s: Pick<StudentFacts, "facts" | "exams">, planned: Decision[], journal: JournalEntry[], now: number, visitCount?: number): StoryItem[] {
  const items: StoryItem[] = [];
  const visits = s.facts.filter((f) => f.kind === "activity").sort((a, b) => a.at - b.at);
  const count = visitCount ?? visits.length;
  for (const f of s.facts) if (f.kind !== "activity") items.push({ at: f.at, kind: "fact", title: FACT_TEXT[f.kind], detail: "" });
  if (visits.length) items.push({ at: visits[visits.length - 1].at, kind: "fact", title: FACT_TEXT.activity, detail: count > 1 ? `dernière séance sur ${count}` : "" });

  const seen = new Set<string>();
  for (const e of journal) {
    seen.add(e.key);
    const base = { at: e.at, title: RULES[e.rule].name, rule: e.rule, key: e.key };
    if (e.status === "envoye") items.push({ ...base, kind: "sent", detail: sentDetail(e) });
    else items.push({ ...base, kind: "held", detail: e.status === "retire" ? "Tu l'as retiré" : `Pas envoyé : ${e.reason ? lowerFirst(reasonText(e.reason, e.count)) : "sans raison connue"}` });
  }
  for (const d of planned) {
    if (seen.has(d.key)) continue;
    const base = { at: d.at, title: RULES[d.rule].name, rule: d.rule, key: d.key };
    if (d.status === "envoye") items.push({ ...base, kind: "sent", detail: sentDetail(d) });
    else if (d.status === "prevu") items.push({ ...base, kind: "planned", detail: `Partira : ${lowerFirst(whyLine(d, s))}` });
    else if (d.status === "a_envoyer") items.push({ ...base, kind: "planned", detail: "Part au prochain passage de l'envoi" });
    else if (d.status === "a_valider") items.push({ ...base, kind: "planned", detail: "Attend ton accord" });
    else if (d.status === "retire") items.push({ ...base, kind: "held", detail: "Tu l'as retiré" });
    else if (d.at > now) items.push({ ...base, kind: "held", detail: `Ne partira pas : ${d.reason ? lowerFirst(reasonText(d.reason, d.count)) : "sans raison connue"}` });
  }
  items.push({ at: now, kind: "now", title: "Maintenant", detail: "" });
  for (const x of s.exams) if (x.at > now) items.push({ at: x.at, kind: "exam", title: `Examen : ${x.course}`, detail: "" });
  return items.sort((a, b) => b.at - a.at);
}
