"use client";

import { useMemo, useState } from "react";
import { FolderOpen, Upload } from "lucide-react";
import { useTranslations } from "use-intl/react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Panel } from "@/components/ui/primitives";
import { openLocalCourse, readCourseFolder, sendPlan, type CourseRef, type LocalCourseFolder, type SendItem } from "@/lib/local-folder";
import { useFmt } from "@/lib/i18n/use-fmt";
import { GUESSED_CATEGORIES, type GuessedCategory } from "@/lib/source-category";
import { withCourse } from "@/lib/ux/api";
import type { DirHandle } from "@/lib/ux/local-file";
import { useLiveRead } from "./useLiveRead";
import type { FolderScope, LocalFolderState } from "./useLocalFolder";

/**
 * Le dossier de l'ordinateur sur la page Dossier matière (local-first, docs/LOCAL-FIRST.md) : la lecture en direct
 * du dossier du cours, les bandeaux d'état (choisir, rouvrir l'accès, dossier introuvable, navigateur sans File
 * System Access), et l'envoi explicite des PDF. Les notes ne quittent jamais le navigateur ; seule la date de
 * lecture part (`/api/notes/local`, pour que l'assistant arrête de les recopier).
 */

export type LocalRead =
  | { status: "idle" }
  | { status: "reading" }
  | { status: "found"; folder: LocalCourseFolder }
  | { status: "not_found"; folders: DirHandle[] }
  | { status: "failed" };

/** Deux lectures qui montrent la même chose : rien à redessiner. */
const sameRead = (a: LocalRead, b: LocalRead) => a.status === b.status
  && (a.status !== "found" || a.folder === (b as typeof a).folder)
  && (a.status !== "not_found" || a.folders.map((f) => f.name).join("/") === (b as typeof a).folders.map((f) => f.name).join("/"));

/** Le serveur garde une date de lecture par heure au plus (`lib/method/local-reads`) : inutile de la redire avant. */
const TELL_EVERY_MS = 60 * 60 * 1000;

type ReaderOf = { dir: DirHandle; scope: FolderScope; course: CourseRef; courseId: string; onRead: (r: LocalRead) => void; onFailed: () => void };

/** Une lecture du dossier, à rejouer : elle garde la précédente pour ne rouvrir que ce qui a changé. */
function courseReader({ dir, scope, course, courseId, onRead, onFailed }: ReaderOf) {
  let before: LocalCourseFolder | null = null;
  // Le dossier relié à ce cours est ce cours ; dans la racine commune, celui qui porte son code ou son nom, gardé une fois trouvé.
  let own: DirHandle | null = scope === "course" ? dir : null;
  let told = 0;
  const readNow = async () => {
    if (own) {
      try {
        return { status: "found" as const, dir: own, folder: await readCourseFolder(own, before) };
      } catch (e) {
        if (scope === "course") throw e;
        own = null; // renommé ou déplacé : le chercher à nouveau dans la racine
      }
    }
    return openLocalCourse(dir, course, before);
  };
  return async (alive: () => boolean) => {
    try {
      const r = await readNow();
      if (!alive()) return;
      onRead(r);
      if (r.status !== "found") return;
      before = r.folder;
      own = r.dir;
      if (Date.now() - told < TELL_EVERY_MS) return;
      told = Date.now();
      // La date seule (jamais un contenu) : l'assistant sait que l'app lit le dossier.
      void fetch(withCourse("/api/notes/local", courseId), {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ files: r.folder.notes.length }),
      }).then((res) => { if (!res.ok) told = 0; }, () => { told = 0; });
    } catch {
      if (!alive()) return;
      onRead({ status: "failed" });
      onFailed();
    }
  };
}

/** Lit en direct le dossier du cours quand l'accès est là ; `onFailed` (stable) quand il ne se lit plus. */
export function useLocalCourse(state: LocalFolderState, course: CourseRef | null, courseId: string, onFailed: () => void): LocalRead {
  // La lecture porte le dossier lu : après un changement de dossier, l'ancienne n'est jamais montrée.
  const [read, setRead] = useState<{ dir: DirHandle; of: LocalRead } | null>(null);
  const dir = state.kind === "ready" ? state.dir : null;
  const scope = state.kind === "ready" ? state.scope : "root";
  const reader = useMemo(() => (dir && course && courseId ? courseReader({
    dir, scope, course, courseId, onFailed,
    onRead: (of) => setRead((cur) => (cur?.dir === dir && sameRead(cur.of, of) ? cur : { dir, of })),
  }) : null), [dir, scope, course, courseId, onFailed]);
  useLiveRead(reader);
  return !dir ? { status: "idle" } : read?.dir === dir ? read.of : { status: "reading" };
}

