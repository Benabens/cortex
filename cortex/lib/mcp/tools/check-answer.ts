import * as z from "zod/v4";
import { creditCost } from "@/lib/billing/credits";
import { AssistRefused } from "@/lib/billing/reserve";
import { CheckAlreadyRunning, startCheckJob } from "@/lib/check-job";
import { FIELD_LIMITS } from "@/lib/field-limits";
import { errorText } from "@/lib/i18n/user-error";
import { activeAssistantJob, ReservationRefused } from "@/lib/jobs";
import { log } from "@/lib/metrics";
import { redactMessage } from "@/lib/observability";
import { getExercise } from "@/lib/method/exercises";
import { courseLabel } from "../courses";
import { confirmationTokenArg, courseArg, courseRef, courseRefOf, declinedSchema, declinedSummary, exerciseArg, generationStatus, quoteSchema, quoteSummary, sheetArg } from "../schemas";
import { codeForStatus, defineTool, pendingResult, SPENDING_HINTS, ToolError, paidCall } from "../tool";
import { methodToolError, requireMethodTool } from "./method-errors";

const output = z.object({
  status: generationStatus,
  course: courseRef,
  confirmation: quoteSchema.nullable(),
  declined: declinedSchema.nullable().describe("When status is declined: why, and the cost that was announced."),
  result: z.object({
    verdict: z.enum(["correct", "partial", "wrong"]),
    score: z.object({ earned: z.number(), total: z.number() }),
    feedback: z.string(),
    criteria: z.array(z.object({
      label: z.string(), points: z.number(), achieved: z.boolean(), essential: z.boolean(), justification: z.string(),
    })).describe("Grading rubric applied criterion by criterion."),
    correct_solution: z.string(),
  }).nullable().describe("Always null since the grading runs in the background: get_job_status returns it."),
  // Champ RACINE (seule la racine des schémas publiés tolère un champ ajouté, docs/MCP.md).
  job: z.object({
    job_id: z.number(),
    estimated_minutes: z.string(),
    track_with: z.string(),
  }).nullable().optional().describe("When status is started: the background job that grades the answer."),
});

/** Une correction déjà en cours n'est pas celle-ci : on le dit, sans devis ni débit. */
function busy(jobId: number, courseId: string): ToolError {
  return new ToolError("conflict",
    `Another answer is already being graded in this course (job ${jobId}). Read that grading with get_job_status (course="${courseId}", job_id=${jobId}), then call check_answer again. Nothing was charged.`);
}

export default defineTool({
  name: "check_answer",
  title: "Grade my answer",
  description:
    "Grades the student's answer to an exam question the way the course's examiner would: verdict, rubric criterion by criterion, score, feedback and a correct solution. " +
    "Input: the exact question and the student's answer; or, for an exercise of a sheet stored on Cortex, sheet and exercise instead of the " +
    "question (part of the method, with the Pro plan or lifetime access): the grading then uses the official solution, keeps it out of the result until reveal_solution, records the " +
    "attempt and returns a line for the error log. " +
    paidCall("assistance") +
    " After confirmation, the grading runs in the background (usually under 2 minutes): read it with get_job_status and the returned job_id.",
  kind: "generate",
  annotations: SPENDING_HINTS,
  userSummary: "checkAnswer",
  input: z.object({
    course: courseArg,
    // trim() AVANT min(1) : une réponse faite d'espaces était acceptée, corrigée sans réponse et débitée.
    statement: z.string().trim().min(1).max(FIELD_LIMITS.statement).optional().describe("The exact question / exercise statement; omitted when sheet and exercise are given."),
    answer: z.string().trim().min(1).max(FIELD_LIMITS.answer).describe("The student's answer, as written."),
    sheet: sheetArg.optional(),
    exercise: exerciseArg.optional(),
    confirmation_token: confirmationTokenArg,
  }),
  output,
  async run(args, ctx) {
    if (!args.sheet !== (args.exercise === undefined)) throw new ToolError("invalid_input", "sheet and exercise go together.");
    if (!args.sheet && !args.statement) throw new ToolError("invalid_input", "statement is required (or sheet and exercise).");
    if (args.sheet) await requireMethodTool(ctx.principal.userId);
    return ctx.inCourse(args.course, async (c) => {
      const base = { course: courseRefOf(c), confirmation: null, declined: null, result: null, job: null };
      // Exercice d'une feuille (tuteur, B15) : l'énoncé est celui de Cortex, le corrigé reste côté serveur.
      const ex = args.sheet ? await getExercise(args.sheet, args.exercise!).catch((e) => { throw methodToolError(e); }) : null;
      const statement = ex ? ex.statement : args.statement!.trim();
      const answer = args.answer.trim();
      // Une correction d'assistant à la fois par cours (celles de l'app à côté) : refusée AVANT le
      // devis (on ne fait pas confirmer l'impossible).
      const running = await activeAssistantJob("check");
      if (running) throw busy(running.id, c.id);
      const decision = await ctx.confirm(
        { bucket: "assist", kind: "check", costCenti: creditCost("assist"), summary: ex ? `Grade an answer to exercise ${ex.n} of sheet #${ex.sheet.id} against its official solution.` : `Grade an answer using ${courseLabel(c)}’s rubric.`,
          about: ex ? { course: courseLabel(c), sheet: ex.sheet.title, exercise: ex.n } : { course: courseLabel(c) } },
        ex ? { course: c.id, sheet: ex.sheet.id, exercise: ex.n, answer } : { course: c.id, statement, answer },
        args.confirmation_token,
      );
      const pending = pendingResult(decision, base);
      if (pending) return pending;
      // En job (lib/check-job) : opus et un délai de 200 s dans la requête faisaient couper le
      // client (56 s mesurées en prod le 22/11). La réservation est faite ici : un refus revient tout de suite.
      let started: { jobId: number };
      try {
        started = await startCheckJob({ statement, answer, ...(ex ? { exercise: { sheetId: ex.sheet.id, n: ex.n } } : {}) });
      } catch (e) {
        if (e instanceof CheckAlreadyRunning) throw busy(e.jobId, c.id);
        if (e instanceof AssistRefused || e instanceof ReservationRefused) throw new ToolError(codeForStatus(e.status), `${errorText("en", e)} Nothing was charged.`, undefined, e.code);
        log("error", "mcp.check_start_failed", { message: redactMessage(e instanceof Error ? e.message : String(e)) });
        // Réservé et peut-être en file : relancer sans regarder débiterait deux fois.
        throw new ToolError("internal", "Starting the grading failed on the server. It may have been queued: check with get_job_status (without job_id) before trying again.");
      }
      return {
        ...base,
        status: "started" as const,
        job: { job_id: started.jobId, estimated_minutes: "1-2", track_with: `get_job_status with course="${c.id}" and job_id=${started.jobId}` },
      };
    });
  },
  summarize: (o) => {
    if (o.status === "confirmation_required" && o.confirmation) return quoteSummary(o.confirmation);
    if (o.status === "declined" && o.declined) return declinedSummary(o.declined);
    if (o.job) return `The answer is being graded (job ${o.job.job_id}, usually under 2 min). Read the result with get_job_status (course="${o.course.id}", job_id=${o.job.job_id}), checking every 30 seconds or so.`;
    return o.result ? `Grading result: ${o.result.verdict}, ${o.result.score.earned}/${o.result.score.total}.` : "Grading.";
  },
});
