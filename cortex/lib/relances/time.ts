/**
 * Heures locales sans dépendance : l'écart d'un fuseau à un instant vient d'Intl (base IANA de
 * Node), donc les changements d'heure sont justes. Fuseau absent ou inconnu : Europe/Paris.
 */
export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;
export const FALLBACK_TZ = "Europe/Paris";

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(tz: string): Intl.DateTimeFormat {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
    });
    formatters.set(tz, f);
  }
  return f;
}

/** Le fuseau donné s'il est connu d'Intl, sinon Europe/Paris. */
export function zoneOrParis(tz: string | null | undefined): string {
  if (!tz) return FALLBACK_TZ;
  try {
    formatter(tz);
    return tz;
  } catch {
    return FALLBACK_TZ;
  }
}

/** Écart (ms) entre l'heure locale du fuseau et UTC à l'instant `t`. */
export function offsetAt(t: number, tz: string): number {
  const p: Record<string, number> = {};
  for (const x of formatter(tz).formatToParts(new Date(t))) if (x.type !== "literal") p[x.type] = Number(x.value);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(t / 1000) * 1000;
}

/** Numéro du jour local (jours depuis l'époque, à l'heure locale). */
export function localDay(t: number, tz: string): number {
  return Math.floor((t + offsetAt(t, tz)) / DAY);
}

/** Heure locale décimale (9,5 = 9 h 30). */
export function localHour(t: number, tz: string): number {
  const local = t + offsetAt(t, tz);
  return (((local % DAY) + DAY) % DAY) / HOUR;
}

/** Dimanche à l'heure locale. */
export function isLocalSunday(t: number, tz: string): boolean {
  return new Date(localDay(t, tz) * DAY).getUTCDay() === 0;
}

/** Instant UTC du jour local `day` à l'heure locale décimale `hour`. */
export function atLocal(day: number, hour: number, tz: string): number {
  const wall = day * DAY + hour * HOUR;
  let t = wall - offsetAt(wall, tz);
  t = wall - offsetAt(t, tz);
  return t;
}
