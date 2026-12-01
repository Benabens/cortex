/**
 * LECTURE DE CALENDRIER D'EXAMENS — parse un sous-ensemble ICS et rapproche les événements des cours.
 *
 * Module pur : aucun accès disque, réseau ou base, et aucune dépendance externe.
 */

export type CalEvent = { summary: string; description: string; location: string; date: string; time: string | null; durationMin: number | null; tz: string | null };
export type CourseRef = { id: string; names: string[] };

type IcsDate = {
  date: string;
  time: string | null;
  tz: string | null;
  minute: number;
  allDay: boolean;
};

function parseDate(value: string, params: Map<string, string>, timezone?: string): IcsDate | null {
  const allDay = params.get("VALUE")?.toUpperCase() === "DATE" || /^\d{8}$/.test(value);
  const match = allDay
    ? /^(\d{4})(\d{2})(\d{2})$/.exec(value)
    : /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = allDay ? 0 : Number(match[4]);
  const minute = allDay ? 0 : Number(match[5]);
  const second = allDay ? 0 : Number(match[6]);
  const stamp = Date.UTC(year, month - 1, day, hour, minute, second);
  const checked = new Date(stamp);
  if (checked.getUTCFullYear() !== year || checked.getUTCMonth() !== month - 1 || checked.getUTCDate() !== day
    || hour > 23 || minute > 59 || second > 59) return null;
  const plainDate = `${match[1]}-${match[2]}-${match[3]}`;
  if (allDay) return { date: plainDate, time: null, tz: null, minute: stamp / 60000, allDay: true };
  if (match[7] !== "Z") {
    return {
      date: plainDate,
      time: `${match[4]}:${match[5]}`,
      tz: params.get("TZID") ?? null,
      minute: stamp / 60000,
      allDay: false,
    };
  }
  if (!timezone) {
    return { date: plainDate, time: `${match[4]}:${match[5]}`, tz: "UTC", minute: stamp / 60000, allDay: false };
  }
  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).formatToParts(new Date(stamp));
    const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((item) => item.type === type)?.value;
    const localYear = part("year");
    const localMonth = part("month");
    const localDay = part("day");
    const localHour = part("hour");
    const localMinute = part("minute");
    if (!localYear || !localMonth || !localDay || !localHour || !localMinute) return null;
    return {
      date: `${localYear}-${localMonth}-${localDay}`,
      time: `${localHour}:${localMinute}`,
      tz: timezone,
      minute: stamp / 60000,
      allDay: false,
    };
  } catch {
    return null;
  }
}

function parseDuration(value: string): number | null {
  const match = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(value.toUpperCase());
  if (!match || !match.slice(1).some(Boolean)) return null;
  const minutes = Number(match[1] ?? 0) * 1440 + Number(match[2] ?? 0) * 60
    + Number(match[3] ?? 0) + Number(match[4] ?? 0) / 60;
  return Number.isFinite(minutes) && minutes >= 0 ? minutes : null;
}

function unescapeText(value: string): string {
  return value.replace(/\\([nN,;\\])/g, (_, escaped: string) => escaped === "n" || escaped === "N" ? "\n" : escaped);
}

export function parseIcs(text: string, opts?: { timezone?: string }): CalEvent[] {
  try {
    if (typeof text !== "string") return [];
    const lines = text.replace(/\r?\n[ \t]/g, "").split(/\r?\n/);
    const events: CalEvent[] = [];
    let block: string[] | null = null;
    let blocksRead = 0;
    for (const line of lines) {
      if (/^BEGIN:VEVENT\s*$/i.test(line)) {
        if (blocksRead >= 2000) break;
        block = [];
        blocksRead++;
        continue;
      }
      if (/^END:VEVENT\s*$/i.test(line)) {
        if (!block) continue;
        const properties = new Map<string, { value: string; params: Map<string, string> }>();
        for (const propertyLine of block) {
          const colon = propertyLine.indexOf(":");
          if (colon < 0) continue;
          const head = propertyLine.slice(0, colon).split(";");
          const name = head.shift()?.toUpperCase();
          if (!name || properties.has(name)) continue;
          const params = new Map<string, string>();
          for (const rawParam of head) {
            const equals = rawParam.indexOf("=");
            if (equals > 0) params.set(rawParam.slice(0, equals).toUpperCase(), rawParam.slice(equals + 1).replace(/^"(.*)"$/, "$1"));
          }
          properties.set(name, { value: propertyLine.slice(colon + 1), params });
        }
        const startProperty = properties.get("DTSTART");
        const start = startProperty && parseDate(startProperty.value, startProperty.params, opts?.timezone);
        if (start) {
          let durationMin: number | null = null;
          if (!start.allDay) {
            const endProperty = properties.get("DTEND");
            const end = endProperty && parseDate(endProperty.value, endProperty.params, opts?.timezone);
            if (end && !end.allDay) {
              const difference = end.minute - start.minute;
              durationMin = difference >= 0 ? difference : null;
            } else {
              durationMin = parseDuration(properties.get("DURATION")?.value ?? "");
            }
          }
          events.push({
            summary: unescapeText(properties.get("SUMMARY")?.value ?? ""),
            description: unescapeText(properties.get("DESCRIPTION")?.value ?? ""),
            location: unescapeText(properties.get("LOCATION")?.value ?? ""),
            date: start.date,
            time: start.time,
            durationMin,
            tz: start.tz,
          });
        }
        block = null;
        continue;
      }
      if (block) block.push(line);
    }
    return events.sort((left, right) => left.date.localeCompare(right.date)
      || (left.time === null ? -1 : right.time === null ? 1 : left.time.localeCompare(right.time)));
  } catch {
    return [];
  }
}

function normalize(value: string): string {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, " ").trim().replace(/\s+/g, " ");
}

export function looksLikeExam(e: CalEvent): boolean {
  const words = new Set(normalize(`${e.summary} ${e.description}`).split(" "));
  return ["exam", "exams", "examen", "examens", "final", "finals", "midterm", "partiel", "partiels",
    "prufung", "pruefung", "esame", "quiz", "oral", "written", "ecrit", "test"].some((word) => words.has(word));
}

function containsSequence(text: string, sequence: string): boolean {
  return ` ${text} `.includes(` ${sequence} `);
}

export function matchCourse(e: CalEvent, courses: CourseRef[]): string | null {
  const summary = normalize(e.summary);
  const description = normalize(e.description);
  let bestId: string | null = null;
  let bestScore = 0;
  let ambiguous = false;
  for (const course of courses) {
    let courseScore = 0;
    for (const name of course.names) {
      const normalizedName = normalize(name);
      if (/\d/.test(name)) {
        if (normalizedName && (containsSequence(summary, normalizedName) || containsSequence(description, normalizedName))) {
          courseScore = Math.max(courseScore, 3);
        }
      } else {
        const significantWords = normalizedName.split(" ").filter((word) => word.length >= 4);
        if (significantWords.length > 0 && significantWords.every((word) => containsSequence(summary, word))) {
          courseScore = Math.max(courseScore, 2);
        }
      }
    }
    if (courseScore > bestScore) {
      bestScore = courseScore;
      bestId = course.id;
      ambiguous = false;
    } else if (courseScore > 0 && courseScore === bestScore && course.id !== bestId) {
      ambiguous = true;
    }
  }
  return bestScore > 0 && !ambiguous ? bestId : null;
}
