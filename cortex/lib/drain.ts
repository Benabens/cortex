import type { ChildProcess } from "node:child_process";
import { subscribe, unsubscribe } from "node:diagnostics_channel";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Socket } from "node:net";

/**
 * ARRÊT GRACIEUX DU CONTENEUR — constat prod du 14-15/11/2026 : chaque fusion sur main
 * redéployait Railway et tuait les jobs en cours (job 20 perdu à 99 %, jobs 23 et 25 repris de
 * zéro par la pompe : 70 min et deux fois le coût pour le 25 ; quatre déploiements en trois heures).
 * Railway envoie SIGTERM à l'ancien déploiement puis SIGKILL après
 * RAILWAY_DEPLOYMENT_DRAINING_SECONDS (0 par défaut : rien ne survivait).
 *
 * Sur SIGTERM, le serveur :
 *  1. cesse de PRENDRE des jobs — un job créé ou repris pendant le drain reste en file, marqué
 *     « différé » (worker_id = 'deferred'), et le conteneur suivant le démarre à son boot ;
 *  2. laisse les workers qu'il a lancés FINIR, jusqu'à l'échéance du drain ;
 *  3. à l'échéance, arrête ceux qui tournent encore et les remet en file, différés, AVANT le
 *     SIGKILL : la reprise part de leur point de reprise (checkpoint_json) sans attendre la
 *     détection de zombie, et sans consommer de tentative (un déploiement n'est pas un échec) ;
 *  4. attend les requêtes HTTP en cours et les aides payées (débitées avant l'appel au modèle),
 *     dans les bornes de shutdownLimits ; une aide encore en cours à la borne est remboursée ;
 *  5. sort, tout de suite s'il n'y a rien en cours. Le serveur HTTP continue de répondre pendant
 *     tout ce temps : avec un volume, le nouveau conteneur ne démarre qu'après la sortie de l'ancien.
 *
 * Exige NEXT_MANUAL_SIG_HANDLE=1 (posé par le Dockerfile) : sinon `next start` sort dès le
 * SIGTERM, et ses workers détachés meurent avec le conteneur.
 */

export type TrackedWorker = { jobId: number; user: string; course: string; pid: number };

/**
 * Aide payée dont l'appel au modèle tourne dans CE process (débit déjà écrit, sous `ref`).
 * `cut` : l'arrêt a décidé de la rembourser ; vrai si des crédits ont été rendus (cf. paidAid).
 */
export type PaidAid = { kind: string; ref: string; cut?: Promise<boolean> };
/** Rembourse des aides ; les centièmes rendus, dans le même ordre. */
export type RefundAids = (aids: PaidAid[]) => Promise<number[]>;
/** Tâche de fond longue (sauvegarde) : `cut` l'arrête proprement quand le conteneur doit sortir. */
type Task = { label: string; cut: () => Promise<void> };

type HttpEntry = { req: IncomingMessage; res: ServerResponse };

type State = {
  draining: boolean; workers: Map<number, { w: TrackedWorker; exited: Promise<void> }>; handler: ((s: NodeJS.Signals) => void) | null; signals: number;
  starts: Set<Promise<void>>; http: Set<HttpEntry>; sockets: WeakMap<Socket, Set<HttpEntry>>; onRequest: ((m: unknown) => void) | null;
  aids: Set<PaidAid>; lastAidEnd: number; tasks: Set<Task>; wake: () => void;
};
const freshState = (): State => ({ draining: false, workers: new Map(), handler: null, signals: 0, starts: new Set(), http: new Set(), sockets: new WeakMap(), onRequest: null, aids: new Set(), lastAidEnd: 0, tasks: new Set(), wake: () => {} });

// globalThis : une seule instance par process, même après un rechargement à chaud du module.
const g = globalThis as { __cortexDrain?: State };
function state(): State {
  return (g.__cortexDrain ??= freshState());
}

export function isDraining(): boolean {
  return state().draining;
}

/** Workers lancés par CE process et encore vivants. */
export function runningWorkers(): TrackedWorker[] {
  return [...state().workers.values()].map((x) => x.w);
}

/**
 * Démarrage de worker en cours (admission, revendication : quelques requêtes SQL avant le spawn).
 * Un SIGTERM tombé à ce moment ne voyait aucun worker à attendre, et sortait sous le spawn. Rend la
 * fonction qui le déclare fini (worker suivi, ou job rendu à la file).
 */
export function trackStart(): () => void {
  const s = state();
  let done!: () => void;
  const p = new Promise<void>((resolve) => { done = resolve; });
  s.starts.add(p);
  return () => { s.starts.delete(p); done(); };
}

