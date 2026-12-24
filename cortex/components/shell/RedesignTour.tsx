"use client";

import { Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { useTranslations } from "use-intl/react";
import { buttonClass } from "@/components/ui/Button";
import { useCourse } from "@/lib/ux/api";
import { REDESIGN_REPLAY_PARAM, type RedesignNoticeEvent } from "@/lib/onboarding/redesign-notice-config";

/**
 * ANNONCE DU NOUVEAU DESIGN — visite en trois arrêts, montrée une fois aux comptes qui ont connu
 * l'ancienne interface (état sur le compte : lib/onboarding/redesign-notice). Un halo glisse sur la
 * vraie page : la liste des cours, la Méthode, le bouton principal. Un arrêt dont la cible n'est
 * pas affichée (pas de cours, pas de bouton principal, autre page) est sauté et le compteur suit.
 *
 * Dialogue modal natif : le reste de la page est inerte, le focus reste dans la bulle et revient
 * où il était ; Échap, un clic hors de la bulle et « Passer » ferment pour de bon.
 * `?annonce=1` (lien « Nouveautés » de Compte) la rejoue sans rien écrire sur le compte.
 */

type StopId = "courses" | "method" | "primary";
type Stop = { id: StopId; target: HTMLElement; ring: HTMLElement | null };
type Box = { left: number; top: number; width: number; height: number };

const ORDER: StopId[] = ["courses", "method", "primary"];
/** Pages où la visite n'apparaît jamais d'elle-même : un examen en cours ne s'interrompt pas. */
const NEVER_ON = ["/mock/"];
const PAD = 6;
const EDGE = 12;
const DESKTOP = "(min-width: 1024px)";
const SEEN_KEY = "cortex-redesign-notice";

function visible(el: Element | null): el is HTMLElement {
  if (!(el instanceof HTMLElement) || el.closest("[inert], [aria-hidden='true']")) return false;
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0;
}

function firstVisible(selector: string): HTMLElement | null {
  for (const el of document.querySelectorAll(selector)) if (visible(el)) return el;
  return null;
}

/** Les arrêts que la page affiche en ce moment, dans l'ordre de la visite. */
export function resolveStops(): Stop[] {
  const stops: Stop[] = [];
  const courses = firstVisible('[data-tour="courses"]');
  if (courses) stops.push({ id: "courses", target: courses, ring: null });
  const nav = firstVisible('[data-tour="method"]');
  const install = firstVisible('main section[aria-labelledby="install-title"]');
  const methodTarget = install ?? nav;
  if (methodTarget) stops.push({ id: "method", target: methodTarget, ring: install ? nav : null });
  const primary = Array.from(document.querySelectorAll<HTMLElement>("main a, main button")).find(
    (el) => el.classList.contains("bg-primary") && !(el instanceof HTMLButtonElement && el.disabled) && visible(el),
  );
  if (primary) stops.push({ id: "primary", target: primary, ring: null });
  return stops;
}

async function record(event: RedesignNoticeEvent): Promise<void> {
  try {
    await fetch("/api/account/redesign-notice", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ event }),
      keepalive: true,
    });
  } catch { /* l'annonce ne doit jamais coincer l'étudiant */ }
}

