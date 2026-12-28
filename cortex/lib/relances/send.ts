import { authAll, authGet } from "@/db/auth-store";
import { sendEmail, type EmailOutcome } from "@/lib/email";
import { log } from "@/lib/metrics";
import { captureErrorThrottled } from "@/lib/observability";
import { publicOrigin } from "@/lib/public-url";
import { canSend } from "./engine";
import { clickToken, unsubToken } from "./links";
import { renderMail } from "./mails";
import { planAll, recheck } from "./planning";
import { RULES } from "./rules";
import { claimSend, markSent, readSettings, recordDecision, releaseSend } from "./store";
import type { Decision } from "./types";

/**
 * RELANCES, la tâche d'envoi (toutes les 30 min, une minuterie par processus). Aucune règle ici :
 * le planning vient du moteur (planning.planAll), le contrôle juste avant l'envoi aussi
 * (planning.recheck). Ordre pour chaque mail « à envoyer » :
 *
 *   claim unique (relance_sends) → interrupteur ET variable relus → contrôle refait par le moteur
 *   (préférences, désinscription, limites, accord) → transport (clé d'idempotence Resend) → parti.
 *
 * Rien ne part si RELANCES_ENABLED ≠ 1 ou si l'interrupteur est en pause : le passage calcule et
 * tient le journal, c'est tout. Le transport est injectable : les tests n'envoient jamais rien.
 */

type Env = Partial<Record<string, string | undefined>>;

export type OutgoingMail = {
  to: string;
  subject: string;
  text: string;
  html: string;
  idempotencyKey: string;
  headers: Record<string, string>;
  tags: Array<{ name: string; value: string }>;
  /** Les mails disent « réponds-moi » : RELANCES_REPLY_TO (sinon l'expéditeur reçoit les réponses). */
  replyTo?: string;
  /** Expéditeur des relances (RELANCES_FROM), sinon AUTH_EMAIL_FROM. */
  from?: string;
};
export type Transport = (m: OutgoingMail) => Promise<EmailOutcome>;

export type TickReport = {
  /** Envoi réel permis : la variable, et l'interrupteur allumé (ou un mail de service dû, que la pause n'arrête pas). */
  live: boolean;
  /** Configuration qui empêche d'écrire un mail correct (liens, adresse publique, expéditeur). */
  blocked: string | null;
  due: number;
  sent: number;
  held: number;
  failed: number;
  journaled: number;
};

const FINAL = new Set(["envoye", "retenu", "annule", "retire"]);

/** Tout ce qui empêche d'écrire un mail correct ; `real` : le vrai transport (Resend) est utilisé. */
export function relancesBlocker(env: Env, real: boolean): string | null {
  if (!env.AUTH_SECRET) return "AUTH_SECRET absente (liens signés impossibles)";
  if (!publicOrigin(env)) return "AUTH_URL absente (liens impossibles)";
  if (real && !env.RESEND_API_KEY) return "RESEND_API_KEY absente";
  if (real && !env.AUTH_EMAIL_FROM?.trim()) return "AUTH_EMAIL_FROM absente";
  return null;
}

/** Le vrai transport : lib/email (Resend). Utilisé seulement quand canSend() le permet. */
export const resendTransport: Transport = (m) => sendEmail(m);

type Recipient = { email: string; firstName: string | null; locale: "fr" | "en"; timezone: string | null; course: { code: string; id: string } | null };

async function recipient(userId: string): Promise<Recipient | null> {
  const u = await authGet<{ email: string | null; name: string | null; locale: string | null }>(`SELECT email, name, locale FROM users WHERE id = ?`, userId);
  if (!u?.email) return null;
  const first = await authAll<{ id: string; short: string; code: string | null }>(
    `SELECT id, short, code FROM courses WHERE owner_user_id = ? AND archived_at IS NULL ORDER BY created_at, id LIMIT 1`, userId,
  ).catch(() => []);
  // Fuseau choisi par l'étudiant (Compte) : jours et dates du mail comptés chez lui ; Paris sinon.
  const prefs = await authGet<{ timezone: string | null }>(`SELECT timezone FROM relance_prefs WHERE user_id = ?`, userId).catch(() => undefined);
  const name = u.name?.trim().split(/\s+/)[0] ?? null;
  return {
    email: u.email,
    // Un « nom » qui est en fait l'adresse (lien magique) ne sert pas de prénom.
    firstName: name && !name.includes("@") ? name : null,
    locale: u.locale === "en" ? "en" : "fr",
    timezone: prefs?.timezone ?? null,
    course: first[0] ? { code: first[0].code || first[0].short, id: first[0].id } : null,
  };
}