/** Suit un worker lancé par ce process jusqu'à sa sortie (startWorker). */
export function trackWorker(child: ChildProcess, meta: Omit<TrackedWorker, "pid">): void {
  if (!child.pid) return;
  const pid = child.pid;
  const s = state();
  const exited = new Promise<void>((resolve) => {
    // 'exit' arrive même sur un enfant détaché et unref() ; 'error' = spawn raté, rien ne tourne.
    const done = () => { s.workers.delete(pid); resolve(); };
    child.once("exit", done);
    child.once("error", done);
  });
  s.workers.set(pid, { w: { ...meta, pid }, exited });
}

/**
 * Compte les requêtes HTTP en cours, dès l'entrée dans le serveur de Node (canal de diagnostic
 * `http.server.request.start`) : `next start` crée ce serveur lui-même et ne le donne pas.
 * Une requête finit à 'finish' de sa réponse (envoi complet) ou à la fermeture de sa connexion (client
 * parti). Jamais à 'close' sur la réponse : en prod Next et Sentry y posent déjà 10 écouteurs, le nôtre
 * faisait le 11e (MaxListenersExceededWarning à chaque requête). Les sondes ne comptent pas.
 * Requêtes enchaînées sur une connexion (pipelining) : celles qui attendent leur tour n'ont pas de
 * 'close' quand elle tombe ; la fermeture de la connexion retire alors toutes les siennes. Un seul
 * écouteur par connexion, quel que soit le nombre de requêtes qu'elle porte.
 */
export function trackHttpRequests(): void {
  const s = state();
  if (s.onRequest) return;
  s.onRequest = (m) => {
    const { request: req, response: res } = m as { request: IncomingMessage; response: ServerResponse };
    if (req.url?.startsWith("/api/health")) return;
    const now = state();
    const entry = { req, res };
    now.http.add(entry);
    let mine = now.sockets.get(req.socket);
    if (!mine) {
      const entries = mine = new Set<HttpEntry>();
      now.sockets.set(req.socket, entries);
      req.socket.once("close", () => { for (const e of entries) now.http.delete(e); entries.clear(); now.wake(); });
    }
    const entries = mine;
    entries.add(entry);
    res.once("finish", () => { now.http.delete(entry); entries.delete(entry); now.wake(); });
  };
  subscribe("http.server.request.start", s.onRequest);
}

/** Requêtes à attendre : tout, sauf un flux d'événements ouvert en GET, qui ne finit jamais de lui-même. */
export function inFlightRequests(): number {
  return [...state().http].filter(({ req, res }) => !(req.method === "GET" && String(res.getHeader("content-type") ?? "").startsWith("text/event-stream"))).length;
}

/**
 * Enveloppe l'appel d'une aide payée, À PASSER à assistCall : la référence du débit est lue dans sa
 * preuve de paiement. Tant que l'appel tourne, l'arrêt l'attend ; à la borne, il est remboursé.
 * UNE SEULE ISSUE : finie avant la borne, l'aide n'est plus remboursable (retirée ici sans attente) ;
 * finie après, elle attend le verdict du remboursement, et n'est livrée que si rien n'a été rendu.
 */
export function paidAid<T>(kind: string, fn: () => Promise<T>): () => Promise<T> {
  return async () => {
    const { currentLlmProof } = await import("@/lib/llm/authorization");
    const proof = currentLlmProof();
    if (proof?.kind !== "assist") return fn();
    const s = state();
    const aid: PaidAid = { kind, ref: proof.ref };
    s.aids.add(aid);
    try {
      const out = await fn();
      if (aid.cut && await aid.cut) {
        const { LlmError } = await import("@/lib/llm/types");
        throw new LlmError("Mise à jour du serveur : cette aide a été interrompue et ses crédits rendus. Relance-la dans une minute.", "UNAVAILABLE");
      }
      return out;
    } finally {
      s.aids.delete(aid);
      s.lastAidEnd = Date.now();
      s.wake();
    }
  };
}

/**
 * Rend les aides coupées par notre arrêt, en crédits offerts (l'appel au modèle était parti).
 * Idempotent par référence, comme tout remboursement.
 */
export async function refundPaidAids(aids: PaidAid[]): Promise<number[]> {
  const { refundGeneration } = await import("@/lib/billing/credits");
  return Promise.all(aids.map((a) => refundGeneration(`assist ${a.kind}`, a.ref, undefined, 1, undefined, { afterSpend: true })));
}

/** Suit une tâche de fond longue. Rend la fonction qui la déclare finie. */
export function trackTask(label: string, cut: () => Promise<void>): () => void {
  const s = state();
  const task = { label, cut };
  s.tasks.add(task);
  return () => { s.tasks.delete(task); s.wake(); };
}

export type ShutdownLimits = {
  /** requêtes ordinaires, comptées depuis la fin des jobs */
  httpMs: number;
  /** aides payées en cours */
  aidMs: number;
  /** durée minimale de service après le signal */
  minServeMs: number;
  /** attendre aussi les tâches de fond (sauvegarde) */
  waitTasks: boolean;
  /** jamais au-delà, depuis le signal (SIGKILL de la plateforme) */
  hardMs: number;
};

