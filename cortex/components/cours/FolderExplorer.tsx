"use client";

import type { KeyboardEvent } from "react";
import { Bookmark, Download, FileText, Folder, Lock, Plug } from "lucide-react";
import { useTranslations } from "use-intl/react";
import { NoteBlocks } from "@/components/method/NoteBlocks";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { MathText } from "@/components/ui/MathText";
import { PageHeader } from "@/components/ui/PageHeader";
import { EmptyState, Row, Skeleton } from "@/components/ui/primitives";
import { TwoPane, useTwoPaneWide } from "@/components/ui/TwoPane";
import { useFmt } from "@/lib/i18n/use-fmt";
import type { FolderEntry, FolderFile, NoteFolder } from "@/lib/method/folder-view";
import { KEY_NOTES } from "@/lib/method/note-format";

type KeyNote = "readme" | "avancement" | "a-revoir" | "journal-erreurs" | "ce-qui-tombe" | "infos-cours";
type Group = "key" | NoteFolder | "other";

/** Le nom d'une note, sans extension ; un README dit de quel sous-dossier il est. */
const nameOf = (p: string) => p.split("/").slice(/(^|\/)readme\.md$/i.test(p) ? -2 : -1).join("/").replace(/\.md$/i, "");
const groupOf = (n: FolderEntry): Group => (n.key ? "key" : n.folder || "other");

/** Les notes arrivent triées (notes clés, puis par dossier) : on coupe à chaque changement de groupe. */
function grouped(notes: FolderEntry[]) {
  const groups: Array<{ id: Group; notes: FolderEntry[] }> = [];
  for (const n of notes) {
    const id = groupOf(n);
    if (groups.at(-1)?.id !== id) groups.push({ id, notes: [] });
    groups.at(-1)!.notes.push(n);
  }
  return groups;
}

/** Flèches, Début et Fin déplacent le focus d'une note à l'autre, d'un dossier au suivant ; Entrée ouvre. */
function moveInTree(e: KeyboardEvent<HTMLDivElement>) {
  if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
  const buttons = [...e.currentTarget.querySelectorAll<HTMLElement>("button")];
  const from = buttons.indexOf(document.activeElement as HTMLElement);
  if (from < 0) return;
  const last = buttons.length - 1;
  const to = e.key === "ArrowDown" ? Math.min(from + 1, last) : e.key === "ArrowUp" ? Math.max(from - 1, 0) : e.key === "Home" ? 0 : last;
  e.preventDefault();
  buttons[to]?.focus();
}

/**
 * Explorateur du dossier matière : à gauche l'arbre de la copie des notes (les notes clés sous leur
 * nom d'usage, puis un dossier par groupe, les fichiers en chasse fixe), à droite la note rendue,
 * en lecture seule. Le téléchargement de la copie reste au pied de l'arbre.
 *
 * Sur grand écran une note est toujours ouverte (la première, tant qu'on n'a rien choisi). Au
 * téléphone l'arbre vient seul, puis la note seule avec son retour (cf. `TwoPane`).
 */
