// i18n-allow-file: banc des E2E des relances, jamais servi hors test
import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { authRun } from "@/db/auth-store";
import { adminWriteGate } from "@/lib/admin/guard";
import { planAll } from "@/lib/relances/planning";
import { readPrefsOf } from "@/lib/relances/store";
import { relancesTick, type OutgoingMail, type Transport } from "@/lib/relances/send";
import { readJson, withBodyLimit } from "@/lib/upload-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Banc des E2E des relances (e2e/relances.spec.ts). 404 hors banc (E2E_TEST_RUN=1 et
 * E2E_TEST_AUTH=1, que boot-guards réserve au local), propriétaire seulement, même origine.
 *  - `student` : un étudiant neuf (inscrit maintenant), comme un vrai compte Google ;
 *  - `tick` : LE passage d'envoi de la prod (relancesTick), à l'heure prévue du mail de cet étudiant,
 *    avec un FAUX transport qui garde le mail en mémoire : rien ne quitte la machine ;
 *  - `prefs` : ses préférences (désinscription vérifiée).
 */
type Outbox = OutgoingMail[];
const g = globalThis as { __cortexE2eRelancesOutbox?: Outbox };
const outbox = (): Outbox => (g.__cortexE2eRelancesOutbox ??= []);

const fakeTransport: Transport = async (m) => {
  outbox().push(m);
  return { ok: true, id: `e2e-${randomUUID()}` };
};

export const POST = withBodyLimit(async function POST(req: Request) {
  if (process.env.E2E_TEST_RUN !== "1" || process.env.E2E_TEST_AUTH !== "1") return new NextResponse("Not found", { status: 404 });
  const gate = await adminWriteGate(req);
  if ("denied" in gate) return gate.denied;
  const body = (await readJson(req, {})) as { action?: string; userId?: string };

  if (body.action === "student") {
    const id = randomUUID();
    const tag = id.slice(0, 6);
    const name = `Relance E2E ${tag}`;
    const email = `relance-${tag}@etudiant.example`;
    await authRun(`INSERT INTO users (id, email, name, created_at, signup_method, locale) VALUES (?, ?, ?, ?, 'google', 'fr')`, id, email, name, new Date().toISOString());
    return NextResponse.json({ id, name, email });
  }

  const userId = typeof body.userId === "string" ? body.userId : "";
  if (!userId) return new NextResponse("userId manquant", { status: 400 });

  if (body.action === "tick") {
    const { decisions } = await planAll({ now: Date.now(), horizonDays: 7 });
    const mine = decisions.filter((d) => d.studentId === userId && d.status !== "envoye").sort((a, b) => a.at - b.at)[0];
    if (!mine) return new NextResponse("rien de prévu pour cet étudiant", { status: 409 });
    const before = outbox().length;
    const report = await relancesTick({ now: Math.max(Date.now(), mine.at + 60_000), env: { ...process.env, RELANCES_ENABLED: "1" }, transport: fakeTransport });
    const mails = outbox().slice(before).map((m) => ({
      to: m.to, subject: m.subject,
      listUnsubscribe: m.headers["List-Unsubscribe"] ?? null,
      listUnsubscribePost: m.headers["List-Unsubscribe-Post"] ?? null,
      unsubscribePage: /href="([^"]*\/desinscription\?t=[^"]+)"/.exec(m.html)?.[1]?.replaceAll("&amp;", "&") ?? null,
    }));
    return NextResponse.json({ report, rule: mine.rule, mails });
  }

  if (body.action === "prefs") return NextResponse.json({ prefs: await readPrefsOf(userId) });
  return new NextResponse("action inconnue", { status: 400 });
});
