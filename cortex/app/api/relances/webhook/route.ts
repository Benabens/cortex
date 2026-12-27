import { resendWebhookEndpoint } from "@/lib/relances/webhook";
import { withBodyLimit } from "@/lib/upload-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Webhook Resend des relances (livré, rejeté, plainte) : signature vérifiée dans lib/relances/webhook. Public (proxy.ts). */
export const POST = withBodyLimit((req: Request) => resendWebhookEndpoint(req));