function compose(d: Decision, to: Recipient, idem: string, now: number, env: Env): { mail: OutgoingMail; version: string } | null {
  const origin = publicOrigin(env);
  if (!origin) return null;
  let broken = false;
  const link = (path: string) => {
    const t = clickToken({ key: d.key, path }, env);
    if (!t) broken = true;
    return `${origin}/api/relances/clic?t=${t ?? ""}`;
  };
  const category = RULES[d.rule].category;
  const unsub = unsubToken({ userId: d.studentId, category, locale: to.locale }, env);
  if (category !== "service" && !unsub) return null;
  const exams = d.exams ?? [];
  const mail = renderMail({
    rule: d.rule, locale: to.locale, firstName: to.firstName, now, timezone: to.timezone,
    course: exams[0]?.course ?? to.course?.code ?? null,
    courseId: exams[0]?.courseId ?? to.course?.id ?? null,
    exams: d.rule === "examen_proche" ? exams : [],
    link,
    unsubscribeUrl: unsub ? `${origin}/desinscription?t=${unsub}` : null,
  });
  if (broken) return null;
  return { version: mail.version, mail: {
    to: to.email, subject: mail.subject, text: mail.text, html: mail.html, idempotencyKey: idem,
    // RFC 8058 : la messagerie fait un POST sur cette adresse (désinscription en un clic) ; un GET
    // (scanner de lien) n'y désinscrit pas, il mène à la page de confirmation.
    headers: unsub ? { "List-Unsubscribe": `<${origin}/api/relances/desinscription?t=${unsub}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" } : {},
    tags: [{ name: "relance", value: idem }],
    ...(env.RELANCES_FROM?.trim() ? { from: env.RELANCES_FROM.trim() } : {}),
    ...(env.RELANCES_REPLY_TO?.trim() ? { replyTo: env.RELANCES_REPLY_TO.trim() } : {}),
  } };
}

export async function relancesTick(opts: { now?: number; env?: Env; transport?: Transport; plan?: typeof planAll } = {}): Promise<TickReport> {
  const now = opts.now ?? Date.now();
  const env = opts.env ?? process.env;
  const transport = opts.transport ?? resendTransport;
  const { settings, decisions } = await (opts.plan ?? planAll)({ now });
  // Envoi réel possible : la variable, puis l'interrupteur (le service, lui, n'est pas arrêté par la pause).
  const report: TickReport = { live: env.RELANCES_ENABLED === "1" && (settings.enabled || decisions.some((d) => d.status === "a_envoyer" && canSend(settings, env, d.rule))), blocked: relancesBlocker(env, !opts.transport), due: 0, sent: 0, held: 0, failed: 0, journaled: 0 };

  // Une décision = une ligne du journal : les mails partis et ceux qui ne partiront pas.
  for (const d of decisions) {
    if (FINAL.has(d.status) && d.at <= now) {
      await recordDecision(d, now);
      report.journaled++;
    }
  }
  const due = decisions.filter((d) => d.status === "a_envoyer");
  report.due = due.length;
  if (!report.live || report.blocked || !due.length) return report;

  for (const d of due) {
    const claim = await claimSend({ key: d.key, userId: d.studentId, rule: d.rule }, now);
    if (claim.state !== "won") continue;
    // Juste avant l'envoi, TOUT est relu : interrupteur et variable, puis le moteur sur la base du moment.
    // Refusé : on passe au suivant sans s'arrêter, un mail de service (« Pro résilié ») part pendant une pause.
    if (!canSend(await readSettings(), env, d.rule)) {
      await releaseSend(d.key, claim.token);
      report.live = false;
      continue;
    }
    const check = await recheck(d.key, d.studentId, now);
    if (!check.ok) {
      await releaseSend(d.key, claim.token);
      if (check.decision) await recordDecision(check.decision, now);
      report.held++;
      continue;
    }
    const to = await recipient(d.studentId);
    const composed = to && compose(check.decision ?? d, to, claim.idempotencyKey, now, env);
    if (!to || !composed) {
      await releaseSend(d.key, claim.token);
      report.failed++;
      continue;
    }
    const out = await transport(composed.mail);
    if (out.ok) {
      await markSent(d.key, claim.token, { sentAt: now, providerId: out.id, detail: { version: composed.version, locale: to.locale } });
      await recordDecision({ ...(check.decision ?? d), status: "envoye", reason: null, at: now }, now);
      report.sent++;
    } else if (out.uncertain) {
      // Issue inconnue : la réclamation reste ; reprise après 15 min avec la même clé d'idempotence.
      report.failed++;
      log("warn", "relances.send_uncertain", { rule: d.rule, reason: out.reason.slice(0, 160) });
    } else {
      // Refus net : rien n'est parti, la clé est rendue (nouvel essai au prochain passage).
      await releaseSend(d.key, claim.token);
      report.failed++;
      log("warn", "relances.send_refused", { rule: d.rule, reason: out.reason.slice(0, 160) });
    }
  }
  return report;
}

/** Toutes les 30 min, comme les autres tâches périodiques ; premier passage différé (base et jobs d'abord). */
export const RELANCES_TICK_MS = 30 * 60_000;

export function startRelancesScheduler(): NodeJS.Timeout {
  const g = globalThis as { __cortexRelancesTimer?: NodeJS.Timeout };
  if (g.__cortexRelancesTimer) clearInterval(g.__cortexRelancesTimer);
  const tick = () => relancesTick()
    .then((r) => { if (r.sent || r.failed || r.held) log("info", "relances.tick", r); })
    .catch((e) => captureErrorThrottled("relances.tick", e, { area: "relances", step: "tick" }));
  setTimeout(tick, 120_000).unref?.();
  g.__cortexRelancesTimer = setInterval(tick, RELANCES_TICK_MS);
  g.__cortexRelancesTimer.unref?.();
  return g.__cortexRelancesTimer;
}
