import * as z from "zod/v4";
import { CHUNK_MAX_CHARS, CHUNKED_MAX_BYTES, CHUNK_IDLE_S, UPLOAD_MAX_LIFETIME_S, putChunk, uploadState, type ChunkState } from "@/lib/method/upload";
import { ToolError, defineTool } from "../tool";
import { pushEnabled } from "@/lib/push/config";
import { uploadToolError } from "./request-upload";

const output = z.object({
  status: z.enum(["part_received", "stored", "pending"]).describe("pending: state only, nothing was sent in this call."),
  received: z.number(),
  parts: z.number().describe("0 when no part has arrived yet and parts was not given."),
  missing: z.string().describe("Parts still missing, as compact ranges (\"0-4,7,9-12\"); empty when all have arrived."),
  missing_count: z.number(),
  expires_at: z.string().describe("UTC timestamp until which the upload_url accepts parts (pushed back by each part)."),
  // Objet ouvert : un champ ajouté plus tard ne casse pas un client qui a gardé la liste en cache.
  stored: z.object({ file: z.string(), folder: z.string(), bytes: z.number(), indexing: z.string() }).loose().nullable(),
});

const MAX_MB = CHUNKED_MAX_BYTES / 1024 / 1024;

/** Où en est l'envoi, aux noms de la sortie de l'outil. */
const stateOut = (s: ChunkState) => ({ received: s.received, parts: s.parts, missing: s.missing, missing_count: s.missingCount, expires_at: s.expiresAt });

export default defineTool({
  name: "send_upload_chunk",
  title: "Send a file in base64 parts",
  get description() {
    return "Sends the file of a request_upload URL base64-encoded in parts, through tool calls, for an assistant whose environment cannot reach Cortex " +
    "over the network (no shell nor browser, or an outbound proxy or sandbox that blocks the Cortex domain). If your shell can reach upload_url, " +
    "curl (how_to.shell) is the normal way: far faster, since every character sent here is written out by the model. " +
    (pushEnabled() ? "For files on the student's own computer, the cortex push command comes before both: nothing goes through the model. " : "") +
    `Up to ${MAX_MB} MB, like any upload, in parts of at most ${CHUNK_MAX_CHARS} base64 characters: upload_url, part (0-based), parts (total), data_base64. ` +
    "Slice one base64 string anywhere, or encode each byte slice on its own: both work. Parts may arrive in any order and can be resent; " +
    "each answer says which parts are missing (missing, as ranges). Call with upload_url alone to get that state without sending data (resume after an interruption). " +
    `The URL stays valid ${CHUNK_IDLE_S / 3600} hours after the last part (${UPLOAD_MAX_LIFETIME_S / 3600} hours at most). ` +
    "Optional sha256 (hex SHA-256 of the whole file, once, e.g. with the first part): a file that does not match is refused and its parts are kept, so only the wrong parts need resending. " +
    "When the last missing part arrives, the file is stored and indexed like any upload. Free; counts toward the storage quota.";
  },
  kind: "write",
  // Ajout pur, comme request_upload ; renvoyer un morceau le remplace sans effet de plus.
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  userSummary: "sendUploadChunk",
  input: z.object({
    upload_url: z.string().min(10).max(400).describe("The upload_url returned by request_upload."),
    part: z.number().int().min(0).optional().describe("Index of this part, from 0. Omit (with data_base64) to get the state only."),
    parts: z.number().int().min(1).optional().describe("Total number of parts of the file (the same in every call)."),
    data_base64: z.string().min(1).max(CHUNK_MAX_CHARS + 2000).optional().describe(`This part of the file, standard base64, ${CHUNK_MAX_CHARS} characters at most.`),
    sha256: z.string().max(80).optional().describe("Optional: hex SHA-256 of the whole file, checked when it is assembled."),
  }),
  output,
  async run(args, ctx) {
    const userId = ctx.principal.userId;
    if (args.data_base64 === undefined) {
      if (args.part !== undefined) throw new ToolError("invalid_input", "part was given without data_base64: send the part's data, or only upload_url to get the state.");
      const s = await uploadState(userId, args.upload_url, args.parts).catch(uploadToolError);
      return { status: "pending" as const, ...stateOut(s), stored: null };
    }
    if (args.part === undefined || args.parts === undefined) throw new ToolError("invalid_input", "Give part and parts with data_base64.");
    const r = await putChunk(userId, args.upload_url, args.part, args.parts, args.data_base64, args.sha256).catch(uploadToolError);
    return {
      status: r.receipt ? "stored" as const : "part_received" as const,
      ...stateOut(r),
      stored: r.receipt ? { file: r.receipt.name, folder: r.receipt.folder, bytes: r.receipt.bytes, indexing: r.receipt.indexing } : null,
    };
  },
  summarize: (o) => o.stored
    ? `File stored: ${o.stored.folder}/${o.stored.file} (${Math.max(1, Math.round(o.stored.bytes / 1024))} KB).`
    : o.missing_count
      ? `${o.received}/${o.parts} parts received. Missing: ${o.missing}.`
      : o.parts ? `${o.received}/${o.parts} parts received.` : "No part received yet.",
});
