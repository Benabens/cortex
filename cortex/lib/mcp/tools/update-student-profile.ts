import * as z from "zod/v4";
import { COURSE_KEYS, PROFILE_KEYS, PROVENANCES, patchProfile } from "@/lib/method/profile";
import { defineTool } from "../tool";
import { methodToolError, requireMethodTool } from "./method-errors";

const output = z.object({
  changed: z.array(z.string()),
  kept: z.array(z.string()).describe("Fields NOT changed: they were declared or confirmed, and the change was only deduced."),
  fields: z.number(),
});

export default defineTool({
  name: "update_student_profile",
  title: "Update the student profile",
  description:
    "Records fields of the student profile, a few at a time. Each change gives the field key, its value (null deletes it) and its provenance: " +
    "declared (said by the student), deduced (inferred, e.g. from a timetable; not certain) or confirmed (inferred, then confirmed by the student). " +
    "A deduction never overwrites a declared or confirmed value: those fields come back in kept. Keys: " +
    Object.entries(PROFILE_KEYS).map(([s, k]) => `${s}.{${k.join(",")}}`).join(" ") +
    ` courses.COURSE.{${COURSE_KEYS.join(",")}} where COURSE is a short lowercase id of the course (letters, digits, dashes); ` +
    "courses.COURSE.cortex_course holds the code or id of the matching Cortex course. Free of credits; part of the Pro plan.",
  kind: "write",
  // Remplace ou efface des champs de la fiche : destructif au sens MCP, rejouable à l'identique.
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  userSummary: "updateStudentProfile",
  input: z.object({
    changes: z.array(z.object({
      key: z.string().min(3).max(80),
      value: z.union([z.string().max(600), z.number(), z.boolean(), z.null()]),
      provenance: z.enum(PROVENANCES),
    })).min(1).max(40),
  }),
  output,
  async run(args, ctx) {
    await requireMethodTool(ctx.principal.userId);
    try {
      const r = await patchProfile(ctx.principal.userId, args.changes);
      return { changed: r.changed, kept: r.kept, fields: Object.keys(r.profile.fields).length };
    } catch (e) {
      throw methodToolError(e);
    }
  },
  summarize: (o) => `Profile updated: ${o.changed.length} field(s) changed${o.kept.length ? `, ${o.kept.length} kept (confirmed or declared values are not overwritten by a deduction: ask the student)` : ""}.`,
});
