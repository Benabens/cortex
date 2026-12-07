import * as z from "zod/v4";
import { CHUNK_MAX_CHARS, CHUNKED_MAX_BYTES, putChunk } from "@/lib/method/upload";
import { defineTool } from "../tool";
import { uploadToolError } from "./request-upload";

const output = z.object({
  status: z.enum(["part_received", "stored"]),
  received: z.number(),
  parts: z.number(),
  // Objet ouvert : un champ ajouté plus tard ne casse pas un client qui a gardé la liste en cache.
  stored: z.object({ file: z.string(), folder: z.string(), bytes: z.number(), indexing: z.string() }).loose().nullable(),
});

export default defineTool({
  name: "send_upload_chunk",
  title: "Send a file in base64 parts",
  description:
    "Fallback of request_upload when the assistant can neither run a shell nor drive a browser, for small files only " +
    `(${CHUNKED_MAX_BYTES / 1024} KB at most, one or two pages): send the file base64-encoded in parts of at most ${CHUNK_MAX_CHARS} characters, ` +
    "with the upload_url returned by request_upload, the part index (0-based) and the total number of parts. Parts may arrive in any order and can be resent; " +
    "when the last missing part arrives, the file is stored and indexed like any upload. Free; counts toward the storage quota.",
  kind: "write",
  // Ajout pur, comme request_upload ; renvoyer un morceau le remplace sans effet de plus.
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  userSummary: "sendUploadChunk",
  input: z.object({
    upload_url: z.string().min(10).max(400).describe("The upload_url returned by request_upload."),
    part: z.number().int().min(0).describe("Index of this part, from 0."),
    parts: z.number().int().min(1).describe("Total number of parts of the file."),
    data_base64: z.string().min(1).max(CHUNK_MAX_CHARS + 2000).describe("This part of the file, standard base64."),
  }),
  output,
  async run(args, ctx) {
    const r = await putChunk(ctx.principal.userId, args.upload_url, args.part, args.parts, args.data_base64).catch(uploadToolError);
    return {
      status: r.receipt ? "stored" as const : "part_received" as const,
      received: r.received,
      parts: r.parts,
      stored: r.receipt ? { file: r.receipt.name, folder: r.receipt.folder, bytes: r.receipt.bytes, indexing: r.receipt.indexing } : null,
    };
  },
  summarize: (o) => o.stored
    ? `File stored: ${o.stored.folder}/${o.stored.file} (${Math.max(1, Math.round(o.stored.bytes / 1024))} KB).`
    : `Part received (${o.received}/${o.parts}). Send the missing parts.`,
});
