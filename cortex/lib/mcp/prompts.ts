import * as z from "zod/v4";
import type { McpServer } from "@modelcontextprotocol/server";
import type { Role } from "@/lib/method/playbook";

/**
 * PROMPTS MCP (B3, méthode) — les commandes que le client propose à l'étudiant (« / » dans Claude).
 * Chacun ne fait qu'une chose : faire appeler start_session avec le bon rôle. La méthode vit dans
 * le playbook, rendu par start_session : un client qui n'expose pas les prompts (ChatGPT) obtient
 * exactement le même effet par l'outil seul. Noms de la spec (français, comme les noms du dossier).
 */

type PromptDef = { name: string; title: string; description: string; role: Role; course: "required" | "optional" | "none"; ask?: string };

export const PROMPTS: readonly PromptDef[] = [
  {
    name: "onboarding", title: "Set up Cortex", role: "onboarding", course: "none",
    description: "First session: your profile, your courses and where their material lives, your course folders.",
  },
  {
    name: "semestre", title: "Semester plan", role: "orchestrator", course: "none",
    description: "Where each course stands, what is at risk, and the plan until the exams.",
    ask: "Give me the state of every course and a plan until the exams, in exam points per hour, with my real pace.",
  },
  {
    name: "cours", title: "Go through a lecture", role: "lecture", course: "required",
    description: "Go through one week of a course's lecture and keep clean notes of it.",
  },
  {
    name: "serie", title: "Exercise sheet", role: "exercises", course: "required",
    description: "Work on an exercise sheet, one exercise at a time, without being given the answers.",
  },
  {
    name: "preparer-matiere", title: "Prepare a course", role: "onboarding", course: "required",
    description: "Set up one course: its sources, the collection of its material, its folder.",
    ask: "Set up only this course: its sources, the collection checklist and its folder; skip the questions about me already answered in the profile.",
  },
  {
    name: "point-du-jour", title: "Today's plan", role: "orchestrator", course: "none",
    description: "What to work on today, in three lines.",
    ask: "Tell me what to work on today, in three lines (course · role · what exactly).",
  },
];

/** Texte du message : toujours start_session d'abord, puis la demande propre au prompt. */
export function promptText(p: PromptDef, args: { course?: string; detail?: string }): string {
  const course = args.course?.trim();
  const call = course
    ? `start_session with role "${p.role}" and course "${course}"`
    : `start_session with role "${p.role}"`;
  return [
    `Call the Cortex tool ${call}, then follow the instructions it returns for the whole session.`,
    p.ask ?? "",
    args.detail?.trim() ? `Details from me: ${args.detail.trim()}` : "",
  ].filter(Boolean).join("\n");
}

export function registerPrompts(server: McpServer): void {
  for (const p of PROMPTS) {
    const detail = z.string().max(500).optional().describe("Anything to add (e.g. which week, which sheet).");
    const argsSchema = p.course === "none"
      ? z.object({ detail })
      : z.object({
        course: p.course === "required" ? z.string().min(1).max(80).describe("Course id or code.") : z.string().max(80).optional(),
        detail,
      });
    server.registerPrompt(p.name, { title: p.title, description: p.description, argsSchema }, (args: { course?: string; detail?: string }) => ({
      messages: [{ role: "user" as const, content: { type: "text" as const, text: promptText(p, args) } }],
    }));
  }
}
