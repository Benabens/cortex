"use client";

import { useMemo, useState } from "react";
import { useTranslations } from "use-intl/react";
import { FolderEmpty, FolderExplorer } from "@/components/cours/FolderExplorer";
import { LocalFolderBar, SendToCortex, useLocalCourse } from "@/components/method/LocalFolder";
import { useLocalFolder, type FolderScope } from "@/components/method/useLocalFolder";
import { LoadError } from "@/components/ui/LoadError";
import { PageHeader } from "@/components/ui/PageHeader";
import { Skeleton } from "@/components/ui/primitives";
import { TwoPane } from "@/components/ui/TwoPane";
import { useFmt } from "@/lib/i18n/use-fmt";
import { localFolderView, type LocalFile } from "@/lib/local-folder";
import { dossierState } from "@/lib/method/dossier-state";
import type { NotesResp } from "@/app/api/notes/route";
import type { FolderFile } from "@/lib/method/folder-view";
import type { DirHandle } from "@/lib/ux/local-file";
import type { SourcesResp } from "@/lib/ux/sources";
import { useApi, useCourse, withCourse } from "@/lib/ux/api";

/**
 * Vue du dossier matière (B24) : la copie des notes synchronisées, en lecture seule (D8) — ou, avec le dossier
 * de l'ordinateur connecté (local-first, `CORTEX_LOCAL_FOLDER=1`, Chrome/Edge), les notes lues en direct sur
 * le disque, dans le navigateur, sans passer par le serveur ni par l'assistant.
 */
export default function DossierPage() {
  const { courseId } = useCourse();
  // Un cours, un dossier : changer de cours repart de l'arbre, sans note de l'ancien cours.
  return <Dossier key={courseId} />;
}