type Actions = { connect: (scope: FolderScope) => void; link: (dir: DirHandle) => void; reopen: () => void; forget: () => void };

/** Bandeau du dossier local, au-dessus des notes. Rien quand la fonction est coupée. */
export function LocalFolderBar({ state, read, actions }: { state: LocalFolderState; read: LocalRead; actions: Actions }) {
  const t = useTranslations("folder.local");
  if (state.kind === "off" || state.kind === "checking") return null;
  if (state.kind === "unsupported") return <p className="text-[0.85rem] text-ink-3">{t("unsupported")}</p>;
  if (state.kind === "none") {
    return (
      <Panel className="flex flex-col items-start gap-3 p-5 sm:p-6">
        <h2 className="text-[1.02rem] font-semibold text-ink-1">{t("connectTitle")}</h2>
        <p className="max-w-2xl text-[0.9rem] leading-relaxed text-ink-2">{t("connectBody")}</p>
        <div className="flex flex-wrap gap-2">
          <Button variant="primary" size="sm" onClick={() => actions.connect("course")}>
            <FolderOpen className="size-4" strokeWidth={2.25} aria-hidden="true" />
            {t("connectCta")}
          </Button>
          <Button variant="secondary" size="sm" onClick={() => actions.connect("root")}>{t("connectRootCta")}</Button>
        </div>
      </Panel>
    );
  }
  if (state.kind === "prompt") {
    return (
      <div className="flex flex-wrap items-center gap-3 rounded-lg border border-line bg-surface-2/40 px-4 py-3">
        <p className="text-[0.88rem] text-ink-2">{t("reopenBody", { name: state.dir.name })}</p>
        <Button size="sm" variant="secondary" onClick={actions.reopen}>{t("reopenCta")}</Button>
        <Button size="sm" variant="ghost" onClick={actions.forget}>{t("forget")}</Button>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-line bg-surface-2/40 px-4 py-3" aria-live="polite">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <p className="min-w-0 text-[0.88rem] text-ink-1">
          {read.status === "reading" ? t("reading") : read.status === "found" ? t("source", { name: state.dir.name }) : t("chosen", { name: state.dir.name })}
        </p>
        <span className="flex flex-wrap gap-2 sm:ml-auto">
          {/* Avec la racine commune, dire lequel des deux dossiers on change : remplacer la racine ne doit pas relier tous les cours à celui-ci. */}
          <Button size="sm" variant="ghost" onClick={() => actions.connect("course")}>{t(state.scope === "course" ? "pickOther" : "connectCta")}</Button>
          {state.scope === "root" && <Button size="sm" variant="ghost" onClick={() => actions.connect("root")}>{t("changeRoot")}</Button>}
          <Button size="sm" variant="ghost" onClick={actions.forget}>{t("forget")}</Button>
        </span>
      </div>
      {read.status === "found" && <p className="text-[0.8rem] text-ink-3">{t("localOnly")}</p>}
      {read.status === "found" && read.folder.truncated && <p className="text-[0.8rem] text-ink-2">{t("truncated")}</p>}
      {read.status === "not_found" && (
        <>
          <p className="text-[0.85rem] text-ink-2">{read.folders.length > 0 ? t("notFound") : t("notFoundNone")}</p>
          {read.folders.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {read.folders.map((dir) => (
                <Button key={dir.name} size="sm" variant="secondary" onClick={() => actions.link(dir)}>{t("link", { name: dir.name })}</Button>
              ))}
            </div>
          )}
        </>
      )}
      {read.status === "failed" && <p className="text-[0.85rem] text-ink-2">{t("readFailed")}</p>}
    </div>
  );
}

const sendable = (i: SendItem) => i.status === "new" || i.status === "same_name";

/**
 * Envoi explicite des PDF du dossier : l'étudiant coche, corrige au besoin la catégorie devinée, et le navigateur
 * lit chaque fichier sur le disque puis l'envoie par la route du dépôt de l'app (mêmes contrôles qu'un dépôt à la
 * main). Rien ne part sans ce clic, et jamais une note.
 */
