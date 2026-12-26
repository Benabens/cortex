import { UserFacingError, userError, type UserError } from "@/lib/i18n/user-error";
import { courseDigests } from "@/lib/originals/digests";
import { checkIndexQuota } from "@/lib/originals/index-quota";
import { checkPushFile, isRefusal, type PushFile } from "@/lib/push/files";
import { freedBy, pushedFiles } from "@/lib/push/store";
import type { SourceCategory } from "@/lib/course-source";
import { accountRoom } from "@/lib/storage-quota";

/**
 * PLAN D'UN ENVOI — les empreintes d'un dossier entrent, ce qu'il faut faire de chaque fichier sort :
 * `send`, `unchanged` (ce contenu est déjà dans le cours, sous n'importe quel nom), `skipped` (pas de la
 * catégorie demandée par `only_if`) ou `refused` avec sa raison. Chaque fichier accepté porte sa
 * catégorie. N'écrit rien dans le cours. Dans le contexte du compte et du cours.
 */

export const PLAN_MAX_FILES = 500;

export type PlanLine = { path: string; category?: SourceCategory } & (
  | { action: "send" }
  | { action: "skipped" }
  | { action: "unchanged"; stored_as?: string; same_as?: string }
  | { action: "refused"; refusal: UserError }
);

export type PushPlan = { lines: PlanLine[]; sendBytes: number };

export async function planPush(userId: string, courseId: string, raw: unknown): Promise<PushPlan> {
  if (!Array.isArray(raw) || !raw.length || raw.some((f) => !f || typeof f !== "object")) throw new UserFacingError(userError("push_body_invalid"), 400);
  if (raw.length > PLAN_MAX_FILES) throw new UserFacingError(userError("push_too_many_files", { max: PLAN_MAX_FILES }), 400);

  const names = new Set<string>();
  const checked = raw.map((r): { path: string; file: PushFile | null; refusal: UserError | null; aside?: SourceCategory } => {
    const f = checkPushFile(courseId, r);
    const shown = typeof (r as { path?: unknown }).path === "string" ? (r as { path: string }).path.slice(0, 400) : "";
    if (isRefusal(f)) return { path: shown, file: null, refusal: userError(f.code, f.params) };
    // Un fichier écarté ne prend pas de place et n'est le doublon de personne.
    if ("aside" in f) return { path: shown, file: null, refusal: null, aside: f.aside };
    if (names.has(f.rel)) return { path: shown, file: null, refusal: userError("push_path_invalid") };
    names.add(f.rel);
    return { path: shown, file: f, refusal: null };
  });
  const files = checked.flatMap((c) => c.file ?? []);

  const present = await courseDigests(courseId, new Set(files.map((f) => f.size)));
  const pushed = await pushedFiles();
  // Un chemin déjà envoyé dont le contenu a changé part toujours : sa nouvelle version remplace
  // l'ancienne, dont l'emplacement ne compte donc plus comme « déjà là » pour un autre fichier du lot.
  const replaced = new Set<string>();
  const isStale = (f: PushFile) => { const own = pushed.get(f.rel); return !!own && own.sha256 !== f.sha256; };
  for (const f of files) if (isStale(f)) replaced.add(pushed.get(f.rel)!.path);

  const indexFull = files.length ? await checkIndexQuota(userId) : null;
  const room = files.length ? await accountRoom(userId) : () => null;
  // Une nouvelle version ne pèse que sa différence avec celle dont elle prend la place.
  const freed = new Map<string, number>();
  for (const f of files) if (isStale(f)) freed.set(f.rel, await freedBy(courseId, pushed, f));
  const sentAs = new Map<string, string>();
  let planned = 0;
  let sendBytes = 0;
  const lines = checked.map(({ path, file: f, refusal, aside }): PlanLine => {
    if (aside) return { path, category: aside, action: "skipped" };
    if (!f) return { path, action: "refused", refusal: refusal! };
    const { category } = f;
    const at = isStale(f) ? undefined : present.get(f.sha256)?.find((p) => !replaced.has(p));
    if (at) return { path, category, action: "unchanged", stored_as: at };
    const twin = isStale(f) ? undefined : sentAs.get(f.sha256);
    if (twin !== undefined) return { path, category, action: "unchanged", same_as: twin };
    const added = f.size - (freed.get(f.rel) ?? 0);
    const full = indexFull ?? room(planned + added);
    if (full) return { path, category, action: "refused", refusal: userError(full.code, full.params) };
    planned += added;
    sendBytes += f.size;
    sentAs.set(f.sha256, path);
    return { path, category, action: "send" };
  });
  return { lines, sendBytes };
}
