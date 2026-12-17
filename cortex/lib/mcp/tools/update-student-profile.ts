import * as z from "zod/v4";
import { COURSE_KEYS, COURSE_STATUS_LIST, MAX_CHANGES, PROFILE_KEYS, PROVENANCES, updateProfile } from "@/lib/method/profile";
import { defineTool } from "../tool";
import { methodToolError, requireMethodTool } from "./method-errors";

const output = z.object({
  changed: z.array(z.string()),
  kept: z.array(z.string()).describe("Fields NOT changed: they were declared or confirmed, and the change was only deduced; or tech.onboarding_steps_done while `missing` is not empty."),
  rejected: z.array(z.object({ key: z.string(), reason: z.string() })).describe("Changes NOT applied because they are invalid (unknown key, value not allowed…), each with what to correct. The valid changes of the same call are applied."),
  fields: z.number(),
  missing: z.array(z.string()).describe("Set when this call marks tech.onboarding_steps_done true while essential keys are still unknown (semester dates, credits and exam weight per course, hint level, night task…): the onboarding is then NOT marked done. Empty otherwise."),
});

export default defineTool({
  name: "update_student_profile",
  title: "Update the student profile",
  description:
    "Records fields of the student profile, a few at a time. Each change gives the field key, its value (null deletes it) and its provenance: " +
    "declared (said by the student), deduced (inferred, e.g. from a timetable; not certain) or confirmed (inferred, then confirmed by the student). " +
    "A deduction never overwrites a declared or confirmed value: those fields come back in kept. The valid changes are applied; each invalid " +
    `one comes back in rejected with its reason. Up to ${MAX_CHANGES} changes per call. Keys: ` +
    Object.entries(PROFILE_KEYS).map(([s, k]) => `${s}.{${k.join(",")}}`).join(" ") +
    ` courses.COURSE.{${COURSE_KEYS.join(",")}} where COURSE is a short lowercase id of the course (letters, digits, dashes); ` +
    `courses.COURSE.status is ${COURSE_STATUS_LIST} (audit: followed without exam; completed: the exam is behind, with its final_grade); ` +
    "courses.COURSE.cortex_course links the course to a Cortex course: give its id or its code (list_courses), it is stored as the id; " +
    "unknown when the Cortex course does not exist yet. Once linked, courses.COURSE.exam.date (YYYY-MM-DD) and exam.format are stored on the " +
    "Cortex course itself, the single source the app and update_course also change: the profile shows the course's values. " +
    "Without a declared format, a free-text exam.format becomes the format generate_mock_exam follows. Free of credits; part of the Pro plan.",
  kind: "write",
  // Remplace ou efface des champs de la fiche : destructif au sens MCP, rejouable à l'identique.
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  userSummary: "updateStudentProfile",
  input: z.object({
    changes: z.array(z.object({
      key: z.string().min(3).max(80).describe("student.KEY, work.KEY, tech.KEY or courses.COURSE.FIELD (see the tool description)."),
      value: z.union([z.string().max(600), z.number(), z.boolean(), z.null()])
        .describe(`The value; null deletes the field. courses.COURSE.status: ${COURSE_STATUS_LIST}.`),
      provenance: z.enum(PROVENANCES),
    })).min(1).max(MAX_CHANGES).describe(`Up to ${MAX_CHANGES} changes per call.`),
  }),
  output,
  async run(args, ctx) {
    await requireMethodTool(ctx.principal.userId);
    try {
      const r = await updateProfile(ctx.principal.userId, args.changes);
      return { changed: r.changed, kept: r.kept, rejected: r.rejected, fields: Object.keys(r.profile.fields).length, missing: r.missing };
    } catch (e) {
      throw methodToolError(e);
    }
  },
  summarize: (o) => {
    const kept = o.kept.filter((k) => !(o.missing.length && k === "tech.onboarding_steps_done"));
    return `Profile updated: ${o.changed.length} field(s) changed${kept.length ? `, ${kept.length} kept (confirmed or declared values are not overwritten by a deduction: ask the student)` : ""}.` +
      (o.rejected.length ? ` ${o.rejected.length} change(s) rejected, nothing written for them: ${o.rejected.map((r) => r.reason).join(" ")}` : "") +
      (o.missing.length ? ` The install is not finished: tech.onboarding_steps_done was not recorded, because these are still missing: ${o.missing.join(", ")}. Do not tell the student the install is done. Ask for them now, one or two at a time; record "unknown" for any the student does not know. Then set tech.onboarding_steps_done to true again.` : "");
  },
});
