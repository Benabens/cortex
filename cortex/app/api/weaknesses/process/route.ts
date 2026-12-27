// i18n-allow-file: consignes envoyées au modèle (le texte destiné à l’étudiant vient de messages/*.json)
import { apiError } from "@/lib/i18n/api-error";
import { q } from "@/db/q";
import { useCourseOr404 } from "@/lib/req";
import { logLoopRoute } from "@/lib/req-log";
import { currentCourse } from "@/db/client";
import { courseLabel } from "@/lib/courses";
import { uploadsDir } from "@/lib/paths";
import { LlmError, completeText, extractJson, llmUserError } from "@/lib/llm";
import { isLlmModel } from "@/lib/llm/config";
import { getWeakness, updateWeaknessAnalysis } from "@/lib/weaknesses";
import path from "node:path";
import { storage } from "@/lib/storage";
import { NextRequest, NextResponse } from "next/server";
import { readJson, withBodyLimit } from "@/lib/upload-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 200;

type Analysis = { topic: string; concepts: string[]; explanation: string };

function buildPrompt(w: { topic: string; description: string | null; imageRel: string | null }): string {
  const lines: string[] = [
    `Tu aides un étudiant en ${courseLabel(currentCourse())} à structurer une faiblesse de révision.`,
  ];
  if (w.imageRel) {
    lines.push(
      `Lis le fichier (image ou PDF) situé à ${w.imageRel} avec l'outil Read. C'est soit un exercice d'examen qu'il a raté, soit un slide de cours qu'il ne maîtrise pas — déduis lequel.`
    );
  }
  const note = [w.topic && w.topic !== "(à analyser)" ? w.topic : "", w.description ?? ""].filter(Boolean).join(" — ");
  if (note) lines.push(`L'étudiant a écrit : « ${note} ».`);
  if (!w.imageRel && !note) lines.push(`(Aucun détail fourni : déduis une faiblesse plausible et générique du cours.)`);
  lines.push(
    ``,
    `Analyse sa faiblesse de compréhension. Réponds UNIQUEMENT avec un objet JSON valide, sans aucune prose autour, sans balises markdown, avec EXACTEMENT ces clés :`,
    `{"topic": string (sujet précis, max ~8 mots), "concepts": string[] (3 à 5 concepts précis du cours mal maîtrisés), "explanation": string (2 à 4 phrases denses : ce qu'il n'a pas compris et ce qu'il doit revoir)}`
  );
  return lines.join("\n");
}

export const POST = withBodyLimit(async function POST(req: NextRequest) {
  const t0 = Date.now();
  try {
    return await handlePOST(req);
  } finally {
    logLoopRoute(req, "weakness-process", t0);
  }
})

async function handlePOST(req: NextRequest) {
  const denied = useCourseOr404(req);
  if (denied) return denied;
  const { id, model } = await readJson(req, ({ id: null }));
  if (!id) return apiError(req, "id_missing", 400);
  // Le client ne choisit qu'un ALIAS de la liste blanche (le serveur décide de
  // l'id réel et de son prix) ; un id complet contournerait LLM_ALLOW_OPUS.
  if (model !== undefined && model !== null && model !== "" && !isLlmModel(model)) {
    return apiError(req, "llm_model_unknown", 400);
  }
  // Une analyse de point faible est un classement (mécanique) : jamais Opus, même demandé —
  // son prix d'aide ne couvre pas un appel Opus (lib/llm/config, classement des sites).
  const chosenModel = model === "haiku" ? "haiku" : "sonnet";

  const row = await q.get<{ topic: string; description: string | null; screenshot_path: string | null }>(
    "SELECT topic, description, screenshot_path FROM weaknesses WHERE id = ?",
    Number(id)
  );
  if (!row) return apiError(req, "weakness_not_found", 404);

  // Chemin image relatif au cwd (l'outil Read du provider CLI lit dans le projet).
  let imageRel: string | null = null;
  const image = row.screenshot_path ? path.join(uploadsDir(), path.basename(row.screenshot_path)) : null;
  if (image && (await storage().stat(image))) imageRel = `${path.relative(process.cwd(), uploadsDir())}/${path.basename(image)}`;

  try {
    // Réservation atomique (rafale, quota du jour, solde) DÉBITÉE juste avant
    // l'appel au modèle, APRÈS validation de la demande : le prix d'une aide, rendu seulement si
    // l'appel n'est pas parti ou si la réponse est inutilisable (lib/billing/reserve).
    const { assistCall } = await import("@/lib/billing/reserve");
    const { paidAid } = await import("@/lib/drain");
    // L'image doit être sur le disque pour l'outil Read (stockage objet : rapatriée).
    const text = await assistCall("weakness-process", paidAid("weakness-process", () => storage().withLocalDir(imageRel && image ? [image] : [], () => completeText({
      prompt: buildPrompt({ topic: row.topic, description: row.description, imageRel }),
      model: chosenModel,
      timeoutMs: 190_000,
    }))));
    const parsed = extractJson<Analysis>(text);
    if (!parsed?.topic || !Array.isArray(parsed.concepts)) {
      throw new Error("Réponse IA incomplète.");
    }
    const description = `${parsed.explanation}\n\nConcepts clés : ${parsed.concepts.join(" · ")}`;
    await updateWeaknessAnalysis(Number(id), parsed.topic, description);
    return NextResponse.json({ ok: true, weakness: await getWeakness(Number(id)) });
  } catch (e: unknown) {
    const { AssistRefused } = await import("@/lib/billing/reserve");
    if (e instanceof AssistRefused) return apiError(req, e, e.status);
    const err = e as LlmError;
    const status = err.code === "UNAVAILABLE" || err.code === "SPEND_CAP" || err.code === "QUOTA" || err.code === "CREDITS" ? 503 : 502;
    return apiError(req, llmUserError(e), status, { llmCode: err.code });
  }
}
