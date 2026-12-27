import fs from "node:fs";
import { storage } from "@/lib/storage";
import { statLocal, walkFiles } from "@/lib/storage/local";

const BACKOFF_MS = 1_000;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Rejoue une opération idempotente : trois essais, 1 s puis 2 s d'attente. */
export async function withRetry<T>(fn: () => Promise<T>, backoffMs = BACKOFF_MS): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try { return await fn(); } catch (e) {
      if (attempt >= 3) throw e;
      await wait(backoffMs * attempt);
    }
  }
}

/** Taille et date de chaque fichier local sous `paths` (dossiers ou fichiers). */
function localFiles(paths: string[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const p of paths) {
    const one = statLocal(p);
    for (const f of one ? [{ path: p, ...one }] : walkFiles(p)) out.set(f.path, `${f.size}:${f.mtimeMs}`);
  }
  return out;
}

/**
 * Travail d'un job sur les fichiers du cours, et leur envoi au seau RÉESSAYÉ (scripts/run-job.ts).
 * withLocalDir n'envoie qu'une fois : une erreur passagère laissait un examen « terminé » dont le PDF
 * n'existait que dans ce conteneur. Le travail, lui, ne se rejoue jamais : un nouvel essai remarque
 * modifiés les fichiers que `fn` a changés, et resupprime ceux qu'elle a supprimés.
 * `flushError` : l'envoi a échoué trois fois. Une exception de `fn` ou du rapatriement remonte.
 */
export async function withJobFiles<T>(paths: string[], fn: () => Promise<T>, backoffMs = BACKOFF_MS): Promise<{ result: T; flushError?: unknown }> {
  let before = new Map<string, string>();
  const ran: { result: T }[] = [];
  try {
    await storage().withLocalDir(paths, async () => {
      before = localFiles(paths);
      ran.push({ result: await fn() });
    });
    return ran[0];
  } catch (e) {
    if (!ran.length) throw e;
  }
  const now = localFiles(paths);
  const changed = [...now].filter(([p, s]) => before.get(p) !== s).map(([p]) => p);
  const gone = [...before.keys()].filter((p) => !now.has(p));
  let flushError: unknown;
  for (const n of [1, 2]) {
    await wait(backoffMs * n);
    try {
      await storage().withLocalDir(paths, async () => {
        const at = new Date(Date.now() + 5); // jamais une date déjà photographiée
        for (const p of changed) { try { fs.utimesSync(p, at, at); } catch { /* disparu depuis */ } }
        for (const p of gone) fs.rmSync(p, { force: true });
      });
      return ran[0];
    } catch (e) { flushError = e; }
  }
  return { ...ran[0], flushError };
}