function Dossier() {
  const t = useTranslations("folder");
  const f = useFmt();
  const { courseId, ready, course } = useCourse();
  // Deux choix distincts : ouvrir une note du disque ne redemande rien au serveur.
  const [picked, setPicked] = useState<string | null>(null);
  const [localPath, setLocalPath] = useState<string | null>(null);
  const { data, loading, error, refetch } = useApi<NotesResp>(`/api/notes${picked ? `?path=${encodeURIComponent(picked)}` : ""}`);
  // La dernière vue reçue reste à l'écran pendant qu'une autre note charge : l'arbre ne clignote pas.
  const [last, setLast] = useState<NotesResp | null>(null);
  if (data && data !== last) setLast(data);
  const view = data ?? last;

  // Dossier de l'ordinateur (local-first) : lu dans le navigateur, il passe devant la copie Cortex.
  const local = useLocalFolder(view ? view.method.local_folder : error ? false : null, courseId);
  const courseRef = useMemo(() => (course ? { code: course.code, name: course.name } : null), [course]);
  const read = useLocalCourse(local.state, courseRef, courseId, local.recheck);
  const localFolder = read.status === "found" ? read.folder : null;
  const keyFiles = view?.key_files;
  // La note montrée d'office est retenue : un fichier ajouté avant elle dans la liste ne la remplace pas sous les yeux.
  // Ce n'est pas un choix de l'étudiant : l'explorateur ne reçoit que `localPath`, donc au téléphone la liste reste devant.
  const [localDefault, setLocalDefault] = useState<string | null>(null);
  const localView = useMemo(
    () => (localFolder ? localFolderView(localFolder, localPath ?? localDefault, keyFiles) : null),
    [localFolder, localPath, localDefault, keyFiles],
  );
  if (localDefault === null && localView?.file) setLocalDefault(localView.file.path);
  const sources = useApi<SourcesResp>(localFolder ? "/api/sources" : null);
  const [sent, setSent] = useState<string[]>([]);
  const onCortex = useMemo(
    () => [...(sources.data?.sources ?? []).map((s) => s.path), ...(sources.data?.unread ?? []).map((u) => u.path), ...sent],
    [sources.data, sent],
  );
  // Dossier connecté pas encore lu : ni la copie Cortex, ni un état vide trompeur, le squelette.
  const localPending = (local.state.kind === "checking" && !!view?.method.local_folder)
    || (local.state.kind === "ready" && (read.status === "idle" || read.status === "reading"));
  const state = localView ? "loaded" : dossierState(ready, courseId, view);
  const actions = {
    connect: (scope: FolderScope) => void local.connect(scope), link: (dir: DirHandle) => void local.link(dir),
    reopen: () => void local.reopen(), forget: () => void local.forget(),
  };
  // D9 : proposer de connecter le dossier suit l'accès à la méthode ; un dossier déjà connecté reste lisible.
  const bar = local.state.kind === "none" && state === "pro_locked" ? null : <LocalFolderBar state={local.state} read={read} actions={actions} />;

  if (localView && localFolder) {
    const send = (
      <SendToCortex
        folder={localFolder} courseId={courseId} onCortex={onCortex}
        onSent={(names) => { setSent((s) => [...s, ...names]); sources.refetch(); }}
      />
    );
    if (localView.notes.length === 0) {
      return (
        <div className="flex flex-col gap-6">
          <PageHeader title={t("title")} description={t("local.description")} />
          {bar}
          <p className="text-[0.875rem] text-ink-3">{t("local.emptyLocal")}</p>
          {send}
        </div>
      );
    }
    return (
      <FolderExplorer
        notes={localView.notes}
        file={localView.file && asFolderFile(localView.file)}
        picked={localPath}
        loading={false}
        lastSync={null}
        exportHref={null}
        syncLocked={false}
        onPick={setLocalPath}
        onClose={() => setLocalPath(null)}
        description={t("local.description")}
        status={null}
        banner={bar}
        footerExtra={send}
        stamp={(file) => t("local.modified", { when: f.dateTime(file.updated_at) })}
      />
    );
  }

  if (localPending) return <DossierSkeleton title={t("title")} description={t("description")} loadingLabel={t("loading")} />;

  if (state !== "loaded") {
    return (
      <div className="flex flex-col gap-6">
        <PageHeader title={t("title")} description={t("description")} />
        {bar}
        <FolderEmpty locked={state === "pro_locked"} />
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex flex-col gap-6">
        <PageHeader title={t("title")} description={t("description")} />
        <LoadError title={t("loadFailed")} hint={t("loadHint")} onRetry={refetch} />
      </div>
    );
  }

  if (!view) return <DossierSkeleton title={t("title")} description={t("description")} loadingLabel={t("loading")} />;

  return (
    <FolderExplorer
      notes={view.notes}
      // Pendant qu'une autre note charge, `data` est vide : on ne montre pas l'ancienne sous le nouveau nom.
      file={data?.file && (picked == null || data.file.path === picked) ? data.file : null}
      picked={picked}
      loading={loading}
      lastSync={view.last_sync}
      exportHref={withCourse("/api/notes/export", courseId)}
      syncLocked={!view.method.allowed}
      onPick={setPicked}
      onClose={() => setPicked(null)}
      banner={bar}
    />
  );
}

/** Une note lue sur l'ordinateur, sous la forme d'une note de la copie : même rendu, sans « à récupérer ». */
function asFolderFile(file: LocalFile): FolderFile {
  return { path: file.path, type: file.type, updated_at: file.modified, origin: "local", blocks: file.blocks, rules: file.rules };
}

/** Le chargement a la forme de l'écran : l'arbre à gauche, la note à droite. */
function DossierSkeleton({ title, description, loadingLabel }: { title: string; description: string; loadingLabel: string }) {
  return (
    <div aria-busy="true" aria-label={loadingLabel}>
      <TwoPane
        listLabel={loadingLabel}
        detailLabel={loadingLabel}
        open={false}
        header={
          <div className="grid gap-3">
            <PageHeader title={title} description={description} />
            <Skeleton className="h-3 w-48" />
          </div>
        }
        list={
          <div className="grid gap-3 px-3 pt-1">
            {[0, 1, 2, 3, 4, 5].map((i) => (
              <Skeleton key={i} className={i % 3 === 0 ? "h-3 w-24" : "h-4 w-3/4"} />
            ))}
          </div>
        }
        detail={
          <div className="grid gap-5">
            <Skeleton className="h-4 w-56 max-w-full" />
            <div className="grid gap-3">
              {[0, 1, 2, 3, 4].map((i) => (
                <Skeleton key={i} className={i === 4 ? "h-4 w-2/3" : "h-4"} />
              ))}
            </div>
          </div>
        }
      />
    </div>
  );
}
