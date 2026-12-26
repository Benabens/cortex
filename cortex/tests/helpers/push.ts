/**
 * Client de test de /api/push/ : appelle les vraies routes, avec un vrai jeton, comme la commande
 * `cortex push` (docs/PUSH.md). Le test pose son environnement avant le premier import.
 */
import crypto from "node:crypto";

export const ORIGIN = "https://cortex.test";
export const sha = (b: Buffer | string) => crypto.createHash("sha256").update(b).digest("hex");

export type PlanFile = { path: string; size: number; sha256: string; category?: string; only_if?: string };
export type PlanLine = { path: string; category?: string; action: "send" | "unchanged" | "refused" | "skipped"; error?: string; message?: string; stored_as?: string; same_as?: string };
export type Plan = { files: PlanLine[]; send: number; unchanged: number; refused: number; skipped: number; send_bytes: number; indexing_pending: boolean };
export type UploadState = {
  id: string | null; status: "receiving" | "storing" | "stored"; part_bytes: number; parts: number; received: number; missing: string;
  expires_at: string | null; stored: { path: string; replaced: boolean; duplicate: boolean } | null;
};
export type Reply<T> = { status: number; body: T & { error?: string; message?: string }; headers: Headers };

export const fact = (path: string, data: Buffer, category?: string): PlanFile => ({ path, size: data.length, sha256: sha(data), ...(category ? { category } : {}) });

export async function tokenOf(user: string): Promise<{ id: string; token: string }> {
  const { createPushToken } = await import("../../lib/push/tokens");
  return createPushToken(user, "test");
}

async function reply<T>(res: Response): Promise<Reply<T>> {
  return { status: res.status, body: await res.json(), headers: res.headers };
}

export function pushClient(token: string, locale = "fr") {
  const req = (method: string, url: string, body?: unknown) => new Request(`${ORIGIN}${url}`, {
    method, headers: { authorization: `Bearer ${token}`, "accept-language": locale, ...(Buffer.isBuffer(body) ? { "content-type": "application/octet-stream" } : { "content-type": "application/json" }) },
    ...(body === undefined ? {} : { body: Buffer.isBuffer(body) ? new Uint8Array(body) : typeof body === "string" ? body : JSON.stringify(body) }),
  });
  const p = <T,>(params: T) => ({ params: Promise.resolve(params) });
  const client = {
    async plan(course: string, files: unknown) {
      const { POST } = await import("../../app/api/push/courses/[course]/plan/route");
      return reply<Plan>(await POST(req("POST", `/api/push/courses/${course}/plan`, { files }), p({ course })));
    },
    async open(course: string, file: unknown) {
      const { POST } = await import("../../app/api/push/courses/[course]/uploads/route");
      return reply<UploadState>(await POST(req("POST", `/api/push/courses/${course}/uploads`, file), p({ course })));
    },
    async state(id: string | null) {
      const { GET } = await import("../../app/api/push/uploads/[id]/route");
      return reply<UploadState>(await GET(req("GET", `/api/push/uploads/${id}`), p({ id: String(id) })));
    },
    async part(id: string | null, part: number | string, bytes: Buffer) {
      const { PUT } = await import("../../app/api/push/uploads/[id]/parts/[part]/route");
      return reply<UploadState>(await PUT(req("PUT", `/api/push/uploads/${id}/parts/${part}`, bytes), p({ id: String(id), part: String(part) })));
    },
    async finish(course: string) {
      const { POST } = await import("../../app/api/push/courses/[course]/finish/route");
      return reply<{ indexing: "started" | "running" | "up_to_date" | "not_started"; prepared: boolean }>(await POST(req("POST", `/api/push/courses/${course}/finish`), p({ course })));
    },
    async indexing(course: string) {
      const { GET } = await import("../../app/api/push/courses/[course]/indexing/route");
      return reply<{ indexing: "running" | "waiting" | "failed" | "up_to_date"; prepared: boolean }>(await GET(req("GET", `/api/push/courses/${course}/indexing`), p({ course })));
    },
    /** Envoie un fichier entier, morceau après morceau (aucun si le contenu était déjà là) ; rend la dernière réponse. */
    async send(course: string, file: PlanFile, data: Buffer) {
      const opened = await client.open(course, file);
      let last: Reply<UploadState> = opened;
      if (opened.status >= 300 || opened.body.status === "stored") return last;
      for (let i = 0; i < opened.body.parts; i++) {
        last = await client.part(opened.body.id, i, data.subarray(i * opened.body.part_bytes, (i + 1) * opened.body.part_bytes));
        if (last.status >= 300) return last;
      }
      return last;
    },
  };
  return client;
}
