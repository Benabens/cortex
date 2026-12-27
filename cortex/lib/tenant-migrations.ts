import { runWithCourse } from "@/db/client";
import { runWithUser } from "@/db/context";
import { authAll, pgDdlTx } from "@/db/auth-store";
import { dbDriverName } from "@/db/q";
import { catalogSql, ident, parseCatalog, tenantGaps } from "@/db/pg-ddl";
import { courseExists } from "@/lib/courses";
import { repairSearchIndex } from "@/lib/search";

type Tenant = { user_id: string; course: string; schema_name: string };
const PROBE_BATCH = 50;
/** Tenants dont l'index de recherche est à réparer (mêmes conditions que repairSearchIndex), par lots. */
async function tenantsToRepair(tenants: Tenant[]): Promise<Tenant[]> {
  const out: Tenant[] = [];
  for (let i = 0; i < tenants.length; i += PROBE_BATCH) {
    const batch = tenants.slice(i, i + PROBE_BATCH);
    try {
      const rows = await authAll<{ i: number }>(batch.map((t, n) => {
        const s = ident(t.schema_name);
        return `SELECT ${n} AS i WHERE EXISTS (SELECT 1 FROM ${s}.items WHERE text_norm IS NULL)
          OR (EXISTS (SELECT 1 FROM ${s}.items) AND NOT EXISTS (SELECT 1 FROM ${s}.vocab))`;
      }).join("\nUNION ALL\n"));
      out.push(...rows.map((r) => batch[Number(r.i)]));
    } catch {
      out.push(...batch); // sonde illisible : chaque tenant du lot est vérifié un par un
    }
  }
  return out;
}

/**
 * MIGRATIONS DE TOUS LES TENANTS CONNUS (prod-boot, étape B) : le schéma de chaque ligne du registre
 * public.tenants est rattrapé depuis db/tables.ts, puis l'index de recherche réparé (lib/search
 * repairSearchIndex). Les tenants neufs restent amorcés au premier accès. Postgres seulement ; le
 * cache des cours doit être chargé.
 *
 * Avec un volume, ce temps est une COUPURE du site. La version d'avant rejouait toute la DDL de chaque
 * tenant (180 allers-retours par tenant, mesure du 27/12/2026) ; ici le catalogue de tous les schémas
 * est lu en une requête et seuls les manques sont joués. L'état réel est lu à CHAQUE démarrage, sans
 * empreinte mémorisée : une base restaurée ou un tenant en retard ne peuvent pas passer pour à jour.
 */
export async function migrateTenants(log: (msg: string) => void = console.log): Promise<void> {
  if (dbDriverName() !== "postgres") return;
  // Le SELECT déclenche la création des tables du store auth (dont tenants).
  const rows = await authAll<Tenant>("SELECT user_id, course, schema_name FROM tenants ORDER BY user_id, course");
  if (!rows.length) {
    log("migrations : aucun tenant enregistré (base neuve) — bootstrap lazy au premier accès");
    return;
  }
  // Cours disparu (supprimé, ou registre resté après un échec de suppression) : on n'y touche
  // pas. Avant, normalizeCourse le remplaçait par cs-202 et la migration CRÉAIT un schéma cs-202
  // vide pour ce compte (et sa ligne de registre). scripts/diag-tenants.ts les liste.
  const tenants = rows.filter((t) => {
    if (courseExists(t.course)) return true;
    log(`ignoré : tenant ${t.user_id} × ${t.course} (cours inconnu : orphelin, cf. scripts/diag-tenants.ts)`);
    return false;
  });
  const catalog = parseCatalog(await authAll(catalogSql("IN (SELECT schema_name FROM tenants)")));
  let migrated = 0;
  for (const t of tenants) {
    const ddl = tenantGaps(t.schema_name, catalog.get(t.schema_name));
    if (!ddl.length) continue;
    await pgDdlTx(ddl, { schema: t.schema_name });
    migrated++;
    log(`migré : tenant ${t.user_id} × ${t.course} (${ddl.length} instruction(s))`);
  }
  log(`migrations : ${tenants.length} tenant(s), ${tenants.length - migrated} déjà à jour, ${migrated} rattrapé(s)`);
  // Garde-fou de l'index de recherche (tenant migré ou hydraté sans text_norm : recherche
  // et ancrage des générations vides). Réparation de données dérivées, jamais bloquante.
  for (const t of await tenantsToRepair(tenants)) {
    try {
      const repair = await runWithUser(t.user_id, () => runWithCourse(t.course, () => repairSearchIndex()));
      if (repair.textNorm || repair.vocab !== null) {
        log(`  ⚠ ${t.user_id} × ${t.course} : index de recherche réparé : ${repair.textNorm} passage(s) sans text_norm${repair.vocab !== null ? `, vocabulaire reconstruit (${repair.vocab} termes)` : ""}`);
      }
    } catch (e) {
      log(`  ⚠ ${t.user_id} × ${t.course} : index de recherche non vérifié : ${(e as Error).message}`);
    }
  }
}
