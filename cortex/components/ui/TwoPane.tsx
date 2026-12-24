"use client";

import { useEffect, useId, useRef, useSyncExternalStore } from "react";
import { ArrowLeft } from "lucide-react";
import { cn } from "@/lib/ux/cn";

/** Largeur à partir de laquelle les deux panneaux tiennent côte à côte (la barre latérale aussi). */
const WIDE = "(min-width: 64rem)";
/** Marque de l'entrée d'historique ajoutée quand un détail s'ouvre au téléphone. */
const MARK = "twoPaneDetail";

type HistoryLike = {
  readonly state: unknown;
  pushState(data: unknown, unused: string): void;
  back(): void;
};

const marked = (state: unknown) => !!(state as Record<string, unknown> | null)?.[MARK];

/**
 * Un détail vient de s'ouvrir au téléphone : une entrée d'historique, une seule, pour que le bouton
 * Précédent du navigateur ramène à la liste au lieu de quitter la page. L'état en place (celui du
 * routeur) est conservé.
 */
export function enterDetail(history: HistoryLike) {
  if (marked(history.state)) return;
  history.pushState({ ...(history.state as object | null), [MARK]: true }, "");
}

/** Après un Précédent ou un Suivant : l'entrée où l'on arrive est-elle celle de la liste ? */
export function closesDetail(state: unknown) {
  return !marked(state);
}

/**
 * Retour à l'écran. S'il y a une entrée à dépiler, il rejoue Précédent (la fermeture suit, par
 * `popstate`) ; arrivé par un lien profond, il n'y en a pas : on ferme sur place.
 */
export function leaveDetail(history: HistoryLike, close: () => void) {
  if (marked(history.state)) history.back();
  else close();
}

type Focusable = { readonly isConnected: boolean };

/**
 * Où va le focus quand le détail se referme : la ligne d'où l'on est parti si elle existe encore,
 * sinon la liste (détail ouvert par un lien profond, ligne disparue). Jamais la page entière.
 */
export function returnTarget<Row extends Focusable, List>(origin: Row | null | undefined, list: List): Row | List {
  return origin?.isConnected ? origin : list;
}

const subscribeWide = (notify: () => void) => {
  const query = window.matchMedia(WIDE);
  query.addEventListener("change", notify);
  return () => query.removeEventListener("change", notify);
};

/**
 * Vrai quand les deux panneaux sont côte à côte. Sert à choisir l'élément ouvert par défaut : le
 * premier sur grand écran, aucun au téléphone (la liste d'abord). Côté serveur : vrai.
 */
export function useTwoPaneWide(): boolean {
  return useSyncExternalStore(subscribeWide, () => window.matchMedia(WIDE).matches, () => true);
}

/**
 * Gabarit deux panneaux (liste / détail), dans la coquille : à gauche l'en-tête de la page, la
 * liste et son pied, à droite l'élément ouvert. L'ordre à l'écran est toujours celui du document
 * (en-tête, liste, pied, détail), donc celui du clavier et des lecteurs d'écran.
 *
 * - Grand écran (≥ 1024 px) : la colonne de gauche colle sous le bandeau et la liste défile dans
 *   sa hauteur ; le détail suit le défilement de la page, borné à 47rem de large.
 * - Téléphone et tablette, avec `open` : un seul panneau à la fois. Rien d'ouvert, la liste seule ;
 *   un élément ouvert, le détail seul, précédé d'un retour (`backLabel`). Le focus passe au détail
 *   à l'ouverture et revient à la ligne d'origine à la fermeture, là où l'on avait défilé (à la
 *   liste, en haut de page, si le détail était ouvert dès l'arrivée) ; le bouton Précédent du
 *   navigateur referme le détail (`onClose`) au lieu de quitter la page.
 * - Sans `open` : les deux panneaux restent empilés, liste puis détail.
 *
 * Les deux panneaux sont des régions nommées. `detailLabel` nomme l'élément ouvert : il est annoncé
 * quand il change (la liste garde le focus sur grand écran). Quand ce nom est un contenu (le titre
 * d'un chapitre du cours) et non un libellé d'interface, `detailLang` donne sa langue : elle est
 * posée sur le nom et sur l'annonce, pas sur le panneau, dont le reste suit l'interface.
 */
