/**
 * SUIVI D'ERREURS — OPTIONNEL et sans données personnelles.
 *
 * Sans `SENTRY_DSN`, rien ne change : aucun SDK n'est chargé, ni sur le serveur
 * ni dans le navigateur. Avec la variable, les erreurs du serveur, des workers
 * et du navigateur partent chez Sentry — mais Cortex traite du matériel de cours
 * et des identités d'étudiants : l'événement est NETTOYÉ avant envoi (aucun
 * e-mail, aucun identifiant, aucun en-tête, aucun cookie, aucun corps de
 * requête, aucun prompt ni énoncé, URL sans paramètres ; cf.
 * lib/observability-scrub). Chaque événement porte le commit déployé (release)
 * et l'environnement (production / preview). Les journaux JSON de lib/metrics
 * restent la source primaire ; Sentry n'est qu'une alerte.
 *
 * Les paquets sont chargés dynamiquement : s'ils sont absents, l'application
 * démarre quand même (dégradation silencieuse). `@sentry/node` sur le serveur et
 * `@sentry/browser` dans le navigateur, plutôt que `@sentry/nextjs` : ce dernier
 * tire webpack et le binaire sentry-cli (~100 Mo dans l'image) pour l'envoi des
 * source maps, que nous n'utilisons pas. Les erreurs de rendu et de route non
 * gérées arrivent par le crochet `onRequestError` de Next (instrumentation.ts).
 */
import type { Instrumentation } from "next";
import { log } from "@/lib/metrics";
import {
  ERROR_TUNNEL, scrubEvent, scrubSpan, sentryEnvironment, sentryRelease,
  type ClientErrorTrackingConfig, type MinimalEvent,
} from "@/lib/observability-scrub";

export { redactMessage, scrubEvent } from "@/lib/observability-scrub";

type SentryLike = {
  init: (options: Record<string, unknown>) => void;
  captureException?: (e: unknown, hint?: Record<string, unknown>) => void;
  flush?: (timeoutMs?: number) => Promise<boolean>;
};
export type InitResult = "disabled" | "enabled" | "unavailable";

let _sentry: SentryLike | null = null;

function tracesSampleRate(): number {
  const n = Number(process.env.SENTRY_TRACES_SAMPLE_RATE);
  return Number.isFinite(n) && n >= 0 && n <= 1 ? n : 0;
}

/**
 * Démarre le suivi d'erreurs si (et seulement si) `SENTRY_DSN` est posé.
 * `service` distingue le serveur du worker dans les alertes.
 */
export async function initErrorTracking(
  opts: { load?: () => Promise<SentryLike>; service?: string } = {},
): Promise<InitResult> {
  const dsn = process.env.SENTRY_DSN?.trim();
  if (!dsn) return "disabled";
  const load = opts.load ?? (() => import("@sentry/node") as unknown as Promise<SentryLike>);
  try {
    const sentry = await load();
    sentry.init({
      dsn,
      environment: sentryEnvironment(process.env),
      release: sentryRelease(process.env),
      sendDefaultPii: false,
      tracesSampleRate: tracesSampleRate(),
      initialScope: { tags: { service: opts.service ?? "web" } },
      beforeSend: (event: MinimalEvent) => scrubEvent(event),
      // Une transaction est un événement : même nettoyage. Un span n'en est pas un.
      beforeSendTransaction: (event: MinimalEvent) => scrubEvent(event),
      beforeSendSpan: (span: Record<string, unknown>) => scrubSpan(span),
    });
    _sentry = sentry;
    log("info", "observability.sentry_enabled", { service: opts.service ?? "web" });
    return "enabled";
  } catch (e) {
    log("warn", "observability.sentry_unavailable", { message: e instanceof Error ? e.message.slice(0, 160) : String(e) });
    return "unavailable";
  }
}

/** Le suivi d'erreurs est-il actif (SENTRY_DSN posé, SDK chargé) ? Sinon, un événement n'irait nulle part. */
export function errorTrackingActive(): boolean {
  return !!_sentry?.captureException;
}

/** Envois différés en cours (lib/failure-report : un échec de job attend la réclamation de sa clé). */
const _pending = new Set<Promise<unknown>>();

/** Suit un envoi différé : flushErrorTracking l'attend avant de vider la file du SDK. */
export function trackPendingCapture(p: Promise<unknown>): void {
  _pending.add(p);
  p.catch(() => {}).finally(() => _pending.delete(p));
}

/** Compte `e` comme déjà envoyée : signalée sous une autre forme (lib/failure-report), elle ne repart pas. */
export function markReported(e: unknown): void {
  if (e && typeof e === "object") _reported.add(e);
}

