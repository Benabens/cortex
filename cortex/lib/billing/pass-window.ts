/**
 * FENÊTRE DU PASS EXAMENS (achat unique du 24/12/2026) — module PUR, sans base ni réseau :
 * le webhook (lib/billing/exam-pass) et l'écran des offres (date de fin affichée avant le
 * paiement) calculent la même fenêtre.
 *
 * Règle : les crédits du pass servent pendant les 6 semaines AVANT l'examen. Fin = fin de la
 * journée d'examen à Zurich (instant EXCLUSIF : minuit du lendemain, heure de Zurich) ; début =
 * max(achat, fin − 42 jours CALENDAIRES à Zurich). Date absente, passée, invalide ou à plus d'un an → [achat,
 * achat + 42 jours]. Instants au format de nowStr (« AAAA-MM-JJ HH:MM:SS », UTC).
 */

export const PASS_DAYS = 42;
const DAY_MS = 86_400_000;
/** Une date d'examen à plus d'un an n'est pas celle d'un examen qu'on prépare : refusée. */
const MAX_AHEAD_DAYS = 365;
const ZONE = "Europe/Zurich";

export type PassWindow = {
  /** Date d'examen retenue (AAAA-MM-JJ), null : fenêtre par défaut à partir de l'achat. */
  examDate: string | null;
  startsAt: string;
  /** Exclusif : le pass ne sert plus à partir de cet instant. */
  endsAt: string;
  /** Dernier jour ENTIER (heure de Zurich) où les crédits servent : ce que l'écran annonce « inclus ». */
  lastDay: string;
};

const toMs = (s: string) => new Date(`${s.replace(" ", "T")}Z`).getTime();
const toStr = (ms: number) => new Date(ms).toISOString().slice(0, 19).replace("T", " ");

/** Date civile (AAAA-MM-JJ) à Zurich d'un instant UTC (format nowStr). */
export function zurichDate(utc: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: ZONE, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(toMs(utc)));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

/** Décalage de Zurich sur UTC (minutes) à l'instant donné. */
function zurichOffsetMin(ms: number): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: ZONE, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).formatToParts(new Date(ms));
  const n = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  const wall = Date.UTC(n("year"), n("month") - 1, n("day"), n("hour"), n("minute"), n("second"));
  return Math.round((wall - ms) / 60_000);
}

/** Minuit (heure de Zurich) qui SUIT le jour `date` : l'instant UTC où ce jour se termine. */
function zurichEndOfDay(date: string): number {
  const [y, m, d] = date.split("-").map(Number);
  const midnightUtc = Date.UTC(y, m - 1, d + 1, 0, 0, 0);
  // Le changement d'heure a lieu à 2 h ou 3 h : le décalage du soir est celui de midi.
  return midnightUtc - zurichOffsetMin(Date.UTC(y, m - 1, d, 12)) * 60_000;
}

/** Date d'examen acceptable à l'instant `now` (AAAA-MM-JJ réelle, d'aujourd'hui à un an, Zurich), sinon null. */
export function validExamDate(input: unknown, now: string): string | null {
  if (typeof input !== "string") return null;
  const v = input.trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const real = new Date(Date.UTC(y, mo - 1, d));
  if (real.getUTCFullYear() !== y || real.getUTCMonth() !== mo - 1 || real.getUTCDate() !== d) return null;
  const today = zurichDate(now);
  if (v < today) return null;
  const [ty, tm, td] = today.split("-").map(Number);
  if ((real.getTime() - Date.UTC(ty, tm - 1, td)) / DAY_MS > MAX_AHEAD_DAYS) return null;
  return v;
}

/**
 * Dernier jour (Zurich) que la fin `endsAt` (exclusive) couvre EN ENTIER : le jour qui se termine
 * si la fin tombe à minuit, sinon la veille (fenêtre par défaut, achat + 42 jours à l'heure près).
 * Seule règle du « dernier jour » : aperçu avant paiement, reçu, écran et get_account_status.
 */
export function lastDayOfEnd(endsAt: string): string {
  const end = toMs(endsAt);
  const day = zurichDate(toStr(end - 1000));
  if (zurichEndOfDay(day) <= end) return day;
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10);
}

/** La fenêtre d'un pass acheté à `purchasedAt` pour l'examen du `examDate` (revalidé ici). */
export function passWindow(o: { examDate?: unknown; purchasedAt: string }): PassWindow {
  const bought = toMs(o.purchasedAt);
  const examDate = validExamDate(o.examDate, o.purchasedAt);
  if (!examDate) {
    const end = bought + PASS_DAYS * DAY_MS;
    return { examDate: null, startsAt: o.purchasedAt, endsAt: toStr(end), lastDay: lastDayOfEnd(toStr(end)) };
  }
  const end = zurichEndOfDay(examDate);
  // 42 jours CALENDAIRES à Zurich (minuit à minuit), pas 42 × 24 h : un changement d'heure dans la
  // fenêtre décalerait le début d'une heure. Début = fin du jour (examen − 42), soit minuit du jour −41.
  const [y, m, d] = examDate.split("-").map(Number);
  const start = zurichEndOfDay(new Date(Date.UTC(y, m - 1, d - PASS_DAYS)).toISOString().slice(0, 10));
  return { examDate, startsAt: toStr(Math.max(bought, start)), endsAt: toStr(end), lastDay: examDate };
}