export function FolderExplorer({
  notes,
  file,
  picked,
  loading,
  lastSync,
  exportHref,
  syncLocked,
  onPick,
  onClose,
  description,
  status,
  banner,
  footerExtra,
  stamp,
}: {
  notes: FolderEntry[];
  /** La note rendue ; `null` pendant qu'elle charge. */
  file: FolderFile | null;
  /** Le chemin choisi dans l'arbre ; `null` tant qu'on n'a rien choisi. */
  picked: string | null;
  loading: boolean;
  lastSync: string | null;
  /** Téléchargement de la copie Cortex ; `null` quand les notes sont lues sur l'ordinateur. */
  exportHref: string | null;
  /** La synchro depuis l'assistant est fermée pour ce compte : la copie reste lisible, on le rappelle. */
  syncLocked: boolean;
  onPick: (path: string) => void;
  onClose: () => void;
  /** Texte d'en-tête, quand il diffère de la copie Cortex (dossier de l'ordinateur). */
  description?: string;
  /** Ligne d'état sous l'en-tête ; par défaut, la dernière synchro. `null` : aucune. */
  status?: React.ReactNode;
  /** Bandeau sous l'en-tête (dossier de l'ordinateur : connecter, rouvrir, oublier). */
  banner?: React.ReactNode;
  /** Sous l'arbre, après le téléchargement (envoyer des fichiers de l'ordinateur à Cortex). */
  footerExtra?: React.ReactNode;
  /** Mention de date d'une note ; par défaut « mise à jour le … ». */
  stamp?: (file: FolderFile) => string;
}) {
  const t = useTranslations("folder");
  const f = useFmt();
  const wide = useTwoPaneWide();
  const current = picked ?? (wide ? file?.path ?? notes[0]?.path ?? null : null);
  const shown = file && file.path === current ? file : null;
  // Une note clé que l'étudiant garde sous son nom (faiblesses.md) se montre sous ce nom.
  const labelOf = (n: Pick<FolderEntry, "path" | "type">) => (n.path in KEY_NOTES ? t(`key.${n.type as KeyNote}`) : nameOf(n.path));
  const currentNote = notes.find((n) => n.path === current);

  return (
    <TwoPane
      title={t("title")}
      listLabel={t("listLabel")}
      listAs="nav"
      detailLabel={currentNote ? labelOf(currentNote) : t("pick")}
      open={current != null}
      onClose={onClose}
      backLabel={t("listLabel")}
      header={
        <div className="grid gap-3">
          <PageHeader title={t("title")} description={description ?? t("description")} />
          {status === undefined ? (
            <p className="text-[0.75rem] text-ink-3">{lastSync ? t("lastSync", { when: f.dateTime(lastSync) }) : t("neverSynced")}</p>
          ) : status}
          {banner}
        </div>
      }
      list={
        <div className="grid gap-4" onKeyDown={moveInTree}>
          {grouped(notes).map((g) => {
            const Icon = g.id === "key" ? Bookmark : g.id === "other" ? FileText : Folder;
            return (
              <div key={g.id} className="grid gap-1">
                <h2 className="flex items-center gap-2 px-3 text-[0.75rem] font-medium text-ink-3">
                  <Icon className={g.id === "key" || g.id === "other" ? "size-3.5 shrink-0" : "size-3.5 shrink-0 text-accent-hi"} strokeWidth={2} aria-hidden="true" />
                  {t(`group.${g.id}`)}
                </h2>
                {/* Le filet relie les notes à leur dossier : c'est la branche de l'arbre. */}
                <ul className="ml-[1.1875rem] grid gap-0.5 border-l border-line pl-1.5">
                  {g.notes.map((n) => (
                    <li key={n.path}>
                      <Row as="button" variant="item" selected={n.path === current} onClick={() => onPick(n.path)}>
                        <span className="flex w-full items-baseline justify-between gap-3">
                          {n.key ? (
                            <span className="min-w-0 font-medium leading-[1.35] text-ink-1 [overflow-wrap:anywhere]" title={n.path}>{labelOf(n)}</span>
                          ) : (
                            <span className="min-w-0 font-data text-[0.8rem] leading-[1.5] text-ink-1 [overflow-wrap:anywhere]" title={n.path}>{labelOf(n)}</span>
                          )}
                          <span className="shrink-0 font-data text-[0.8rem] text-ink-3">
                            {n.semaine != null ? t("week", { n: n.semaine }) : f.date(n.updated_at, "short")}
                          </span>
                        </span>
                      </Row>
                    </li>
                  ))}
                </ul>
              </div>
            );
          })}
        </div>
      }
      footer={
        <div className="grid justify-items-start gap-2.5">
          {exportHref && (
            <Button size="sm" variant="secondary" href={exportHref}>
              <Download className="size-3.5" strokeWidth={2} aria-hidden="true" />
              {t("export")}
            </Button>
          )}
          {/* Ancien abonné sans méthode : ses notes déjà synchronisées restent lisibles, seule une
              prochaine synchro manquerait. Un rappel suffit, pas un écran bloquant. */}
          {syncLocked && <p className="text-[0.75rem] leading-[1.45] text-ink-3">{t("proBanner")}</p>}
          {footerExtra}
        </div>
      }
      detail={
        shown ? (
          <NoteView file={shown} stamp={stamp} />
        ) : loading ? (
          <div aria-busy="true" aria-label={t("loading")} className="grid gap-5">
            <Skeleton className="h-4 w-56 max-w-full" />
            <div className="grid gap-3">
              {[0, 1, 2, 3, 4].map((i) => (
                <Skeleton key={i} className={i === 4 ? "h-4 w-2/3" : "h-4"} />
              ))}
            </div>
          </div>
        ) : (
          <p className="text-[0.875rem] text-ink-3">{t("pickHint")}</p>
        )
      }
    />
  );
}

