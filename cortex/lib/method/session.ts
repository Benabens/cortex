import { runWithCourse } from "@/db/client";
import { listCoursesOf, type CourseConfig } from "@/lib/courses";
import { listNotes, readNote, toPull, type NoteMeta } from "./notes";

/**
 * ÉTAT D'UNE SESSION (B1, méthode) — ce que start_session rend en plus de la consigne du rôle :
 * le dernier compte rendu de `notes/avancement.md`, la prochaine étape qu'il annonce, et la date
 * de la copie de chaque fichier (rattrapage de synchro au début d'une session).
 */

export type CourseState = { progress: string | null; next: string | null; files: NoteMeta[]; toPull: Array<{ path: string; hash: string; updated_at: string }> };

/** Dernière entrée « ## … » d'un avancement (le compte rendu standard « Done / Next / Blockers »). */
export function lastEntry(markdown: string): string | null {
  const body = markdown.replace(/^﻿?---\r?\n[\s\S]*?\r?\n---\r?\n?/, "").trim();
  if (!body) return null;
  const starts = [...body.matchAll(/^## .*$/gm)].map((m) => m.index ?? 0);
  return (starts.length ? body.slice(starts[starts.length - 1]) : body).trim();
}

/** Ligne « Next » / « Suite » d'une entrée, si elle en a une. */
export function nextOf(entry: string | null): string | null {
  const m = entry && /^\s*(?:[-*]\s*)?\*{0,2}(?:Next|Suite|Prochaine étape)\*{0,2}\s*:\*{0,2}\s*(.+)$/im.exec(entry);
  return m ? m[1].trim().slice(0, 500) : null;
}

/** État du cours courant (runWithCourse). */
export async function courseState(): Promise<CourseState> {
  const [files, pull, progress] = await Promise.all([listNotes(), toPull(), readNote("notes/avancement.md")]);
  const entry = progress ? lastEntry(progress.content) : null;
  return { progress: entry, next: nextOf(entry), files, toPull: pull };
}

/** Pour les rôles sans cours : chaque cours du compte, son nombre de notes et la date de la dernière copie. */
export async function coursesNotesOverview(userId: string): Promise<Array<{ course: CourseConfig; files: number; lastCopy: string | null }>> {
  const out: Array<{ course: CourseConfig; files: number; lastCopy: string | null }> = [];
  for (const course of listCoursesOf(userId).slice(0, 40)) {
    const notes = await runWithCourse(course.id, () => listNotes());
    out.push({ course, files: notes.length, lastCopy: notes.reduce<string | null>((m, n) => (!m || n.updated_at > m ? n.updated_at : m), null) });
  }
  return out;
}
