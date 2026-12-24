import * as z from "zod/v4";
import { startSeriesJob } from "@/lib/generation";
import { errorText } from "@/lib/i18n/user-error";
import { activeJob, costForJob } from "@/lib/jobs";
import { sheetOf } from "@/lib/method/exercises";
import { seriesPrepPath } from "@/lib/method/series-prep";
import { log } from "@/lib/metrics";
import { redactMessage } from "@/lib/observability";
import { courseLabel } from "../courses";
import { confirmationTokenArg, courseArg, courseRef, courseRefOf, declinedSchema, declinedSummary, quoteSchema, quoteSummary, sheetArg } from "../schemas";
import { codeForStatus, defineTool, paidCall, pendingResult, SPENDING_HINTS, ToolError } from "../tool";
import { methodToolError, requireMethodTool } from "./method-errors";

const output = z.object({
  status: z.enum(["confirmation_required", "declined", "started", "already_running"]),
  course: courseRef,
  confirmation: quoteSchema.nullable(),
  declined: declinedSchema.nullable().describe("When status is declined: why, and the cost that was announced."),
  job: z.object({ job_id: z.number(), track_with: z.string() }).nullable(),
  file: z.string().nullable().describe("Where the preparation note goes in the course notes, to pull with get_course_file once the job is done; when the student edited theirs, the job's last step names the file written beside it."),
});

export default defineTool({
  name: "prepare_series",
  title: "Prepare an exercise sheet",
  description:
    "Writes the preparation note of an exercise sheet stored on Cortex, before the student starts it: for each exercise the course sections to " +
    "review, the expected method without any result, the classic traps and a suggested diagram, plus what changed since last year's version. " +
    "The official solution, when uploaded, guides the method but never appears in the note. The note lands in the course notes " +
    "(series/SHEET-preparation.md, beside it when the student edited theirs). " + paidCall("generation") +
    " After confirmation, it runs in the background (a few minutes); get_job_status follows it. Part of the method (Pro plan or lifetime access).",
  kind: "write",
  annotations: SPENDING_HINTS,
  userSummary: "prepareSeries",
  spends: true,
  input: z.object({ course: courseArg, sheet: sheetArg, confirmation_token: confirmationTokenArg }),
  output,
  async run(args, ctx) {
    await requireMethodTool(ctx.principal.userId);
    return ctx.inCourse(args.course, async (c) => {
      const base = { course: courseRefOf(c), confirmation: null, declined: null, job: null, file: null };
      const track = (jobId: number) => ({ job_id: jobId, track_with: `get_job_status with course="${c.id}" and job_id=${jobId}` });
      const ex = await sheetOf(args.sheet).catch((e) => { throw methodToolError(e); });
      const file = seriesPrepPath(ex.sheet);
      const running = await activeJob("series");
      if (running) return { ...base, status: "already_running" as const, job: track(running.id) };
      const target = JSON.stringify({ sheetId: ex.sheet.id });
      const decision = await ctx.confirm(
        { bucket: "gen", kind: "series", costCenti: costForJob("series", target), summary: `Prepare exercise sheet #${ex.sheet.id} (${ex.exercises.length} exercises): course sections, method without results, traps.`,
          about: { course: courseLabel(c), sheet: ex.sheet.title, exercises: ex.exercises.length } },
        { course: c.id, sheet: ex.sheet.id },
        args.confirmation_token,
      );
      const pending = pendingResult(decision, { ...base, file });
      if (pending) return pending;
      const started = await startSeriesJob(target);
      if (!started.ok) {
        if (started.status === 500) {
          log("error", "mcp.worker_start_failed", { message: redactMessage(started.error) });
          throw new ToolError("internal", "Starting the sheet preparation failed on the server. It may have been queued: check with get_job_status (without job_id) before trying again.", undefined, started.code);
        }
        throw new ToolError(codeForStatus(started.status), `${errorText("en", started)} Nothing was charged.`, undefined, started.code);
      }
      return { ...base, file, status: started.existing ? "already_running" as const : "started" as const, job: track(started.jobId) };
    });
  },
  summarize: (o) => {
    if (o.status === "confirmation_required" && o.confirmation) return quoteSummary(o.confirmation);
    if (o.status === "declined" && o.declined) return declinedSummary(o.declined);
    if (o.job) return `${o.status === "started" ? "Sheet preparation started" : "A sheet preparation is already running"} (job ${o.job.job_id}). Track it with get_job_status (course="${o.course.id}", job_id=${o.job.job_id}); the note is then in the course notes.`;
    return "Sheet preparation.";
  },
});
