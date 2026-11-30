import { authAll, authGet, authRun } from "@/db/auth-store";
import { runWithCourse } from "@/db/client";
import { runWithUser } from "@/db/context";
import { nowStr, q } from "@/db/q";
import { MOCK_EXAM_JOB_TYPES } from "@/lib/jobs";

/**
 * « PREMIERS PAS » DE L'ACCUEIL — quatre lignes cochées depuis l'état réel en base, pas depuis
 * des événements : une action faite par le connecteur (Claude, ChatGPT) compte comme dans l'app,
 * puisque les deux écrivent au même endroit.
 *
 * Réservé aux comptes nés avec l'intro (users.intro_state non NULL) : un compte d'avant n'a
 * rien à découvrir. Masquable pour toujours (first_steps_hidden_at), retirée quand tout est fait.
 */

export type FirstSteps = {
  show: boolean;
  steps: { connected: boolean; course: boolean; annales: boolean; mockExam: boolean };
};

const ANNALES_SQL = `SELECT 1 AS ok FROM sources WHERE type IN ('final','midterm') LIMIT 1`;
const MOCK_EXAM_SQL = `SELECT 1 AS ok FROM jobs WHERE status = 'done' AND type IN (${MOCK_EXAM_JOB_TYPES.map((t) => `'${t}'`).join(",")}) LIMIT 1`;

/** Vrai si la requête trouve une ligne dans le tenant du cours ; tenant pas encore créé = faux. */
async function inCourse(userId: string, courseId: string, sql: string): Promise<boolean> {
  try {
    return !!(await runWithUser(userId, () => runWithCourse(courseId, () => q.get<{ ok: number }>(sql))));
  } catch {
    return false;
  }
}

export async function firstSteps(userId: string): Promise<FirstSteps> {
  const user = await authGet<{ intro_state: string | null; first_steps_hidden_at: string | null }>(
    `SELECT intro_state, first_steps_hidden_at FROM users WHERE id = ?`, userId,
  );
  const grant = await authGet<{ id: string }>(`SELECT id FROM oauth_grants WHERE user_id = ? AND revoked_at IS NULL LIMIT 1`, userId);
  const courses = await authAll<{ id: string }>(`SELECT id FROM courses WHERE owner_user_id = ? ORDER BY created_at`, userId);
  let annales = false, mockExam = false;
  for (const c of courses) {
    annales ||= await inCourse(userId, c.id, ANNALES_SQL);
    mockExam ||= await inCourse(userId, c.id, MOCK_EXAM_SQL);
    if (annales && mockExam) break;
  }
  const steps = { connected: !!grant, course: courses.length > 0, annales, mockExam };
  const allDone = Object.values(steps).every(Boolean);
  return { show: !!user?.intro_state && !user.first_steps_hidden_at && !allDone, steps };
}

export async function hideFirstSteps(userId: string): Promise<void> {
  await authRun(`UPDATE users SET first_steps_hidden_at = ? WHERE id = ? AND first_steps_hidden_at IS NULL`, nowStr(), userId);
}
