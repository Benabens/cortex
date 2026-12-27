import { checkBeforeSend, humanClick, plan } from "./engine";
import { loadStudents } from "./facts";
import { readHistory, readOverrides, readPauses, readSettings } from "./store";
import { DAY } from "./time";
import type { Decision, Settings, StudentFacts } from "./types";

/**
 * RELANCES, l'assemblage : la base (faits, réglages, historique, accords) passée au moteur. C'est la
 * seule porte entre les deux : la tâche d'envoi (lot B), la console (lot C) et la relecture passent
 * par ici, et n'écrivent jamais leurs propres règles.
 */

/** Planning réel : ce qui est parti, ce qui part maintenant, ce qui est prévu, attend ton accord, ne partira pas. */
export async function planAll(opts: { now?: number; horizonDays?: number; settings?: Settings } = {}): Promise<{
  settings: Settings;
  students: StudentFacts[];
  decisions: Decision[];
}> {
  const now = opts.now ?? Date.now();
  const [settings, students, history, { approved, skipped }, pauses] = await Promise.all([
    opts.settings ? Promise.resolve(opts.settings) : readSettings(),
    loadStudents(now),
    readHistory(),
    readOverrides(),
    readPauses(),
  ]);
  const until = now + (opts.horizonDays ?? 14) * DAY;
  const decisions = students
    .flatMap((student) => plan({ student, settings, now, until, history: history.get(student.id) ?? [], approved, skipped, pauses }))
    .sort((a, b) => a.at - b.at || a.key.localeCompare(b.key));
  return { settings, students, decisions };
}

/**
 * CONTRÔLE REFAIT JUSTE AVANT L'ENVOI : faits, préférences, réglages, historique et accords relus à
 * l'instant, puis le moteur. Le lot B l'appelle après avoir gagné le claim et avant le transport ;
 * `ok: false` = rien ne part (rendre la clé, inscrire la décision au journal).
 */
export async function recheck(key: string, userId: string, now = Date.now()): Promise<{ ok: boolean; decision: Decision | null }> {
  const [settings, students, history, { approved, skipped }, pauses] = await Promise.all([readSettings(), loadStudents(now), readHistory([userId]), readOverrides(), readPauses()]);
  const student = students.find((s) => s.id === userId);
  if (!student) return { ok: false, decision: null };
  return checkBeforeSend({ student, settings, now, history: history.get(userId) ?? [], approved, skipped, pauses }, key);
}

/**
 * RELECTURE DES N DERNIERS JOURS (30 par défaut) : les réglages donnés (ou en vigueur) appliqués aux
 * faits réels du passé, en simulation : rien n'est écrit, rien ne part. Un clic connu d'un vrai
 * mail de même clé est repris ; sinon pas de clic.
 */
export async function replay(opts: { now?: number; days?: number; settings?: Settings } = {}): Promise<Decision[]> {
  const now = opts.now ?? Date.now();
  const days = opts.days ?? 30;
  const [settings, students, history, pauses] = await Promise.all([opts.settings ? Promise.resolve(opts.settings) : readSettings(), loadStudents(now), readHistory(), readPauses()]);
  const clicked = new Set([...history.values()].flat().filter(humanClick).map((m) => m.key));
  return students
    .flatMap((student) => plan({ student, settings, now, until: now, since: now - days * DAY, simulate: { click: (key) => clicked.has(key) }, pauses }))
    .sort((a, b) => a.at - b.at || a.key.localeCompare(b.key));
}