/** Une note : son chemin dans le dossier, sa date, les règles à retester (journal d'erreurs), puis son contenu. */
function NoteView({ file, stamp }: { file: FolderFile; stamp?: (file: FolderFile) => string }) {
  const t = useTranslations("folder");
  const f = useFmt();
  const rules = file.rules?.slice(0, 5) ?? [];
  return (
    <article className="grid gap-5">
      <header className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1.5 border-b border-line pb-4">
        <code className="min-w-0 font-data text-[0.8rem] text-ink-2 [overflow-wrap:anywhere]">{file.path}</code>
        <span className="flex flex-wrap items-center gap-2 text-[0.75rem] text-ink-3">
          {file.origin === "cortex" && (
            <Badge size="xs" tone="info">
              {t("toPull")}
            </Badge>
          )}
          {stamp ? stamp(file) : t("updated", { when: f.dateTime(file.updated_at) })}
        </span>
      </header>
      {rules.length > 0 && (
        <section aria-labelledby="retest-title" className="grid gap-3 border-b border-line pb-5">
          <div className="grid gap-1">
            <h2 id="retest-title" className="text-[0.875rem] font-semibold text-ink-1">
              {t("retestTitle")}
            </h2>
            <p className="text-[0.8125rem] leading-normal text-ink-3">{t("retestHint")}</p>
          </div>
          <ol className="grid gap-2">
            {rules.map((r, i) => (
              <li key={r.rule} className="grid grid-cols-[1.5rem_minmax(0,1fr)_auto] items-baseline gap-x-2 text-[0.875rem]">
                <span className="font-data text-[0.8rem] text-ink-3" aria-hidden="true">
                  {i + 1}.
                </span>
                <span className="min-w-0 text-ink-1">
                  <MathText text={r.rule} />
                  {r.where && <span className="block text-[0.8125rem] text-ink-3">{r.where}</span>}
                </span>
                <Badge size="xs" tone={r.count >= 3 ? "danger" : r.count === 2 ? "warning" : "neutral"} className="font-data">
                  <span aria-label={t("count", { n: r.count })}>×{r.count}</span>
                </Badge>
              </li>
            ))}
          </ol>
        </section>
      )}
      <NoteBlocks blocks={file.blocks} />
    </article>
  );
}

/**
 * Dossier sans note. Sans cours ou sans synchro : l'état vide mène à la connexion de l'assistant.
 * Sans note ET sans méthode (`locked`) : le dossier est présenté comme Pro, sans lien de paiement direct.
 */
export function FolderEmpty({ locked }: { locked: boolean }) {
  const t = useTranslations("folder");
  return locked ? (
    <EmptyState Icon={Lock} title={t("proTitle")} titleAs="h2" hint={t("proBody")}>
      <Button variant="primary" href="/compte">
        {t("proCta")}
      </Button>
    </EmptyState>
  ) : (
    <EmptyState Icon={FileText} title={t("emptyTitle")} titleAs="h2" hint={t("emptyBody")}>
      <Button variant="primary" href="/compte/assistants">
        <Plug className="size-4" strokeWidth={2} aria-hidden="true" />
        {t("connect")}
      </Button>
    </EmptyState>
  );
}
