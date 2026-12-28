import { authAll } from "@/db/auth-store";
import { humanClick } from "./engine";
import { pressure, type JournalEntry, type Pressure } from "./console";
import { loadStudents } from "./facts";
import { planAll, replay } from "./planning";
import { PRESETS, RULE_ORDER } from "./rules";
import { pauseStudent, readDelivery, readHistory, readJournal, readPrefs, saveSettings, setOverride } from "./store";
import { DAY } from "./time";
import type { Decision, Exam, Fact, Mode, RuleId, Settings } from "./types";

/**
 * RELANCES, la console côté serveur (lot C) : ce que la page /admin/relances lit (planning, journal,
 * réglages, relecture des 30 jours, fiches des étudiants) et les gestes de l'admin, validés avant
 * d'atteindre la base. Toujours par la porte du socle (planning.ts, store.ts) : aucune règle ici.
 */

export type ConsoleStudent = {
  id: string;
  name: string;
  email: string;
  signupAt: number | null;
  locale: "fr" | "en";
  paid: boolean;
  paused: boolean;
  bounced: boolean;
  /** Faits, venues comprises seulement pour la dernière (`visits` dit combien). */
  facts: Fact[];
  visits: number;
  exams: Exam[];
};

export type ConsoleData = {
  now: number;
  /** RELANCES_ENABLED=1 : sans elle, rien ne part, même interrupteur allumé. */
  envEnabled: boolean;
  resendConfigured: boolean;
  fromAddress: string;
  settings: Settings;
  students: ConsoleStudent[];
  /** Planning du moteur (14 jours) : partis connus, à envoyer, prévus, à valider, retenus, retirés. */
  decisions: Decision[];
  /** Journal : décisions finales, le plus récent d'abord, avec le résultat à jour des mails partis. */
  journal: JournalEntry[];
  /** Clés des mails partis qu'un humain a cliqués (un clic de robot ne compte pas). */
  clicked: string[];
  /** Relecture des 30 derniers jours avec chaque préréglage de la limite (même moteur). */
  pressure: Record<keyof typeof PRESETS, Pressure>;
  delivery: { sent: number; bounced: number; complained: number };
};

export async function loadConsole(now = Date.now()): Promise<ConsoleData> {
  const [{ settings, students, decisions }, rows, history, prefs] = await Promise.all([
    planAll({ now }),
    readJournal({ limit: 2000 }),
    readHistory(),
    readPrefs(),
  ]);
  const ids = students.map((s) => s.id);
  const users = ids.length
    ? await authAll<{ id: string; name: string | null; email: string | null; created_at: unknown }>(
      `SELECT id, name, email, created_at FROM users WHERE id IN (${ids.map(() => "?").join(", ")})`, ...ids)
    : [];
  const byId = new Map(users.map((u) => [u.id, u]));

  const live = new Map(decisions.filter((d) => d.status === "envoye").map((d) => [d.key, d]));
  const journal: JournalEntry[] = rows.map((r) => ({
    key: r.key, studentId: r.userId, rule: r.rule, status: r.status, reason: r.reason, at: r.at,
    ...(r.count !== undefined ? { count: r.count } : {}),
    ...(r.status === "envoye" ? { outcome: live.get(r.key)?.outcome ?? r.detail.outcome } : {}),
  }));
  // Un mail parti que le journal ne porte pas encore (envoi en cours d'écriture) : il reste visible.
  const inJournal = new Set(journal.map((j) => j.key));
  for (const d of live.values()) {
    if (!inJournal.has(d.key) && d.at <= now) journal.push({ key: d.key, studentId: d.studentId, rule: d.rule, status: "envoye", reason: null, at: d.at, outcome: d.outcome });
  }
  journal.sort((a, b) => b.at - a.at || a.key.localeCompare(b.key));

  const presetEntries = await Promise.all(
    (Object.keys(PRESETS) as Array<keyof typeof PRESETS>).map(async (k) => {
      const ds = await replay({ now, days: 30, settings: { ...settings, weeklyMax: PRESETS[k].weeklyMax } });
      return [k, pressure(ds, ids)] as const;
    }),
  );

  const delivery = await readDelivery(now - 30 * DAY);


  return {
    now,
    envEnabled: process.env.RELANCES_ENABLED === "1",
    resendConfigured: !!process.env.RESEND_API_KEY?.trim(),
    fromAddress: process.env.RELANCES_FROM?.trim() || process.env.AUTH_EMAIL_FROM?.trim() || "Cortex <onboarding@resend.dev>",
    settings,
    students: students.map((s) => {
      const u = byId.get(s.id);
      const visits = s.facts.filter((f) => f.kind === "activity");
      const signup = s.facts.find((f) => f.kind === "signup")?.at ?? null;
      const p = prefs.get(s.id);
      return {
        id: s.id,
        name: u?.name?.trim() || u?.email?.split("@")[0] || s.id,
        email: u?.email ?? "",
        signupAt: signup,
        locale: s.locale,
        paid: s.paid,
        paused: s.pausedAt !== null,
        bounced: (p?.bouncedAt ?? null) !== null,
        facts: [...s.facts.filter((f) => f.kind !== "activity"), ...visits.slice(-1)],
        visits: visits.length,
        exams: s.exams,
      };
    }),
    decisions,
    journal,
    clicked: [...history.values()].flat().filter(humanClick).map((m) => m.key),
    pressure: Object.fromEntries(presetEntries) as ConsoleData["pressure"],
    delivery,
  };
}

