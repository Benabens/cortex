/**
 * Processus enfant de tests/relances-store-cases : réclame l'envoi `key` sur la base de
 * l'environnement hérité (DB_DRIVER, DATABASE_URL, CORTEX_DATA_DIR), au top départ `startAt`,
 * et imprime le résultat en JSON. Deux enfants lancés ensemble = deux vrais processus.
 */
export {};

async function main() {
const [key, startAt] = process.argv.slice(2);
const wait = Number(startAt) - Date.now();
if (wait > 0) await new Promise((r) => setTimeout(r, wait));
const { claimSend } = await import("../../lib/relances/store");
const r = await claimSend({ key, userId: "u-claim", rule: "premier_cours" });
process.stdout.write(JSON.stringify({ state: r.state }) + "\n");
if (process.env.DB_DRIVER === "postgres") {
  const { closePostgres } = await import("../../db/driver-postgres");
  await closePostgres();
}
}
void main().catch((e) => { console.error(e); process.exit(1); });
