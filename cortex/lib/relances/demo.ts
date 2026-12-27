import { authRun } from "@/db/auth-store";
import { replay } from "./planning";
import { DEFAULT_SETTINGS } from "./rules";
import { claimSend, markSent, recordDecision, recordSendEvent, saveSettings, savePrefs } from "./store";
import { DAY, HOUR } from "./time";

/**
 * DONNÉES DE DÉMONSTRATION LOCALES des relances : treize étudiants fictifs (adresses @example.test)
 * qui couvrent chaque état du planning et du journal, pour développer la console (lot C) et
 * l'intégration (lot E). Les réglages globaux sont écrits (mise en marche il y a 20 jours, laissé allumé : sans RELANCES_ENABLED rien ne part) :
 * sur une base qui en avait déjà, la date de première mise en marche existante est gardée. Jamais contre la prod : `seedRefusal` refuse toute base qui n'est pas
 * locale, et `seedRelancesDemo` le revérifie. Relançable : il efface d'abord ses propres lignes.
 *
 *   cd cortex && node_modules/.bin/tsx scripts/relances-seed.ts
 */

export const DEMO_PREFIX = "demo-relances-";

/** Raison du refus, ou null si la base est locale (SQLite, PGlite, Postgres sur cette machine). */
export function seedRefusal(env: Partial<Record<string, string | undefined>>): string | null {
  if (env.NODE_ENV === "production") return "NODE_ENV=production : refusé, ce seed est pour le développement local";
  if (Object.keys(env).some((k) => k.startsWith("RAILWAY_"))) return "variables Railway présentes : refusé, ce seed ne tourne jamais sur Railway";
  if ((env.DB_DRIVER ?? "sqlite").trim() !== "postgres") return null;
  const url = env.DATABASE_URL ?? "";
  if (url.startsWith("pglite://")) return null;
  try {
    const host = new URL(url).hostname.replace(/^\[|\]$/g, "");
    if (["localhost", "127.0.0.1", "::1"].includes(host)) return null;
    return `base non locale (${host}) : refusé, ce seed n'écrit que dans une base locale`;
  } catch {
    return "DATABASE_URL illisible : refusé, ce seed n'écrit que dans une base locale";
  }
}

type DemoStudent = {
  n: string;
  name: string;
  locale?: "fr" | "en";
  signup: number;
  course?: number;
  mcp?: number;
  mocks?: number[];
  visits?: number[];
  exams?: number[];
  checkout?: number;
  paid?: number;
  cancel?: number;
  prefs?: Parameters<typeof savePrefs>[1];
  bounced?: number;
};

const COURSES = ["CS-202", "MATH-203", "PHYS-101", "COMP 201", "ECON 110"];

function cast(now: number): DemoStudent[] {
  const h = (x: number) => now + x * HOUR;
  const d = (x: number) => now + x * DAY;
  return [
    { n: "01", name: "Léa M.", signup: h(-1) },
    { n: "02", name: "Hugo P.", signup: d(-2), course: d(-2) + HOUR },
    { n: "03", name: "Inès K.", signup: d(-10), course: d(-10) + HOUR, mcp: d(-9), mocks: [d(-3), d(-1)] },
    { n: "04", name: "Thomas R.", signup: d(-15), course: d(-15) + HOUR, mcp: d(-14), visits: [d(-4), d(-2)], exams: [9.1] },
    { n: "05", name: "Sara B.", signup: d(-12), course: d(-12) + HOUR, mcp: d(-11), visits: [d(-1)], exams: [15, 15.4, 15.8, 16.2, 16.6] },
    { n: "06", name: "Nathan D.", signup: d(-6), course: d(-6) + HOUR, prefs: { tipsOff: true } },
    { n: "07", name: "Chloé A.", signup: d(-8), course: d(-8) + HOUR, mcp: d(-8) + 2 * HOUR, checkout: d(-2) },
    { n: "08", name: "Yanis T.", locale: "en", signup: d(-5), course: d(-5) + HOUR, mcp: d(-5) + 2 * HOUR, checkout: h(-1), prefs: { offersOptIn: true } },
    { n: "09", name: "Emma L.", signup: d(-4), bounced: d(-3) },
    { n: "10", name: "Paul G.", signup: d(-18), course: d(-18) + HOUR, mcp: d(-17), paid: d(-16), cancel: d(-1) },
    { n: "11", name: "Noah F.", signup: d(-19), course: d(-19) + HOUR, mcp: d(-18), visits: [d(-12)], exams: [30] },
    { n: "12", name: "Adam S.", signup: d(-5), course: d(-5) + 0.5 * HOUR },
    { n: "13", name: "Jeanne V.", locale: "en", signup: h(-1), prefs: { timezone: "America/New_York" } },
  ];
}

const iso = (t: number) => new Date(t).toISOString();

async function wipe(): Promise<void> {
  const like = `${DEMO_PREFIX}%`;
  for (const table of ["course_creation_events", "oauth_grants", "gen_events", "tenants", "checkout_locks", "stripe_purchases", "subscriptions", "accounts"]) {
    await authRun(`DELETE FROM ${table} WHERE user_id LIKE ?`, like);
  }
  await authRun(`DELETE FROM courses WHERE owner_user_id LIKE ?`, like);
  for (const table of ["relance_prefs", "relance_sends", "relance_decisions", "relance_overrides"]) await authRun(`DELETE FROM ${table} WHERE user_id LIKE ?`, like);
  await authRun(`DELETE FROM users WHERE id LIKE ?`, like);
  await authRun(`DELETE FROM admin_audit WHERE actor_id = 'demo-seed'`);
}

