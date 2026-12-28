import { createHmac, timingSafeEqual } from "node:crypto";
import { authGet } from "@/db/auth-store";
import { log } from "@/lib/metrics";
import { captureError } from "@/lib/observability";
import { readText } from "@/lib/upload-limit";
import { readSend, readSettings, recordSendEvent, saveSettings, type SendRow } from "./store";
import { complaintVerdict } from "./rules";
import { DAY } from "./time";

/**
 * RELANCES, retours de Resend (webhook signé) : livré, rejeté, plainte. Public dans proxy.ts (Resend
 * ne porte pas de session) : la sécurité est la SIGNATURE (schéma Svix : HMAC-SHA256 de
 * « id.horodatage.corps BRUT », secret `whsec_…` = RESEND_WEBHOOK_SECRET, horodatage à 5 min près).
 * Idempotent : chaque retour ne date qu'une fois (store.recordSendEvent). Les clics ne viennent pas
 * d'ici (suivi des clics et des ouvertures de Resend NON utilisés) : ils passent par la redirection.
 *
 * Première plainte sur 30 jours : l'étudiant ne reçoit plus rien et une alerte part, sans coupure.
 * À partir de deux, et au-delà de 0,1 % des mails partis : l'interrupteur général est coupé
 * (trace admin_audit « system:plaintes ») et une alerte part (Sentry + journal).
 */

type Env = Partial<Record<string, string | undefined>>;
export type WebhookDeps = { env?: Env; now?: number; alert?: (message: string) => void };

const TOLERANCE_S = 5 * 60;

/** Vérifie la signature Svix d'un corps brut. En-têtes `svix-*` ou `webhook-*` (Standard Webhooks). */
export function verifyResendSignature(body: string, headers: Headers, secret: string, now = Date.now()): boolean {
  const h = (n: string) => headers.get(`svix-${n}`) ?? headers.get(`webhook-${n}`);
  const id = h("id");
  const ts = h("timestamp");
  const sigs = h("signature");
  if (!id || !ts || !sigs || !/^\d{1,12}$/.test(ts)) return false;
  if (Math.abs(now / 1000 - Number(ts)) > TOLERANCE_S) return false;
  const raw = secret.startsWith("whsec_") ? secret.slice(6) : secret;
  const key = Buffer.from(raw, "base64");
  if (!key.length) return false;
  const expected = Buffer.from(createHmac("sha256", key).update(`${id}.${ts}.${body}`).digest("base64"));
  return sigs.split(" ").some((entry) => {
    const [version, sig] = entry.split(",", 2);
    if (version !== "v1" || !sig) return false;
    const got = Buffer.from(sig);
    return got.length === expected.length && timingSafeEqual(got, expected);
  });
}

type ResendEvent = {
  type?: unknown;
  created_at?: unknown;
  data?: { email_id?: unknown; tags?: unknown; bounce?: { type?: unknown } };
};

/** L'étiquette « relance » posée à l'envoi (Resend la rend en objet ou en liste selon la version). */
function relanceTag(tags: unknown): string | null {
  if (Array.isArray(tags)) {
    const t = tags.find((x) => (x as { name?: unknown })?.name === "relance") as { value?: unknown } | undefined;
    return typeof t?.value === "string" ? t.value : null;
  }
  const v = (tags as Record<string, unknown> | null | undefined)?.relance;
  return typeof v === "string" ? v : null;
}

async function findSend(e: ResendEvent): Promise<SendRow | null> {
  const id = e.data?.email_id;
  const byId = typeof id === "string" && id ? await readSend(id, "providerId") : null;
  if (byId) return byId;
  const tag = relanceTag(e.data?.tags);
  return tag ? readSend(tag, "idempotencyKey") : null;
}

function defaultAlert(message: string): void {
  log("error", "relances.complaints", { message });
  captureError(new Error(message), { area: "relances", alert: "relances_complaints" });
}

/** Première plainte : prévient. Au-delà du seuil : coupe l'interrupteur (une fois) et prévient. */
async function guardComplaints(now: number, alert: (m: string) => void): Promise<void> {
  const since = new Date(now - 30 * DAY).toISOString();
  const r = await authGet<{ sent: number | string; complaints: number | string }>(
    `SELECT
       (SELECT count(*) FROM relance_sends WHERE status = 'sent' AND sent_at >= ?) AS sent,
       (SELECT count(*) FROM relance_sends WHERE complained_at IS NOT NULL AND complained_at >= ?) AS complaints`,
    since, since,
  );
  const sent = Number(r?.sent ?? 0);
  const complaints = Number(r?.complaints ?? 0);
  const verdict = complaintVerdict(sent, complaints);
  if (verdict === "ok") return;
  if (verdict === "notice") {
    alert(`Relances : première plainte pour spam en 30 jours (${sent} mails partis). Cet étudiant ne recevra plus rien ; les envois continuent. Une deuxième peut tout mettre en pause.`);
    return;
  }
  if (!(await readSettings()).enabled) return;
  await saveSettings({ enabled: false }, "system:plaintes", now);
  const pct = sent ? ((100 * complaints) / sent).toFixed(2) : "100";
  alert(`Relances coupées : ${complaints} plaintes pour ${sent} mails partis en 30 jours (${pct} %, seuil 0,1 %). Rallumer depuis /admin/relances après vérification.`);
}

export async function resendWebhookEndpoint(req: Request, deps: WebhookDeps = {}): Promise<Response> {
  const env = deps.env ?? process.env;
  const now = deps.now ?? Date.now();
  const secret = env.RESEND_WEBHOOK_SECRET;
  if (!secret) return Response.json({ error: "resend_webhook_not_configured" }, { status: 501 });
  const body = await readText(req, 256 * 1024); // corps BRUT, borné : indispensable à la signature
  if (!verifyResendSignature(body, req.headers, secret, now)) return Response.json({ error: "signature_invalid" }, { status: 401 });

  let e: ResendEvent;
  try {
    e = JSON.parse(body) as ResendEvent;
  } catch {
    return Response.json({ error: "body_invalid" }, { status: 400 });
  }
  const kind =
    e.type === "email.delivered" ? "delivered"
    : e.type === "email.complained" ? "complained"
    // Un rejet passager (boîte pleine, serveur indisponible) n'écarte pas l'adresse.
    : e.type === "email.bounced" && e.data?.bounce?.type !== "Transient" ? "bounced"
    : null;
  if (!kind) return Response.json({ ok: true, action: "ignored" });
  const send = await findSend(e);
  if (!send) return Response.json({ ok: true, action: "unknown_email" });
  const parsed = typeof e.created_at === "string" ? Date.parse(e.created_at) : NaN;
  const at = Number.isFinite(parsed) && parsed <= now ? parsed : now;
  await recordSendEvent(send.key, kind, at);
  // Un même retour rejoué par Resend ne prévient pas deux fois.
  if (kind === "complained" && !send.complainedAt) await guardComplaints(now, deps.alert ?? defaultAlert);
  return Response.json({ ok: true, action: kind });
}
