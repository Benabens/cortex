import * as z from "zod/v4";
import { getProfile, profileSummary, PROVENANCES } from "@/lib/method/profile";
import { defineTool, READ_ONLY_HINTS } from "../tool";

const output = z.object({
  fields: z.array(z.object({
    key: z.string(),
    value: z.union([z.string(), z.number(), z.boolean()]),
    provenance: z.enum(PROVENANCES).describe("declared = said by the student; deduced = inferred by an assistant, not certain; confirmed = inferred then confirmed."),
    at: z.string(),
  })),
  summary: z.string(),
  updated_at: z.string().nullable(),
});

export default defineTool({
  name: "get_student_profile",
  title: "Read the student profile",
  description:
    "Returns what Cortex knows about the student: studies and semester dates (student.*), each course (courses.COURSE.*: teacher, schedule, " +
    "sources, exam date, format and rules), way of working (work.*) and set-up (tech.*). Each field carries its provenance and its date; a " +
    "'deduced' field is not certain until the student confirms it. Free, read-only.",
  kind: "read",
  annotations: READ_ONLY_HINTS,
  userSummary: "getStudentProfile",
  input: z.object({}),
  output,
  async run(_args, ctx) {
    const p = await getProfile(ctx.principal.userId);
    return {
      fields: Object.entries(p.fields).sort(([a], [b]) => a.localeCompare(b)).map(([key, f]) => ({ key, ...f })),
      summary: profileSummary(p),
      updated_at: p.updated_at,
    };
  },
  summarize: (o) => o.fields.length ? `Student profile: ${o.fields.length} field(s).` : "The student profile is empty.",
});