export function SendToCortex({ folder, courseId, onCortex, onSent }: {
  folder: LocalCourseFolder; courseId: string; onCortex: readonly string[]; onSent: (names: string[]) => void;
}) {
  const t = useTranslations("folder.local.send");
  const f = useFmt();
  const items = useMemo(() => sendPlan(folder.sources, onCortex), [folder.sources, onCortex]);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [changed, setChanged] = useState<Record<string, GuessedCategory>>({});
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ sent: number; errors: string[] } | null>(null);
  const chosen = items.filter((i) => sendable(i) && picked.has(i.path));

  const toggle = (p: string) => setPicked((s) => {
    const next = new Set(s);
    if (next.has(p)) next.delete(p); else next.add(p);
    return next;
  });

  async function send() {
    setBusy(true);
    setResult(null);
    const sentNames: string[] = [];
    const errors: string[] = [];
    // Un fichier par requête : un refus (format, quota) n'empêche pas les autres de partir.
    for (const item of chosen) {
      try {
        const source = folder.sources.find((s) => s.path === item.path);
        if (!source) continue;
        const fd = new FormData();
        fd.append("file", await source.open(), item.name);
        const res = await fetch(withCourse(`/api/sources/add?category=${changed[item.path] ?? item.category}`, courseId), { method: "POST", body: fd });
        const body = (await res.json().catch(() => null)) as { error?: string } | null;
        if (res.ok) sentNames.push(item.name);
        else errors.push(t("failed", { file: item.name, error: body?.error ?? String(res.status) }));
      } catch (e) {
        errors.push(t("failed", { file: item.name, error: e instanceof Error ? e.message : String(e) }));
      }
    }
    setBusy(false);
    setResult({ sent: sentNames.length, errors });
    setPicked(new Set());
    if (sentNames.length) onSent(sentNames);
  }

  return (
    <section aria-labelledby="send-title" className="d2-card flex flex-col gap-4 p-5 sm:p-6">
      <div>
        <h2 id="send-title" className="text-[1.02rem] font-semibold text-ink-1">{t("title")}</h2>
        <p className="mt-1 max-w-2xl text-[0.88rem] leading-relaxed text-ink-2">{t("body")}</p>
      </div>
      {items.length === 0 ? (
        <p className="text-[0.85rem] text-ink-3">{t("none")}</p>
      ) : (
        <ul className="-mr-2 flex max-h-[28rem] flex-col divide-y divide-line overflow-y-auto pr-2">
          {items.map((i) => (
            <li key={i.path} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 py-2 sm:flex-nowrap">
              <input
                id={`send-${i.path}`} type="checkbox" className="size-4 shrink-0 accent-[var(--color-accent)]"
                disabled={!sendable(i) || busy} checked={sendable(i) && picked.has(i.path)} onChange={() => toggle(i.path)}
              />
              <label htmlFor={`send-${i.path}`} className="min-w-0 flex-1 basis-[80%] break-words font-mono text-[0.82rem] text-ink-1 sm:basis-0">{i.path}</label>
              {i.status === "on_cortex" && <Badge size="xs" tone="success">{t("onCortex")}</Badge>}
              {i.status === "too_large" && <Badge size="xs" tone="warning">{t("tooLarge")}</Badge>}
              {i.status === "same_name" && <Badge size="xs">{t("sameName")}</Badge>}
              {sendable(i) && (
                <select
                  aria-label={t("categoryOf", { file: i.path })} disabled={busy} value={changed[i.path] ?? i.category}
                  onChange={(e) => setChanged((c) => ({ ...c, [i.path]: e.target.value as GuessedCategory }))}
                  className="ml-7 h-8 shrink-0 rounded-lg border border-line-strong bg-surface-2 px-2 text-[0.8rem] text-ink-1 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-hi sm:ml-0"
                >
                  {GUESSED_CATEGORIES.map((c) => <option key={c} value={c}>{t(`category.${c}`)}</option>)}
                </select>
              )}
              <span className="w-16 shrink-0 text-right text-[0.78rem] tabular-nums text-ink-4">{f.bytes(i.size)}</span>
            </li>
          ))}
        </ul>
      )}
      {items.some(sendable) && (
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="primary" size="sm" onClick={send} disabled={chosen.length === 0} loading={busy}>
            <Upload className="size-4" strokeWidth={2.25} aria-hidden="true" />
            {busy ? t("sending") : t("cta", { n: chosen.length })}
          </Button>
        </div>
      )}
      {result && (
        <div aria-live="polite" className="flex flex-col gap-1 text-[0.85rem]">
          {result.sent > 0 && <p className="text-ink-1">{t("done", { n: result.sent })}</p>}
          {result.errors.map((e) => <p key={e} className="text-ink-2">{e}</p>)}
        </div>
      )}
    </section>
  );
}