// ---------------- gestes de l'admin ----------------

export type ConsoleAction =
  | { action: "approve" | "skip" | "restore"; key: string }
  | { action: "approve_all" | "restore_all"; keys: string[] }
  | { action: "settings"; patch: SettingsPatch }
  | { action: "pause_student"; userId: string; paused: boolean };

type SettingsPatch = Partial<Omit<Settings, "firstStartedAt">>;

/** Refus d'un geste : le champ fautif, nommé dans la réponse. */
export type Refusal = { field: string };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isRule = (v: string): v is RuleId => (RULE_ORDER as string[]).includes(v);
const isMode = (v: unknown): v is Mode => v === "auto" || v === "ask" || v === "off";

/** Champs réglables depuis la console et leur forme. Les bornes des nombres sont celles de `saveSettings` (store) ; celles des délais (1 à 60) vivent ici, le socle ne les borne pas. */
const NUMERIC = ["weeklyMax", "dailyMax", "hourFrom", "hourTo", "sleepAfter", "sleepDays", "keepDays", "holdoutShare"] as const;
const BOOLEAN = ["enabled", "sunday", "holdout"] as const;

/** Lit un réglage envoyé par la console : tout champ inconnu ou mal formé refuse l'ensemble. */
export function parseSettingsPatch(raw: unknown): { patch: SettingsPatch } | Refusal {
  if (!isObj(raw)) return { field: "patch" };
  const patch: SettingsPatch = {};
  for (const [k, v] of Object.entries(raw)) {
    if ((NUMERIC as readonly string[]).includes(k)) {
      if (typeof v !== "number" || !Number.isFinite(v)) return { field: k };
      (patch as Record<string, number>)[k] = v;
    } else if ((BOOLEAN as readonly string[]).includes(k)) {
      if (typeof v !== "boolean") return { field: k };
      (patch as Record<string, boolean>)[k] = v;
    } else if (k === "modes") {
      if (!isObj(v)) return { field: "modes" };
      const modes: Partial<Record<RuleId, Mode>> = {};
      for (const [r, m] of Object.entries(v)) {
        if (!isRule(r) || !isMode(m)) return { field: "modes" };
        modes[r] = m;
      }
      patch.modes = modes as Settings["modes"];
    } else if (k === "delays") {
      if (!isObj(v)) return { field: "delays" };
      const delays: Settings["delays"] = {};
      for (const [r, n] of Object.entries(v)) {
        if (!isRule(r) || typeof n !== "number" || !Number.isFinite(n) || n <= 0 || n > 60) return { field: "delays" };
        delays[r] = n;
      }
      patch.delays = delays;
    } else return { field: k };
  }
  return { patch };
}

