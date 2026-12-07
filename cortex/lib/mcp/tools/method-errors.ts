import { MethodAccessError, requireMethod } from "@/lib/method/access";
import { NotesError } from "@/lib/method/notes";
import { ExerciseError } from "@/lib/method/exercises";
import { CompareError } from "@/lib/method/previous";
import { ProfileError } from "@/lib/method/profile";
import { ToolError, codeForStatus } from "../tool";

/** Erreurs métier de lib/method traduites pour l'assistant ; toute autre erreur remonte telle quelle. */
export function methodToolError(e: unknown): unknown {
  if (e instanceof NotesError || e instanceof CompareError || e instanceof ExerciseError) return new ToolError(codeForStatus(e.status), e.message);
  if (e instanceof ProfileError) return new ToolError("invalid_input", e.message);
  if (e instanceof MethodAccessError) return new ToolError("plan_required", e.message);
  return e;
}

/** Garde des outils de la méthode réservés à Pro (D9, lib/method/access) ; la lecture de ses données n'y passe pas. */
export async function requireMethodTool(userId: string): Promise<void> {
  try {
    await requireMethod(userId);
  } catch (e) {
    throw methodToolError(e);
  }
}
