import * as z from "zod/v4";
import { compareWithPrevious } from "@/lib/method/previous";
import { courseArg, courseRef, courseRefOf } from "../schemas";
import { defineTool, READ_ONLY_HINTS } from "../tool";
import { methodToolError, requireMethodTool } from "./method-errors";

const source = z.object({ id: z.number(), title: z.string(), type: z.string(), year: z.number().nullable() });
const output = z.object({
  course: courseRef,
  item: source,
  previous: source.nullable().describe("The version it was compared with; null = no similar earlier document (verdict new)."),
  verdict: z.enum(["identical", "edited", "new"]),
  similarity: z.number().describe("0 to 1, word-trigram overlap of the two texts."),
  differences: z.array(z.object({
    kind: z.enum(["added", "removed", "changed"]),
    before: z.string().nullable(),
    after: z.string().nullable(),
    numbers: z.array(z.string()).describe("Numbers that changed in a changed line, as \"old → new\"."),
  })),
  differences_total: z.number(),
  truncated: z.boolean().describe("true: the documents are longer than the line-by-line comparison covers (first 2000 lines each)."),
  candidates_compared: z.number(),
});

export default defineTool({
  name: "compare_with_previous",
  title: "Compare a sheet with last year's version",
  description:
    "Compares a document of the course (an exercise sheet, a statement) with its version from a previous year, on the text Cortex extracted: " +
    "verdict identical / edited / new, similarity, and the list of differences line by line (changed numbers included). item and previous are a " +
    "document number or part of its title or file name; without previous, the closest statement of the same type from an earlier or unknown " +
    "year is taken. Statements only: solutions are never compared. Deterministic, no model involved. Free of credits, read-only; part of the method (Pro plan or lifetime access).",
  kind: "read",
  annotations: READ_ONLY_HINTS,
  userSummary: "compareWithPrevious",
  input: z.object({
    course: courseArg,
    item: z.string().min(1).max(200).describe("This year's document: its number (e.g. 12) or part of its title or file name."),
    previous: z.string().min(1).max(200).optional().describe("The earlier version, same forms; omitted: found automatically."),
  }),
  output,
  async run(args, ctx) {
    await requireMethodTool(ctx.principal.userId);
    return ctx.inCourse(args.course, async (c) => {
      try {
        return { course: courseRefOf(c), ...(await compareWithPrevious(args.item, args.previous)) };
      } catch (e) {
        throw methodToolError(e);
      }
    });
  },
  // Les titres viennent des fichiers de l'étudiant : ils restent dans le bloc de données.
  summarize: (o) => o.previous
    ? `Document #${o.item.id} vs #${o.previous.id}: ${o.verdict} (similarity ${o.similarity}), ${o.differences_total} difference(s)${o.differences_total > o.differences.length ? `, first ${o.differences.length} listed` : ""}${o.truncated ? "; long documents, first 2000 lines compared" : ""}.`
    : `Document #${o.item.id}: no similar earlier statement among ${o.candidates_compared} compared — new.`,
});