/** Niveau et regroupement d'un événement (sinon : « error », groupé par Sentry sur la pile). */
export type CaptureOptions = { level?: "error" | "warning"; fingerprint?: string[] };

/**
 * Exceptions déjà envoyées par ce process : une erreur signalée là où elle est née (lib/failure-report)
 * puis relevée plus haut (route non gérée, outil MCP) ne fait qu'un événement.
 */
const _reported = new WeakSet<object>();

/**
 * Signale une erreur DÉJÀ gérée (le journal reste la source primaire). No-op si
 * le suivi n'est pas actif. Les étiquettes passées ici doivent rester techniques
 * — jamais d'e-mail, de contenu de cours ni d'identifiant d'utilisateur.
 */
export function captureError(e: unknown, tags: Record<string, string> = {}, opts: CaptureOptions = {}): void {
  if (!_sentry?.captureException) return;
  if (e && typeof e === "object") {
    if (_reported.has(e)) return;
    _reported.add(e);
  }
  try {
    _sentry.captureException(e, { tags, ...(opts.level ? { level: opts.level } : {}), ...(opts.fingerprint ? { fingerprint: opts.fingerprint } : {}) });
  } catch {
    /* le suivi d'erreurs ne doit jamais casser le chemin d'exécution */
  }
}

const _lastAlertAt = new Map<string, number>();

/**
 * captureError au plus une fois par `everyMs` et par `key`, dans ce process : une panne qui
 * se répète à chaque requête (signature refusée, e-mail qui ne part pas) prévient sans vider
 * le quota Sentry. Rend true quand l'alerte est partie.
 */
export function captureErrorThrottled(key: string, e: unknown, tags: Record<string, string> = {}, everyMs = 3600_000): boolean {
  if (!alertDue(key, everyMs)) return false;
  captureError(e, tags);
  return true;
}

/** Vrai au plus une fois par `everyMs` et par `key` dans ce process (le bridage de captureErrorThrottled). */
export function alertDue(key: string, everyMs = 3600_000): boolean {
  const now = Date.now();
  if (now - (_lastAlertAt.get(key) ?? -Infinity) < everyMs) return false;
  _lastAlertAt.set(key, now);
  return true;
}

/** (tests) réarme toutes les alertes bridées. */
export function resetErrorTrackingThrottleForTests(): void { _lastAlertAt.clear(); }

/**
 * Attend l'envoi des erreurs en file (au plus `timeoutMs` en tout). L'envoi du SDK
 * est asynchrone : un worker qui appelle process.exit juste après captureError
 * perdait l'événement. Les envois différés (trackPendingCapture) sont attendus
 * d'abord, sur le même délai. No-op si le suivi n'est pas actif ; ne lève jamais.
 */
export async function flushErrorTracking(timeoutMs = 2_000): Promise<void> {
  if (!_sentry?.flush) return;
  try {
    const deadline = Date.now() + timeoutMs;
    if (_pending.size) {
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([Promise.allSettled([..._pending]), new Promise((r) => { timer = setTimeout(r, timeoutMs); })]);
      clearTimeout(timer);
    }
    await _sentry.flush(Math.max(1, deadline - Date.now()));
  } catch {
    /* idem captureError */
  }
}

/** Contexte que Next passe à `onRequestError` (instrumentation.ts). */
export type RequestErrorContext = Parameters<Instrumentation.onRequestError>[2];

/**
 * Erreur NON gérée d'un rendu ou d'une route, remontée par Next. On garde le
 * MODÈLE de route (« /api/drill », « /cours/[slug] ») et jamais la requête :
 * son chemin réel, ses paramètres et ses en-têtes portent l'identité et le cours.
 */
export function captureRequestError(e: unknown, context: RequestErrorContext): void {
  captureError(e, { kind: "request", route: context.routePath, routeType: context.routeType });
}

/**
 * Servi au RUNTIME par GET /api/relais, que le navigateur interroge au
 * chargement : le DSN n'est jamais figé dans le build (pas de NEXT_PUBLIC_), ni
 * dans les pages prérendues au build, qui n'ont pas les variables de la prod.
 */
export function clientErrorTrackingConfig(env: Partial<NodeJS.ProcessEnv> = process.env): ClientErrorTrackingConfig | null {
  const dsn = env.SENTRY_DSN?.trim();
  if (!dsn) return null;
  const release = sentryRelease(env);
  return { dsn, environment: sentryEnvironment(env), ...(release ? { release } : {}), tunnel: ERROR_TUNNEL };
}

/** (tests) oublie le SDK chargé. */
export function resetErrorTrackingForTests(): void { _sentry = null; }
