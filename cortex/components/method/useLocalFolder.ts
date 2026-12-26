"use client";

import { useCallback, useEffect, useState } from "react";
import type { LinkedCourse } from "@/lib/local-folder";
import type { CourseInfo } from "@/lib/ux/api";
import { folderAccess, forgetFolder, localFilesSupported, pickFolder, saveFolder, savedFolder, type DirHandle } from "@/lib/ux/local-file";

/**
 * Le dossier de l'ordinateur, côté page (local-first, docs/LOCAL-FIRST.md), gardé dans IndexedDB. Deux portées :
 *   - `course` : le dossier que l'étudiant a relié à CE cours (clé par cours), quels que soient son nom et son contenu ;
 *   - `root`   : la racine commune à tous les cours (`method:root`), lue quand le cours n'a pas son propre dossier.
 * Au retour, l'accès est relu sans rien demander ; s'il faut le redonner, l'état est `prompt` et `reopen` le
 * redemande (Chrome l'exige d'un clic). Sans File System Access (Safari, Firefox, iPad), `unsupported` : rien n'est
 * appelé.
 */
export const ROOT_KEY = "method:root";
/** Distincte de la clé des originaux (`<id du cours>`, app/sources/locale) : ce dossier-là a pu être choisi pour y retrouver un seul fichier. */
export const courseKey = (courseId: string) => `method:course:${courseId}`;

export type FolderScope = "course" | "root";
export type LocalFolderState =
  | { kind: "off" }
  | { kind: "unsupported" }
  | { kind: "checking" }
  | { kind: "none" }
  | { kind: "prompt"; dir: DirHandle; scope: FolderScope }
  | { kind: "ready"; dir: DirHandle; scope: FolderScope };

const granted = (dir: DirHandle, ask = false) => folderAccess(dir, ask).catch(() => false);

async function resolveFolder(courseId: string): Promise<LocalFolderState> {
  if (!localFilesSupported()) return { kind: "unsupported" };
  const own = await savedFolder(courseKey(courseId));
  const dir = own ?? await savedFolder(ROOT_KEY);
  if (!dir) return { kind: "none" };
  return { kind: (await granted(dir)) ? "ready" : "prompt", dir, scope: own ? "course" : "root" };
}

/**
 * Le dossier d'un cours. `enabled` : le drapeau tel que le serveur l'a dit ; `null` tant qu'il ne l'a pas dit (l'état
 * reste `checking`). Un seul cours par montage : la page se remonte (`key`) quand le cours change.
 */
export function useLocalFolder(enabled: boolean | null, courseId: string) {
  const [state, setState] = useState<LocalFolderState>({ kind: "checking" });

  useEffect(() => {
    if (enabled === null) return;
    let alive = true;
    void (async () => {
      const next: LocalFolderState = enabled ? await resolveFolder(courseId) : { kind: "off" };
      if (alive) setState(next);
    })();
    return () => { alive = false; };
  }, [enabled, courseId]);

  /** Relier un dossier à ce cours, ou en faire la racine commune : toujours un choix de l'étudiant. */
  const link = useCallback(async (dir: DirHandle, scope: FolderScope = "course") => {
    // Un dossier trouvé dans la racine porte l'accès de la racine ; Chrome le redemande au besoin (clic en cours).
    if (!(await granted(dir, true))) return;
    await saveFolder(scope === "course" ? courseKey(courseId) : ROOT_KEY, dir);
    setState({ kind: "ready", dir, scope });
  }, [courseId]);

  /** Choisir un dossier (clic). Annulé : l'état ne change pas. */
  const connect = useCallback(async (scope: FolderScope) => {
    const dir = await pickFolder();
    if (dir) await link(dir, scope);
  }, [link]);

  /** Redonner l'accès au dossier gardé (clic). */
  const reopen = useCallback(async () => {
    if (state.kind === "prompt" && await granted(state.dir, true)) setState({ ...state, kind: "ready" });
  }, [state]);

  /** Oublier le dossier affiché : celui du cours rend la place à la racine commune, s'il y en a une. */
  const forget = useCallback(async () => {
    if (state.kind !== "ready" && state.kind !== "prompt") return;
    await forgetFolder(state.scope === "course" ? courseKey(courseId) : ROOT_KEY);
    setState(await resolveFolder(courseId));
  }, [state, courseId]);

  /** Une lecture a échoué : si c'est l'accès qui a été retiré (onglet resté en arrière-plan), le redemander. */
  const recheck = useCallback(async () => {
    if (state.kind === "ready" && !(await granted(state.dir))) setState({ ...state, kind: "prompt" });
  }, [state]);

  return { state, link, connect, reopen, forget, recheck };
}

export type SemesterFolders = { root: DirHandle | null; linked: LinkedCourse[]; prompt: DirHandle[] };

/** Tous les dossiers connectés, pour le semestre : la racine commune et ceux reliés à un cours de l'app. */
export function useSemesterFolders(courses: readonly CourseInfo[]) {
  const [folders, setFolders] = useState<SemesterFolders | null>(null);

  const load = useCallback(async (): Promise<SemesterFolders> => {
    const out: SemesterFolders = { root: null, linked: [], prompt: [] };
    if (!localFilesSupported()) return out;
    const root = await savedFolder(ROOT_KEY);
    if (root) { if (await granted(root)) out.root = root; else out.prompt.push(root); }
    for (const c of courses) {
      const dir = await savedFolder(courseKey(c.id));
      if (!dir) continue;
      if (await granted(dir)) out.linked.push({ course: { code: c.code, name: c.name }, dir });
      else out.prompt.push(dir);
    }
    return out;
  }, [courses]);

  useEffect(() => {
    let alive = true;
    void load().then((f) => { if (alive) setFolders(f); });
    return () => { alive = false; };
  }, [load]);

  /** Redonner l'accès (clic) ; Chrome peut n'en accorder qu'une partie par clic, le reste reste à rouvrir. */
  const reopen = useCallback(async () => {
    for (const dir of folders?.prompt ?? []) if (!(await granted(dir, true))) break;
    setFolders(await load());
  }, [folders, load]);

  /** L'accès à un dossier a-t-il été retiré depuis (page restée ouverte) ? Alors l'état est relu, et le bouton revient. */
  const recheck = useCallback(async (): Promise<boolean> => {
    const dirs = [folders?.root, ...(folders?.linked ?? []).map((l) => l.dir)].filter((d) => !!d);
    const kept = await Promise.all(dirs.map((d) => granted(d)));
    if (!kept.includes(false)) return true;
    setFolders(await load());
    return false;
  }, [folders, load]);

  return { folders, reopen, recheck };
}
