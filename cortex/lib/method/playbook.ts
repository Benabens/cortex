import fs from "node:fs";
import path from "node:path";

/**
 * LE PLAYBOOK (B2, méthode) — la méthode de travail, générique, découpée par rôle. Ce sont des
 * fichiers Markdown du dépôt (`lib/method/playbook/*.md`, du produit, pas du contenu de cours),
 * lus au premier appel puis gardés en mémoire. Les préréglages d'un établissement (`presets/`) ne
 * sont servis qu'à l'onboarding, quand la fiche de l'étudiant les désigne.
 */

export const ROLES = ["orchestrator", "lecture", "exercises", "preparer", "onboarding"] as const;
export type Role = (typeof ROLES)[number];

/** Version du playbook : à changer à chaque modification de fond (renvoyée par start_session). */
export const PLAYBOOK_VERSION = "2026-12-05.1";

const DIR = path.join(process.cwd(), "lib", "method", "playbook");
const cache = new Map<string, string>();

function read(rel: string): string {
  let text = cache.get(rel);
  if (text === undefined) {
    text = fs.readFileSync(path.join(DIR, rel), "utf8").trim();
    cache.set(rel, text);
  }
  return text;
}

/** Consigne complète d'un rôle : principes communs + rôle + formats de révision (pour lecture et préparation). */
export function playbookFor(role: Role): string {
  const parts = [read("common.md"), read(`${role}.md`)];
  if (role === "lecture" || role === "preparer" || role === "orchestrator") parts.push(read("formats.md"));
  return parts.join("\n\n");
}

/** La fiche d'un des 8 formats de révision (1-8) dans formats.md : ce qu'il est et quand le faire. */
export function revisionFormatGuide(n: number): string {
  const entries = read("formats.md").split(/\n(?=\d\.\s)/).slice(1);
  // Une entrée s'arrête à la ligne vide : le paragraphe qui suit la liste n'appartient pas au format 8.
  return (entries[n - 1] ?? "").split(/\n\s*\n/)[0].replace(/^\d\.\s*/, "").replace(/\s+/g, " ").trim();
}

/** Texte de la tâche de nuit (B19), à coller dans la tâche planifiée du client. */
export function nightTaskText(): string {
  return read("night-task.md");
}

/** Préréglages connus (un fichier par établissement dans presets/), choisis par l'université déclarée. */
export function presetFor(university: string | undefined): { id: string; text: string } | null {
  if (!university) return null;
  const want = university.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
  let files: string[];
  try {
    files = fs.readdirSync(path.join(DIR, "presets")).filter((f) => f.endsWith(".md"));
  } catch {
    return null;
  }
  for (const f of files) {
    const text = read(path.join("presets", f));
    const aliases = /^aliases:\s*(.+)$/m.exec(text)?.[1].split(",").map((s) => s.trim().toLowerCase()) ?? [];
    if (aliases.some((a) => a && want.includes(a))) return { id: f.replace(/\.md$/, ""), text: text.replace(/^aliases:.*\n?/m, "").trim() };
  }
  return null;
}