/** Lit le corps d'un geste ; un refus nomme le champ illisible. */
export function parseAction(raw: unknown): ConsoleAction | Refusal {
  if (!isObj(raw)) return { field: "action" };
  switch (raw.action) {
    case "approve":
    case "skip":
    case "restore":
      return typeof raw.key === "string" && raw.key.length <= 300 ? { action: raw.action, key: raw.key } : { field: "key" };
    case "approve_all":
    case "restore_all":
      return Array.isArray(raw.keys) && raw.keys.length <= 500 && raw.keys.every((k) => typeof k === "string") ? { action: raw.action, keys: raw.keys as string[] } : { field: "keys" };
    case "settings": {
      const p = parseSettingsPatch(raw.patch);
      return "field" in p ? p : { action: "settings", patch: p.patch };
    }
    case "pause_student":
      if (typeof raw.userId !== "string") return { field: "userId" };
      return typeof raw.paused === "boolean" ? { action: "pause_student", userId: raw.userId, paused: raw.paused } : { field: "paused" };
    default:
      return { field: "action" };
  }
}

const userOf = (key: string) => key.split("|")[0] ?? "";

/**
 * Applique un geste de l'admin. Valider ou retirer : seulement une clé du planning en cours (pas un
 * mail déjà parti) ; remettre : une clé bien formée d'un étudiant des relances. Chaque geste est
 * tracé dans admin_audit (par le socle pour les accords et les réglages, ici pour la suspension).
 * « Valider » pose un accord : l'envoi (lot B) le lira au prochain passage, rien ne part d'ici.
 */
export async function applyAction(a: ConsoleAction, actorId: string, now = Date.now()): Promise<{ ok: true } | Refusal> {
  if (a.action === "settings") {
    await saveSettings(a.patch, actorId, now);
    return { ok: true };
  }
  if (a.action === "pause_student") {
    const students = await loadStudents(now);
    if (!students.some((s) => s.id === a.userId)) return { field: "userId" };
    await pauseStudent(a.userId, a.paused, actorId, now);
    return { ok: true };
  }
  const { decisions, students } = await planAll({ now });
  // Valider : seulement un mail qui attend ton accord. Retirer : un mail qui attend ou qui va partir.
  const waiting = new Set(decisions.filter((d) => d.status === "a_valider").map((d) => d.key));
  const removable = new Set(decisions.filter((d) => d.status === "a_valider" || d.status === "prevu" || d.status === "a_envoyer").map((d) => d.key));
  const restorable = (key: string) => {
    const [user, rule] = key.split("|");
    return !!user && !!rule && isRule(rule) && students.some((s) => s.id === user);
  };
  if ("keys" in a) {
    const ok = a.action === "approve_all" ? (k: string) => waiting.has(k) : restorable;
    if (!a.keys.length || !a.keys.every(ok)) return { field: "keys" };
    for (const k of a.keys) await setOverride(k, userOf(k), a.action === "approve_all" ? "approve" : null, actorId, now);
    return { ok: true };
  }
  if (a.action === "restore") {
    if (!restorable(a.key)) return { field: "key" };
    await setOverride(a.key, userOf(a.key), null, actorId, now);
    return { ok: true };
  }
  if (!(a.action === "approve" ? waiting : removable).has(a.key)) return { field: "key" };
  await setOverride(a.key, userOf(a.key), a.action === "approve" ? "approve" : "skip", actorId, now);
  return { ok: true };
}
