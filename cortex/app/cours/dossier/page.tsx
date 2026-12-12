"use client";

import { useState } from "react";
import { Download, FileText, Lock, Plug } from "lucide-react";
import { useTranslations } from "use-intl/react";
import { NoteBlocks } from "@/components/method/NoteBlocks";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { LoadError } from "@/components/ui/LoadError";
import { MathText } from "@/components/ui/MathText";
import { PageHeader } from "@/components/ui/PageHeader";
import { Panel } from "@/components/ui/primitives";
import { useFmt } from "@/lib/i18n/use-fmt";
import { dossierState } from "@/lib/method/dossier-state";
import type { FolderEntry, FolderView, NoteFolder } from "@/lib/method/folder-view";
import { useApi, useCourse, withCourse } from "@/lib/ux/api";
import { cn } from "@/lib/ux/cn";

const nameOf = (p: string) => p.split("/").pop()!.replace(/\.md$/i, "");
type KeyNote = "readme" | "avancement" | "a-revoir" | "journal-erreurs" | "ce-qui-tombe" | "infos-cours";
type Group = "key" | NoteFolder | "other";
const groupOf = (n: FolderEntry): Group => (n.key ? "key" : n.folder || "other");

/** Vue du dossier matière (B24) : la copie des notes synchronisées, en lecture seule (D8). */
export default function DossierPage() {
  const t = useTranslations("folder");
  const f = useFmt();
  const { courseId, ready } = useCourse();
  const [selected, setSelected] = useState<string | null>(null);
  const { data, loading, error, refetch } = useApi<FolderView>(`/api/notes${selected ? `?path=${encodeURIComponent(selected)}` : ""}`);
  const current = data?.file?.path ?? null;
  const state = dossierState(ready, courseId, data);
  const empty = state !== "loaded";

  return (
    <div className="flex flex-col gap-8">
      <PageHeader title={t("title")} description={t("description")}>
        {data && data.notes.length > 0 && courseId && (
          <div className="flex flex-col items-start gap-2 sm:items-end">
            <p className="text-[0.85rem] text-ink-3">
              {data.last_sync ? t("lastSync", { when: f.dateTime(data.last_sync) }) : t("neverSynced")}
            </p>
            <Button size="sm" variant="secondary" href={withCourse("/api/notes/export", courseId)}>
              <Download className="size-3.5" strokeWidth={2.25} aria-hidden="true" />
              {t("export")}
            </Button>
          </div>
        )}
      </PageHeader>

      {/* Ancien abonné sans méthode : ses notes déjà synchronisées restent lisibles (state "loaded"
          implique data.notes non vide), seule une prochaine synchro manquerait — un rappel discret
          suffit, pas le même écran bloquant. */}
      {state === "loaded" && data && !data.method.allowed && (
        <p className="text-[0.8rem] text-ink-3">{t("proBanner")}</p>
      )}

      {/* Sans cours choisi : l'état vide mène à la connexion de l'assistant. Sans note ET sans
          méthode (D9) : le dossier matière est présenté comme Pro, sans lien de paiement direct. */}
      {state === "pro_locked" ? (
        <Panel className="flex flex-col items-start gap-3 p-6 sm:p-8">
          <Lock className="size-6 text-ink-3" strokeWidth={2} aria-hidden="true" />
          <h2 className="text-lg font-semibold text-ink-1">{t("proTitle")}</h2>
          <p className="max-w-xl text-[0.92rem] leading-relaxed text-ink-2">{t("proBody")}</p>
          <Button variant="primary" href="/compte">{t("proCta")}</Button>
        </Panel>
      ) : empty ? (
        <Panel className="flex flex-col items-start gap-3 p-6 sm:p-8">
          <FileText className="size-6 text-ink-3" strokeWidth={2} aria-hidden="true" />
          <h2 className="text-lg font-semibold text-ink-1">{t("emptyTitle")}</h2>
          <p className="max-w-xl text-[0.92rem] leading-relaxed text-ink-2">{t("emptyBody")}</p>
          <Button variant="primary" href="/compte/assistants">
            <Plug className="size-4" strokeWidth={2.25} aria-hidden="true" />
            {t("connect")}
          </Button>
        </Panel>
      ) : loading && !data ? (
        <div className="grid gap-5 md:grid-cols-[15rem_minmax(0,1fr)]" aria-busy="true" aria-label={t("loading")}>
          <div className="hidden flex-col gap-2 md:flex">{[0, 1, 2, 3, 4].map((i) => <div key={i} className="skeleton h-9 rounded-lg" />)}</div>
          <div className="d2-card flex flex-col gap-3 p-6">
            <div className="skeleton h-6 w-1/3" />
            {[0, 1, 2, 3].map((i) => <div key={i} className="skeleton h-4 w-full" />)}
          </div>
        </div>
      ) : error || !data ? (
        <LoadError title={t("loadFailed")} hint={t("loadHint")} onRetry={refetch} />
      ) : (
        <div className="grid items-start gap-5 md:grid-cols-[15rem_minmax(0,1fr)]">
          <label className="md:hidden">
            <span className="sr-only">{t("pick")}</span>
            <select
              value={current ?? ""}
              onChange={(e) => setSelected(e.target.value)}
              className="h-11 w-full rounded-lg border border-line-strong bg-surface-2 px-3 text-[0.92rem] text-ink-1"
            >
              {data.notes.map((n) => <option key={n.path} value={n.path}>{n.path}</option>)}
            </select>
          </label>
          <FileList
            notes={data.notes} current={current} onPick={setSelected} when={(s) => f.date(s, "short")}
            label={(n) => (n.key ? t(`key.${n.type as KeyNote}`) : nameOf(n.path))}
            groupLabel={(g) => t(`group.${g}`)}
            listLabel={t("listLabel")} week={(n) => t("week", { n })}
          />

          <article className="d2-card min-w-0 p-5 sm:p-7" aria-busy={loading}>
            {data.file ? (
              <>
                <header className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b border-line pb-4">
                  <code className="min-w-0 break-all font-mono text-[0.82rem] text-ink-3">{data.file.path}</code>
                  <span className="flex items-center gap-2 text-[0.8rem] text-ink-3">
                    {data.file.origin === "cortex" && <Badge size="xs" tone="info">{t("toPull")}</Badge>}
                    {t("updated", { when: f.dateTime(data.file.updated_at) })}
                  </span>
                </header>
                {data.file.rules && data.file.rules.length > 0 && (
                  <section aria-labelledby="retest-title" className="mt-5 rounded-lg bg-surface-2/50 p-4">
                    <h2 id="retest-title" className="text-[0.95rem] font-semibold text-ink-1">{t("retestTitle")}</h2>
                    <p className="mt-0.5 text-[0.8rem] text-ink-3">{t("retestHint")}</p>
                    <ol className="mt-3 flex flex-col gap-2">
                      {data.file.rules.slice(0, 5).map((r, i) => (
                        <li key={r.rule} className="grid grid-cols-[1.5rem_minmax(0,1fr)_auto] items-baseline gap-x-2 text-[0.9rem]">
                          <span className="font-mono text-[0.78rem] text-ink-4" aria-hidden="true">{i + 1}.</span>
                          <span className="min-w-0 text-ink-1">
                            <MathText text={r.rule} />
                            {r.where && <span className="block text-[0.78rem] text-ink-3">{r.where}</span>}
                          </span>
                          <Badge size="xs" tone={r.count >= 3 ? "danger" : r.count === 2 ? "warning" : "neutral"}>
                            <span aria-label={t("count", { n: r.count })}>×{r.count}</span>
                          </Badge>
                        </li>
                      ))}
                    </ol>
                  </section>
                )}
                <div className="mt-5"><NoteBlocks blocks={data.file.blocks} /></div>
              </>
            ) : (
              <p className="text-[0.92rem] text-ink-3">{t("pickHint")}</p>
            )}
          </article>
        </div>
      )}
    </div>
  );
}