export function TwoPane({
  title,
  header,
  list,
  footer,
  detail,
  listLabel,
  listAs: List = "section",
  detailLabel,
  detailLang,
  open,
  onClose,
  backLabel,
  className,
}: {
  /**
   * Titre de la page, le même que dans `header` : au téléphone, un détail ouvert masque l'en-tête,
   * ce rappel (lecteurs d'écran seulement) garde à l'écran son titre de niveau 1.
   */
  title?: string;
  /** Titre de la page et outils de la liste (recherche, tri, filtres). */
  header: React.ReactNode;
  list: React.ReactNode;
  /** Bas de la colonne de gauche, sous la liste (action secondaire). */
  footer?: React.ReactNode;
  detail: React.ReactNode;
  listLabel: string;
  /**
   * Repère de la liste : `nav` quand ses lignes ouvrent chacune une page de contenu (les notes du
   * dossier), `section` sinon.
   */
  listAs?: "section" | "nav";
  /** Nom de l'élément ouvert (ou du panneau, si rien n'est ouvert). */
  detailLabel: string;
  /** Langue de `detailLabel` quand c'est un contenu du cours, pas un libellé d'interface. */
  detailLang?: string;
  /** Un élément est-il ouvert ? Au téléphone : faux montre la liste seule, vrai le détail seul. */
  open?: boolean;
  /** Referme le détail : appelé par le retour à l'écran et par le bouton Précédent du navigateur. */
  onClose?: () => void;
  /** Libellé du retour, qui dit où l'on revient (« Tous les chapitres »). */
  backLabel?: string;
  className?: string;
}) {
  const listRef = useRef<HTMLElement>(null);
  const detailRef = useRef<HTMLElement>(null);
  useDetailNavigation(open, onClose, listRef, detailRef);
  const controlled = open !== undefined;
  const detailNameId = useId();
  const lang = detailLang || undefined;

  return (
    <div className={cn("two-pane", className)} data-open={controlled ? String(open) : undefined}>
      <div className="two-pane-side">
        <div className="two-pane-head">{header}</div>
        <List ref={listRef} aria-label={listLabel} tabIndex={controlled ? -1 : undefined} className="two-pane-list">
          {list}
        </List>
        {footer ? <div className="two-pane-foot">{footer}</div> : null}
        {/* Dans la colonne de la liste : masquée avec elle au téléphone, où le focus passe au détail. */}
        {controlled ? (
          <p role="status" className="sr-only" lang={open ? lang : undefined}>
            {open ? detailLabel : ""}
          </p>
        ) : null}
      </div>
      <section ref={detailRef} aria-labelledby={detailNameId} tabIndex={controlled ? -1 : undefined} className="two-pane-detail">
        {/* Le nom du panneau, à part : il peut être dans la langue du cours quand le panneau suit celle de l'interface. */}
        <span id={detailNameId} hidden lang={lang}>
          {detailLabel}
        </span>
        {open && title ? <h1 className="sr-only lg:hidden">{title}</h1> : null}
        {controlled && onClose && backLabel ? (
          <button type="button" className="two-pane-back" onClick={() => leaveDetail(window.history, onClose)}>
            <ArrowLeft className="size-4 shrink-0" strokeWidth={2} aria-hidden="true" />
            {backLabel}
          </button>
        ) : null}
        {detail}
      </section>
    </div>
  );
}

/**
 * Au téléphone, ouvrir et fermer le détail change d'écran : historique, focus et défilement
 * suivent. Sur grand écran les deux panneaux sont visibles, rien ne bouge.
 */
function useDetailNavigation(
  open: boolean | undefined,
  onClose: (() => void) | undefined,
  listRef: React.RefObject<HTMLElement | null>,
  detailRef: React.RefObject<HTMLElement | null>,
) {
  // L'état au montage ne compte pas pour une ouverture : arrivé par un lien profond, Précédent
  // doit ramener d'où l'on vient.
  const wasOpen = useRef(open);
  const origin = useRef<{ element: HTMLElement | null; scrollY: number } | null>(null);
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  });

  useEffect(() => {
    if (open === undefined || open === wasOpen.current) return;
    wasOpen.current = open;
    if (window.matchMedia(WIDE).matches) {
      origin.current = null;
      return;
    }
    if (open) {
      const active = document.activeElement;
      origin.current = { element: active instanceof HTMLElement ? active : null, scrollY: window.scrollY };
      enterDetail(window.history);
      detailRef.current?.focus({ preventScroll: true });
      detailRef.current?.scrollIntoView({ block: "start", behavior: "instant" });
    } else {
      // Sans point de départ (détail ouvert dès l'arrivée), la liste se montre depuis le haut.
      const from = origin.current;
      origin.current = null;
      window.scrollTo({ top: from?.scrollY ?? 0, behavior: "instant" });
      returnTarget(from?.element, listRef.current)?.focus({ preventScroll: true });
    }
  }, [open, listRef, detailRef]);

  // Précédent ne referme que si l'on quitte l'entrée du détail : sur grand écran, ou arrivé par un
  // lien profond, aucune entrée n'a été ajoutée et l'historique reste celui de la page.
  useEffect(() => {
    if (!open) return;
    let atDetail = !closesDetail(window.history.state);
    const onPopState = (event: PopStateEvent) => {
      const leaving = atDetail && closesDetail(event.state);
      atDetail = !closesDetail(event.state);
      if (leaving) close.current?.();
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [open]);
}