/**
 * Écrit les étudiants fictifs, met les réglages en « allumé » (mise en marche
 * il y a 20 jours, rappels et résiliation en Automatique), puis rejoue les 20 derniers jours pour
 * remplir l'historique des envois et le journal. Rien ne part : aucun transport n'est appelé.
 */
export async function seedRelancesDemo(now = Date.now()): Promise<{ students: number; sent: number; journal: number }> {
  const refusal = seedRefusal(process.env);
  if (refusal) throw new Error(refusal);
  await wipe();
  const students = cast(now);
  for (const s of students) {
    const id = `${DEMO_PREFIX}${s.n}`;
    await authRun(
      `INSERT INTO users (id, email, name, created_at, signup_method, locale) VALUES (?, ?, ?, ?, 'email', ?)`,
      id, `${id}@example.test`, s.name, iso(s.signup), s.locale ?? "fr",
    );
    if (s.course !== undefined) {
      await authRun(`INSERT INTO course_creation_events (course_id, user_id, created_at) VALUES (?, ?, ?)`, `${id}-c0`, id, iso(s.course));
      const exams = s.exams?.length ? s.exams : [null];
      for (const [i, e] of exams.entries()) {
        const code = COURSES[(Number(s.n) + i) % COURSES.length];
        await authRun(
          `INSERT INTO courses (id, owner_user_id, name, short, code, exam_date, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
          `${id}-c${i}`, id, `${code} (démo)`, code, code, e === null ? null : iso(now + e * DAY), iso(s.course),
        );
      }
    }
    if (s.mcp !== undefined) {
      await authRun(`INSERT INTO oauth_grants (id, user_id, client_id, client_name, scope, resource, created_at, last_used_at) VALUES (?, ?, 'demo', 'Claude', 'mcp', 'demo', ?, ?)`, `${id}-g`, id, iso(s.mcp), iso(s.mcp));
    }
    for (const m of s.mocks ?? []) {
      await authRun(`INSERT INTO gen_events (user_id, bucket, kind, course, day, created_at) VALUES (?, 'gen', 'exam', ?, ?, ?)`, id, `${id}-c0`, iso(m).slice(0, 10), iso(m));
    }
    for (const v of s.visits ?? []) {
      await authRun(`INSERT INTO gen_events (user_id, bucket, kind, course, day, created_at) VALUES (?, 'assist', 'drill', ?, ?, ?)`, id, `${id}-c0`, iso(v).slice(0, 10), iso(v));
    }
    if (s.checkout !== undefined) await authRun(`INSERT INTO checkout_locks (user_id, session_id, created_at) VALUES (?, ?, ?)`, id, `cs_demo_${s.n}`, iso(s.checkout));
    if (s.paid !== undefined) await authRun(`INSERT INTO stripe_purchases (session_id, user_id, credits_centi, created_at) VALUES (?, ?, 0, ?)`, `cs_demo_paid_${s.n}`, id, iso(s.paid));
    if (s.cancel !== undefined) {
      await authRun(
        `INSERT INTO subscriptions (user_id, status, plan, cancel_at_period_end, status_at, updated_at) VALUES (?, 'active', 'pro_monthly', 1, ?, ?)`,
        id, iso(s.cancel), iso(s.cancel),
      );
    }
    if (s.prefs) await savePrefs(id, s.prefs, s.signup + HOUR);
  }

  // Des cours écrits en SQL brut : le cache des cours de chaque processus doit les revoir (db/courses-store).
  const { touchCourses } = await import("@/db/courses-store");
  await touchCourses();

  const started = now - 20 * DAY;
  await saveSettings({ enabled: true }, "demo-seed", started);
  const settings = await saveSettings(
    { modes: { ...DEFAULT_SETTINGS.modes, examen_proche: "auto", pro_resilie: "auto" } },
    "demo-seed",
    // Laissé en marche : une pause générale retient tout ce qui devient dû pendant elle, la démo
    // n'aurait plus rien « À venir ». Base locale sans RELANCES_ENABLED : rien ne part de toute façon.
    started + 60_000,
  );

  // Les 20 derniers jours rejoués : ce qui serait parti part dans l'historique, le reste au journal.
  let sent = 0;
  let journal = 0;
  const past = await replay({ now, days: 20, settings: { ...settings, firstStartedAt: started } });
  for (const d of past.filter((x) => x.studentId.startsWith(DEMO_PREFIX))) {
    if (d.status === "envoye") {
      const c = await claimSend({ key: d.key, userId: d.studentId, rule: d.rule }, d.at);
      if (c.state !== "won") continue;
      await markSent(d.key, c.token, { sentAt: d.at, providerId: `demo_${sent}` });
      await recordSendEvent(d.key, "delivered", d.at + 4000);
      if (sent % 2 === 0) await recordSendEvent(d.key, "clicked", d.at + 2 * HOUR);
      sent++;
    }
    await recordDecision(d, d.at);
    journal++;
  }
  for (const s of students.filter((x) => x.bounced !== undefined)) {
    await authRun(
      `INSERT INTO relance_prefs (user_id, bounced_at, updated_at) VALUES (?, ?, ?) ON CONFLICT (user_id) DO UPDATE SET bounced_at = excluded.bounced_at`,
      `${DEMO_PREFIX}${s.n}`, iso(s.bounced!), iso(s.bounced!),
    );
  }
  return { students: students.length, sent, journal };
}