/**
 * Bornes de l'arrêt. AVEC un volume (Railway pose RAILWAY_VOLUME_MOUNT_PATH), le conteneur suivant ne
 * démarre qu'à notre sortie : chaque seconde attendue est une coupure pour tout le monde → bornes
 * courtes, un peu plus longues pour une aide déjà payée. SANS volume, les deux conteneurs se
 * chevauchent : attendre ne coûte rien, et servir encore 30 s laisse le routeur déplacer le trafic.
 */
export function shutdownLimits(env: Record<string, string | undefined> = process.env): ShutdownLimits {
  const p = Number(env.RAILWAY_DEPLOYMENT_DRAINING_SECONDS);
  const platform = Number.isFinite(p) && p > 0 ? p : 0;
  const hardMs = platform ? (platform - Math.min(10, platform / 5)) * 1000 : Infinity;
  if (env.RAILWAY_VOLUME_MOUNT_PATH || !platform) return { httpMs: 10_000, aidMs: 30_000, minServeMs: 0, waitTasks: false, hardMs };
  return { httpMs: 600_000, aidMs: 600_000, minServeMs: Math.min(30, platform / 4) * 1000, waitTasks: true, hardMs };
}

/** Après la dernière aide : le temps d'écrire son résultat (ou son remboursement) et de répondre. */
const AID_GRACE_MS = 2_000;
/** Remboursements et arrêt des tâches de fond, avant la sortie. */
const CLEANUP_MS = 5_000;

/** Attend la fin des requêtes, des aides payées et (sans volume) des tâches de fond, dans les bornes. */
export async function drainRequests(o: { limits: ShutdownLimits; signalAt: number; refund?: RefundAids; log?: (m: string) => void }): Promise<void> {
  const log = o.log ?? (() => {});
  const s = state();
  const start = Date.now();
  let said = false;
  for (;;) {
    const now = Date.now();
    const http = inFlightRequests();
    const tasks = o.limits.waitTasks ? s.tasks.size : 0;
    const serveUntil = o.signalAt + o.limits.minServeMs;
    const busy = http + s.aids.size + tasks > 0;
    if (!busy && now >= serveUntil) break;
    const until = Math.min(o.signalAt + o.limits.hardMs, !busy ? serveUntil : Math.max(
      serveUntil, start + (s.aids.size ? Math.max(o.limits.aidMs, o.limits.httpMs) : o.limits.httpMs), s.lastAidEnd + AID_GRACE_MS,
    ));
    if (now >= until) {
      log(`borne atteinte : ${http} requête(s) et ${s.aids.size} aide(s) payée(s) encore en cours`);
      break;
    }
    if (!said) {
      said = true;
      log(`${http} requête(s), ${s.aids.size} aide(s) payée(s), ${tasks} tâche(s) de fond en cours : au plus ${Math.round((until - now) / 1000)} s`);
    }
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, until - now);
      s.wake = () => { clearTimeout(timer); resolve(); };
    });
  }
  const cleanup: Promise<unknown>[] = [];
  const left = [...s.aids];
  if (left.length && o.refund) {
    log(`${left.length} aide(s) payée(s) coupée(s) : remboursement`);
    const back = o.refund(left);
    // Posé dans le même tour que la décision : aucune de ces aides ne se livre entre les deux.
    left.forEach((a, i) => { a.cut = back.then((r) => r[i] > 0, () => false); });
    cleanup.push(back);
  }
  for (const t of s.tasks) {
    log(`${t.label} coupée par l'arrêt : le conteneur suivant la reprend`);
    cleanup.push(t.cut());
  }
  if (!cleanup.length) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    Promise.allSettled(cleanup).then((rs) => { for (const r of rs) if (r.status === "rejected") log(`nettoyage en échec : ${(r.reason as Error)?.message ?? r.reason}`); }),
    new Promise<void>((resolve) => { timer = setTimeout(() => { log("nettoyage non terminé à temps"); resolve(); }, CLEANUP_MS); }),
  ]);
  if (timer) clearTimeout(timer);
}

/** Marge gardée avant le SIGKILL de la plateforme : remettre les jobs en file et sortir proprement. */
const HANDOFF_MARGIN_S = 60;

/**
 * Temps accordé aux workers pour finir. CORTEX_DRAIN_SECONDS l'impose ; sinon
 * RAILWAY_DEPLOYMENT_DRAINING_SECONDS moins la marge de remise en file. 0 : aucun délai,
 * les jobs en cours sont remis en file tout de suite (la plateforme tue dans la foulée).
 */