function reducedMotion(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function seenInThisTab(userId: string): boolean {
  try { return window.sessionStorage.getItem(SEEN_KEY) === userId; } catch { return false; }
}

function markSeenInThisTab(userId: string): void {
  try { window.sessionStorage.setItem(SEEN_KEY, userId); } catch { /* navigation privée stricte */ }
}

/**
 * Pilote de la visite, dans la coquille : la lance quand le compte l'attend et que la page s'y
 * prête, enregistre son issue. Si le serveur ne répond pas, la visite ne revient pas dans cet onglet
 * (garde de session), et l'app reste utilisable : rien n'attend la réponse.
 */
export function RedesignNotice({ noticeFor }: { noticeFor: string | null }) {
  const pathname = usePathname() ?? "";
  const { ready } = useCourse();
  const [run, setRun] = useState<{ replay: boolean; n: number; stops: Stop[] } | null>(null);
  const [replayWanted, setReplayWanted] = useState(false);
  const started = useRef(false);
  const replaying = useRef(false);
  const allowed = !NEVER_ON.some((p) => pathname.startsWith(p));

  useEffect(() => {
    if (run || !ready || !allowed) return;
    const due = !!noticeFor && !started.current && !seenInThisTab(noticeFor);
    if (!due && !replayWanted) return;
    let timer = 0;
    let tries = 0;
    // La page vient d'arriver : attendre qu'elle soit posée, et qu'aucun autre panneau ne soit ouvert.
    // Sinon, on réessaie à la page suivante.
    const attempt = () => {
      const stops = resolveStops();
      if (document.querySelector("dialog[open]") || !stops.length) {
        if (tries++ < 15) timer = window.setTimeout(attempt, 800);
        return;
      }
      // Une revue demandée alors que la visite attend encore le compte vaut la visite elle-même :
      // jamais deux fois de suite.
      const replay = replayWanted && !due;
      replaying.current = replay;
      if (replayWanted) setReplayWanted(false);
      if (!replay) {
        started.current = true;
        markSeenInThisTab(noticeFor!);
        void record("shown");
      }
      setRun({ replay, n: Date.now(), stops });
    };
    timer = window.setTimeout(attempt, 600);
    return () => window.clearTimeout(timer);
  }, [run, ready, allowed, noticeFor, replayWanted, pathname]);

  const finish = useCallback((verdict: "done" | "skipped") => {
    if (!replaying.current) void record(verdict);
    replaying.current = false;
    setRun(null);
  }, []);
  const replay = useCallback(() => setReplayWanted(true), []);

  return (
    <>
      <Suspense fallback={null}>
        <ReplayWatcher onReplay={replay} />
      </Suspense>
      {run && <RedesignTour key={run.n} stops={run.stops} onFinish={finish} />}
    </>
  );
}

/** `?annonce=1` rejoue la visite ; le paramètre est retiré aussitôt, un rechargement ne la relance pas. */
function ReplayWatcher({ onReplay }: { onReplay: () => void }) {
  const params = useSearchParams();
  const pathname = usePathname() ?? "/";
  const replay = params.get(REDESIGN_REPLAY_PARAM) === "1";
  useEffect(() => {
    if (!replay) return;
    const rest = new URLSearchParams(params.toString());
    rest.delete(REDESIGN_REPLAY_PARAM);
    const query = rest.toString();
    window.history.replaceState(null, "", `${pathname}${query ? `?${query}` : ""}${window.location.hash}`);
    onReplay();
  }, [replay, params, pathname, onReplay]);
  return null;
}

function haloBox(target: HTMLElement): Box {
  let r = target.getBoundingClientRect();
  const H = window.innerHeight;
  if (r.top < EDGE || r.bottom > H - EDGE) {
    // Une cible plus haute que l'écran se montre par son début ; les autres au centre.
    target.scrollIntoView({ block: r.height > H * 0.6 ? "start" : "center" });
    r = target.getBoundingClientRect();
  }
  const top = Math.max(r.top - PAD, 4);
  const bottom = Math.min(r.bottom + PAD, H - 4);
  return { left: r.left - PAD, top, width: r.width + PAD * 2, height: Math.max(bottom - top, 0) };
}

function tipPosition(box: Box, tip: { width: number; height: number }, desktop: boolean): { left: number; top: number } {
  const W = window.innerWidth;
  const H = window.innerHeight;
  if (desktop && box.left + box.width + 16 + tip.width <= W - EDGE) {
    return { left: box.left + box.width + 16, top: Math.min(Math.max(box.top, EDGE), H - tip.height - EDGE) };
  }
  const left = desktop ? Math.min(Math.max(box.left, EDGE), W - tip.width - EDGE) : EDGE;
  if (box.top + box.height + EDGE + tip.height <= H - EDGE) return { left, top: box.top + box.height + EDGE };
  if (box.top - tip.height - EDGE >= EDGE) return { left, top: box.top - tip.height - EDGE };
  // Cible qui prend tout l'écran : la bulle se pose en bas, par-dessus.
  return { left, top: H - tip.height - EDGE };
}

export function RedesignTour({ stops, onFinish }: { stops: Stop[]; onFinish: (verdict: "done" | "skipped") => void }) {
  const t = useTranslations("redesignTour");
  const dialogRef = useRef<HTMLDialogElement>(null);
  const haloRef = useRef<HTMLDivElement>(null);
  const ringRef = useRef<HTMLDivElement>(null);
  const tipRef = useRef<HTMLDivElement>(null);
  const goRef = useRef<HTMLButtonElement>(null);
  const closed = useRef(false);
  const [stop, setStop] = useState<Stop>(stops[0]);
  const [position, setPosition] = useState(1);
  const [total, setTotal] = useState(stops.length);
  const [desktop] = useState(() => window.matchMedia(DESKTOP).matches);

  const close = useCallback((verdict: "done" | "skipped") => {
    if (closed.current) return;
    closed.current = true;
    dialogRef.current?.close();
    onFinish(verdict);
  }, [onFinish]);

  // Ouverture : le dialogue modal, le défilement de la page figé ; à la fermeture, le focus revient.
  // Avant le placement de l'arrêt (même phase, déclaré d'abord) : showModal() donne le focus au premier
  // bouton, l'arrêt le remet ensuite sur celui qui avance.
  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const active = document.activeElement;
    const returnTo = active instanceof HTMLElement && active !== document.body ? active : null;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    dialog.showModal();
    return () => {
      document.body.style.overflow = overflow;
      if (dialog.open) dialog.close();
      if (returnTo?.isConnected) returnTo.focus({ preventScroll: true });
    };
  }, []);

  // Chaque arrêt : le halo sur la cible, la bulle à côté (posés à même le DOM, mesurés), le focus sur
  // le bouton qui avance. Un redimensionnement repose le tout, sans glisser.
  useLayoutEffect(() => {
    const halo = haloRef.current;
    const ring = ringRef.current;
    const tip = tipRef.current;
    if (!halo || !tip) return;
    const reduced = reducedMotion();
    const put = (el: HTMLElement, b: Box) => {
      el.style.left = `${b.left}px`;
      el.style.top = `${b.top}px`;
      el.style.width = `${b.width}px`;
      el.style.height = `${b.height}px`;
    };
    const layout = (animate: boolean) => {
      const box = haloBox(stop.target);
      if (animate && !reduced) halo.removeAttribute("data-instant");
      else halo.setAttribute("data-instant", "");
      put(halo, box);
      if (ring) {
        if (stop.ring) {
          const r = stop.ring.getBoundingClientRect();
          put(ring, { left: r.left - 2, top: r.top - 2, width: r.width + 4, height: r.height + 4 });
          ring.hidden = false;
        } else ring.hidden = true;
      }
      const at = tipPosition(box, { width: tip.offsetWidth, height: tip.offsetHeight }, window.matchMedia(DESKTOP).matches);
      tip.style.left = `${at.left}px`;
      tip.style.top = `${at.top}px`;
      tip.style.visibility = "visible";
    };
    layout(position > 1);
    if (!reduced) {
      tip.animate(
        [{ opacity: 0, transform: "translateY(6px)" }, { opacity: 1, transform: "none" }],
        { duration: 400, delay: position > 1 ? 180 : 150, easing: "cubic-bezier(0.16, 1, 0.3, 1)", fill: "backwards" },
      );
    }
    goRef.current?.focus({ preventScroll: true });
    const onResize = () => layout(false);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [stop, position]);

  const advance = () => {
    // Relire la page : une cible disparue entre-temps est sautée, et le total suit.
    const done = ORDER.indexOf(stop.id);
    const rest = resolveStops().filter((s) => ORDER.indexOf(s.id) > done);
    if (!rest.length) {
      close("done");
      return;
    }
    setTotal(position + rest.length);
    setPosition(position + 1);
    setStop(rest[0]);
  };

  const last = position >= total;
  let body = t("primary");
  if (stop.id === "courses") body = desktop ? t("courses") : t("coursesTouch");
  else if (stop.id === "method") body = t("method");

  return (
    <dialog
      ref={dialogRef}
      className="redesign-tour"
      aria-label={t("title")}
      aria-describedby="redesign-tour-text"
      onCancel={(event) => { event.preventDefault(); close("skipped"); }}
      onClick={(event) => {
        if (!tipRef.current?.contains(event.target as Node)) close("skipped");
      }}
    >
      <div ref={haloRef} className="redesign-tour-halo" data-instant="" aria-hidden="true" />
      <div ref={ringRef} key={`ring-${position}`} className="redesign-tour-ring" hidden aria-hidden="true" />
      <div
        ref={tipRef}
        className="redesign-tour-tip grid gap-2.5 rounded-sm border border-line-strong bg-surface-2 px-[1.125rem] py-4 shadow-[0_2px_6px_rgb(0_0_0/0.32)]"
        style={{ left: EDGE, top: EDGE, visibility: "hidden" }}
      >
        {/* Ordre du labo : le compteur, le titre (premier arrêt seulement), le texte. Une région polie :
            chaque arrêt lit son compteur et son texte, le titre se dit à l'ouverture du dialogue. */}
        <div aria-live="polite" className="grid gap-2.5">
          <p className="text-[0.75rem] tabular-nums text-ink-3">{t("step", { current: position, total })}</p>
          {position === 1 && (
            <h2 className="font-display text-[1.0625rem] font-semibold leading-[1.2] tracking-[-0.012em] text-ink-1 [text-wrap:balance]">
              {t("title")}
            </h2>
          )}
          <p id="redesign-tour-text" className="text-[0.875rem] leading-[1.5] text-ink-2 [text-wrap:pretty]">{body}</p>
        </div>
        <div className="mt-1 flex items-center justify-between gap-3">
          <button type="button" className={buttonClass("ghost", "sm", "-ml-3")} onClick={() => close("skipped")}>
            {t("skip")}
          </button>
          <button ref={goRef} type="button" className={buttonClass("primary", "sm")} onClick={advance}>
            {last ? t("done") : t("next")}
          </button>
        </div>
      </div>
    </dialog>
  );
}
