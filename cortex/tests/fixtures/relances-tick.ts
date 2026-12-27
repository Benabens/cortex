/**
 * Processus enfant de tests/relances-send-cases : un passage de la tâche d'envoi sur la base de
 * l'environnement hérité, au top départ `startAt`, avec un faux transport qui ajoute chaque mail à
 * la boîte `out` (une ligne JSON). Deux enfants lancés ensemble = deux vrais processus.
 */
import fs from "node:fs";

async function main() {
  const [out, startAt, now] = process.argv.slice(2);
  const wait = Number(startAt) - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  process.env.CORTEX_OWNER_USER_ID = "owner";
  const { relancesTick } = await import("../../lib/relances/send");
  await relancesTick({
    now: Number(now),
    transport: async (m) => { fs.appendFileSync(out, JSON.stringify({ to: m.to, key: m.idempotencyKey }) + "\n"); return { ok: true, id: "re_child" }; },
  });
  if (process.env.DB_DRIVER === "postgres") {
    const { closePostgres } = await import("../../db/driver-postgres");
    await closePostgres();
  }
}
void main().catch((e) => { console.error(e); process.exit(1); });