export function drainBudgetMs(env: Record<string, string | undefined> = process.env): number {
  const own = Number(env.CORTEX_DRAIN_SECONDS);
  if (env.CORTEX_DRAIN_SECONDS && Number.isFinite(own) && own >= 0) return own * 1000;
  const platform = Number(env.RAILWAY_DEPLOYMENT_DRAINING_SECONDS);
  if (!Number.isFinite(platform) || platform <= 0) return 0;
  // Une marge d'au plus un quart du délai : un drain court garde l'essentiel pour finir.
  return Math.max(0, platform - Math.min(HANDOFF_MARGIN_S, platform / 4)) * 1000;
}

/** Attente des démarrages en cours au signal (quelques requêtes SQL). */
const STARTS_MS = 10_000;

/**
 * Attend la fin des workers suivis, au plus `budgetMs`. À l'échéance, `handOff` reçoit ceux qui
 * tournent encore (il les arrête et remet leurs jobs en file). Rend ce qui s'est passé.
 */
export async function drainWorkers(opts: { budgetMs: number; handOff: (w: TrackedWorker[]) => Promise<void>; log?: (m: string) => void }): Promise<{ finished: number; handedOff: number }> {
  const log = opts.log ?? (() => {});
  const s = state();
  // Les démarrages en cours d'abord : chacun finit en worker suivi ou rend son job à la file (startWorker).
  if (s.starts.size) {
    let late: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([Promise.all(s.starts), new Promise<void>((resolve) => { late = setTimeout(resolve, STARTS_MS); })]);
    if (late) clearTimeout(late);
  }
  const at = [...s.workers.values()];
  if (!at.length) return { finished: 0, handedOff: 0 };
  log(`${at.length} job(s) en cours : attente de leur fin (au plus ${Math.round(opts.budgetMs / 1000)} s)`);
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    Promise.all(at.map((x) => x.exited)),
    new Promise<void>((resolve) => { timer = setTimeout(resolve, opts.budgetMs); }),
  ]);
  if (timer) clearTimeout(timer);
  const left = runningWorkers();
  if (left.length) {
    log(`échéance du drain : ${left.length} job(s) encore en cours → remis en file, repris par le prochain conteneur`);
    await opts.handOff(left).catch((e) => log(`remise en file en échec : ${(e as Error)?.message ?? e}`));
  }
  return { finished: at.length - left.length, handedOff: left.length };
}

/**
 * Installe le gestionnaire SIGTERM/SIGINT (instrumentation.ts). Un second signal sort tout de
 * suite : un Ctrl-C répété en local, ou une plateforme qui insiste, n'attend pas le drain.
 */
export function installGracefulShutdown(opts: {
  handOff: (w: TrackedWorker[]) => Promise<void>;
  onDrainStart?: () => void;
  exit?: (code: number) => void;
  log?: (m: string) => void;
  budgetMs?: () => number;
  limits?: () => ShutdownLimits;
  /** rembourse les aides payées encore en cours à la borne */
  refund?: RefundAids;
}): void {
  const s = state();
  if (s.handler) return;
  const log = opts.log ?? ((m: string) => console.log(`[drain] ${m}`));
  const exit = opts.exit ?? ((code: number) => process.exit(code));
  const onSignal = (signal: NodeJS.Signals) => {
    const signalAt = Date.now();
    s.signals++;
    if (s.signals > 1) {
      log(`${signal} reçu de nouveau : sortie immédiate`);
      exit(0);
      return;
    }
    s.draining = true;
    log(`${signal} reçu : plus aucun nouveau job, les jobs en cours finissent`);
    try { opts.onDrainStart?.(); } catch { /* le drain continue */ }
    const budgetMs = (opts.budgetMs ?? (() => drainBudgetMs()))();
    void drainWorkers({ budgetMs, handOff: opts.handOff, log })
      .then((r) => log(`drain terminé : ${r.finished} job(s) fini(s), ${r.handedOff} remis en file`))
      .catch((e) => log(`drain interrompu : ${(e as Error)?.message ?? e}`))
      .then(() => drainRequests({ limits: (opts.limits ?? (() => shutdownLimits()))(), signalAt, refund: opts.refund, log }))
      .catch((e) => log(`attente des requêtes interrompue : ${(e as Error)?.message ?? e}`))
      .finally(() => exit(0));
  };
  s.handler = onSignal;
  process.on("SIGTERM", onSignal);
  process.on("SIGINT", onSignal);
}

/** Tests : remet l'état du process à zéro (gestionnaires retirés, plus de drain). */
export function resetDrainForTests(): void {
  const h = state().handler;
  if (h) {
    process.off("SIGTERM", h);
    process.off("SIGINT", h);
  }
  const onRequest = state().onRequest;
  if (onRequest) unsubscribe("http.server.request.start", onRequest);
  g.__cortexDrain = freshState();
}
