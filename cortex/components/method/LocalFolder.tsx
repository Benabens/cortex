"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { FolderOpen, RefreshCw, Upload } from "lucide-react";
import { useTranslations } from "use-intl/react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Panel } from "@/components/ui/primitives";
import { openLocalCourse, sendPlan, type CourseRef, type LocalCourseFolder } from "@/lib/local-folder";
import { useFmt } from "@/lib/i18n/use-fmt";
import { withCourse } from "@/lib/ux/api";
import type { LocalFolderState } from "./useLocalFolder";

/**
 * Le dossier de l'ordinateur sur la page Dossier matière (local-first, docs/LOCAL-FIRST.md) : la lecture du
 * cours dans le dossier choisi, les bandeaux d'état (choisir, rouvrir l'accès, dossier introuvable, navigateur
 * sans File System Access), et l'envoi explicite des PDF. Les notes ne quittent jamais le navigateur ; seule la
 * date de lecture part (`/api/notes/local`, pour que l'assistant arrête de les recopier).
 */

export type LocalRead =
  | { status: "idle" }
  | { status: "reading" }
  | { status: "found"; folder: LocalCourseFolder }
  | { status: "not_found"; folders: string[] }
  | { status: "failed" };

/** Lit le dossier du cours quand l'accès est là ; `reload` le relit (fichiers modifiés entre-temps). */
export function useLocalCourse(state: LocalFolderState, course: CourseRef | null, courseId: string) {
  // La lecture porte la clé du cours lu : après un changement de cours, l'ancienne n'est jamais montrée.
  const [read, setRead] = useState<LocalRead & { for?: string }>({ status: "idle" });
  const [tick, setTick] = useState(0);
  const dir = state.kind === "ready" ? state.dir : null;
  const code = course?.code ?? null;
  const name = course?.name ?? "";

  useEffect(() => {
    if (!dir || !courseId) return;
    let alive = true;
    void (async () => {
      try {
        const r = await openLocalCourse(dir, { code, name });
        if (!alive) return;
        setRead({ ...r, for: courseId });
        if (r.status === "found") {
          // La date seule (jamais un contenu) : l'assistant sait que l'app lit le dossier.
          void fetch(withCourse("/api/notes/local", courseId), {
            method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ files: r.folder.notes.length }),
          }).catch(() => {});
        }
      } catch {
        if (alive) setRead({ status: "failed", for: courseId });
      }
    })();
    return () => { alive = false; };
  }, [dir, code, name, courseId, tick]);

  const reload = useCallback(() => setTick((n) => n + 1), []);
  const current: LocalRead = !dir ? { status: "idle" } : read.for === courseId ? read : { status: "reading" };
  return { read: current, reload };
}

type Actions = { connect: () => void; reopen: () => void; forget: () => void; reload: () => void };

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
        <Button variant="primary" size="sm" onClick={actions.connect}>
          <FolderOpen className="size-4" strokeWidth={2.25} aria-hidden="true" />
          {t("connectCta")}
        </Button>
      </Panel>
    );
  }
  if (state.kind === "prompt") {
    return (
      <div className="flex flex-wrap items-center gap-3 rounded-lg border border-line bg-surface-2/40 px-4 py-3">
        <p className="text-[0.88rem] text-ink-2">{t("reopenBody")}</p>
        <Button size="sm" variant="secondary" onClick={actions.reopen}>{t("reopenCta")}</Button>
        <Button size="sm" variant="ghost" onClick={actions.forget}>{t("forget")}</Button>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-line bg-surface-2/40 px-4 py-3" aria-live="polite">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <p className="min-w-0 text-[0.88rem] text-ink-1">
          {read.status === "reading" ? t("reading") : t("source", { name: state.dir.name })}
        </p>
        <span className="flex flex-wrap gap-2 sm:ml-auto">
          <Button size="sm" variant="ghost" onClick={actions.reload} disabled={read.status === "reading"}>
            <RefreshCw className="size-3.5" strokeWidth={2.25} aria-hidden="true" />
            {t("reload")}
          </Button>
          <Button size="sm" variant="ghost" onClick={actions.connect}>{t("pickOther")}</Button>
          <Button size="sm" variant="ghost" onClick={actions.forget}>{t("forget")}</Button>
        </span>
      </div>
      {read.status === "found" && <p className="text-[0.8rem] text-ink-3">{t("localOnly")}</p>}
      {read.status === "found" && read.folder.truncated && <p className="text-[0.8rem] text-ink-3">{t("truncated")}</p>}
      {read.status === "not_found" && (
        <p className="text-[0.85rem] text-ink-2">
          {t("notFound", { name: state.dir.name })}
          {read.folders.length > 0 && <span className="block text-ink-3">{t("notFoundList", { list: read.folders.join(", ") })}</span>}
        </p>
      )}
      {read.status === "failed" && <p className="text-[0.85rem] text-ink-2">{t("readFailed")}</p>}
    </div>
  );
}

/**
 * Envoi explicite des PDF du dossier (annales, séries, cours) : l'étudiant coche, le navigateur lit chaque fichier
 * sur le disque et l'envoie par la route du dépôt de l'app (mêmes contrôles qu'un dépôt à la main). Rien ne part
 * sans ce clic, et jamais une note.
 */
export function SendToCortex({ folder, courseId, onCortex, onSent }: {
  folder: LocalCourseFolder; courseId: string; onCortex: readonly string[]; onSent: (names: string[]) => void;
}) {
  const t = useTranslations("folder.local.send");
  const f = useFmt();
  const items = useMemo(() => sendPlan(folder.sources, onCortex), [folder.sources, onCortex]);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ sent: number; errors: string[] } | null>(null);
  const chosen = items.filter((i) => i.status === "new" && picked.has(i.path));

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
        const res = await fetch(withCourse(`/api/sources/add?category=${item.category}`, courseId), { method: "POST", body: fd });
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
        <ul className="flex flex-col divide-y divide-line">
          {items.map((i) => (
            <li key={i.path} className="flex items-center gap-3 py-2">
              <input
                id={`send-${i.path}`} type="checkbox" className="size-4 shrink-0 accent-[var(--color-accent)]"
                disabled={i.status !== "new" || busy} checked={i.status === "new" && picked.has(i.path)} onChange={() => toggle(i.path)}
              />
              <label htmlFor={`send-${i.path}`} className="min-w-0 flex-1 truncate font-mono text-[0.82rem] text-ink-1">{i.path}</label>
              <span className="hidden shrink-0 text-[0.78rem] text-ink-3 sm:inline">{t(`category.${i.category}`)}</span>
              <span className="shrink-0 text-[0.78rem] tabular-nums text-ink-4">{f.bytes(i.size)}</span>
              {i.status === "on_cortex" && <Badge size="xs" tone="success">{t("onCortex")}</Badge>}
              {i.status === "too_large" && <Badge size="xs" tone="warning">{t("tooLarge")}</Badge>}
            </li>
          ))}
        </ul>
      )}
      {items.some((i) => i.status === "new") && (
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