function FileList({ notes, current, onPick, label, groupLabel, when, listLabel, week }: {
  notes: FolderEntry[]; current: string | null; onPick: (p: string) => void;
  label: (n: FolderEntry) => string; groupLabel: (g: Group) => string; when: (s: string) => string;
  listLabel: string; week: (n: number) => string;
}) {
  const groups: Array<{ id: Group; notes: FolderEntry[] }> = [];
  for (const n of notes) {
    const id = groupOf(n);
    if (groups.at(-1)?.id !== id) groups.push({ id, notes: [] });
    groups.at(-1)!.notes.push(n);
  }
  return (
    <nav aria-label={listLabel} className="hidden max-h-[calc(100dvh-12rem)] flex-col gap-4 overflow-y-auto pr-1 md:sticky md:top-6 md:flex">
      {groups.map((g) => (
        <div key={g.id}>
          <h2 className="px-3 pb-1 text-[0.78rem] font-medium text-ink-4">{groupLabel(g.id)}</h2>
          <ul className="flex flex-col gap-0.5">
            {g.notes.map((n) => {
              const active = n.path === current;
              return (
                <li key={n.path}>
                  <button
                    type="button"
                    onClick={() => onPick(n.path)}
                    aria-current={active ? "page" : undefined}
                    className={cn(
                      "flex w-full items-baseline justify-between gap-3 rounded-lg px-3 py-2 text-left text-[0.88rem] transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-hi",
                      active ? "bg-accent/15 text-accent-hi" : "text-ink-2 hover:bg-surface-2/60 hover:text-ink-1",
                    )}
                  >
                    <span className="min-w-0 truncate">{label(n)}</span>
                    <span className={cn("shrink-0 text-[0.75rem] tabular-nums", active ? "text-accent-hi/80" : "text-ink-4")}>
                      {n.semaine != null ? week(n.semaine) : when(n.updated_at)}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </nav>
  );
}
