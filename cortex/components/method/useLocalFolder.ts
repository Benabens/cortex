"use client";

import { useCallback, useEffect, useState } from "react";
import { folderAccess, forgetFolder, localFilesSupported, pickFolder, saveFolder, savedFolder, type DirHandle } from "@/lib/ux/local-file";

/**
 * Le dossier Cortex de l'ordinateur, côté page (local-first, docs/LOCAL-FIRST.md) : un seul dossier pour tous les
 * cours, gardé dans IndexedDB sous la clé `method:root`. Au retour, l'accès est relu sans rien demander ; s'il
 * faut le redonner, l'état est `prompt` et `reopen` le redemande (Chrome l'exige d'un clic). Sans File System
 * Access (Safari, Firefox, iPad), `unsupported` : rien n'est appelé.
 */
export const ROOT_KEY = "method:root";

export type LocalFolderState =
  | { kind: "off" }
  | { kind: "unsupported" }
  | { kind: "checking" }
  | { kind: "none" }
  | { kind: "prompt"; dir: DirHandle }
  | { kind: "ready"; dir: DirHandle };

/** `enabled` : le drapeau tel que le serveur l'a dit ; `null` tant qu'il ne l'a pas dit (l'état reste `checking`). */
export function useLocalFolder(enabled: boolean | null) {
  const [state, setState] = useState<LocalFolderState>({ kind: "checking" });

  useEffect(() => {
    if (enabled === null) return;
    let alive = true;
    void (async () => {
      const next: LocalFolderState = !enabled ? { kind: "off" }
        : !localFilesSupported() ? { kind: "unsupported" }
        : await (async () => {
          const dir = await savedFolder(ROOT_KEY);
          if (!dir) return { kind: "none" } as const;
          return (await folderAccess(dir, false).catch(() => false)) ? { kind: "ready", dir } as const : { kind: "prompt", dir } as const;
        })();
      if (alive) setState(next);
    })();
    return () => { alive = false; };
  }, [enabled]);

  /** Choisir le dossier (clic). Annulé : l'état ne change pas. */
  const connect = useCallback(async () => {
    const dir = await pickFolder();
    if (!dir) return;
    await saveFolder(ROOT_KEY, dir);
    setState({ kind: "ready", dir });
  }, []);

  /** Redonner l'accès au dossier gardé (clic). */
  const reopen = useCallback(async () => {
    if (state.kind !== "prompt") return;
    if (await folderAccess(state.dir, true).catch(() => false)) setState({ kind: "ready", dir: state.dir });
  }, [state]);

  const forget = useCallback(async () => {
    await forgetFolder(ROOT_KEY);
    setState({ kind: "none" });
  }, []);

  return { state, connect, reopen, forget };
}
