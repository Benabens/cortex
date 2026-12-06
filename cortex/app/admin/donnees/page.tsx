// i18n-allow-file: console interne du seul propriétaire (404 pour tout autre compte), en français
/**
 * CONSOLE ADMIN — Données : une requête SQL en lecture seule sur la base du produit, pour les
 * questions que les pages ne posent pas. Trois barrières (lib/admin/sql-guard, sql-run) : garde
 * lexical, transaction en lecture seule bornée à 5 s, plan de Postgres limité aux tables exposées.
 * Chaque requête est notée au journal d'audit ; le SQL tient dans l'URL pour être repris.
 */
import { SourceTip } from "@/components/admin/SourceTip";
import { adminTitle } from "@/lib/admin/nav";
import { requireAdminPage } from "@/lib/admin/page-gate";
import { first } from "@/lib/admin/period";
import { todaysPresets } from "@/lib/admin/sql-presets";
import { MAX_ROWS, readExposedSchema, TIMEOUT_MS } from "@/lib/admin/sql-run";
import { SqlConsole } from "./SqlConsole";

export const dynamic = "force-dynamic";
export const metadata = { title: adminTitle("/admin/donnees") };

type Params = Record<string, string | string[] | undefined>;

/** Au-delà, le SQL n'est plus repris de l'URL (une adresse partagée reste lisible). */
const URL_SQL_MAX = 2_000;

export default async function DataPage({ searchParams }: { searchParams: Promise<Params> }) {
  await requireAdminPage();
  const params = await searchParams;
  const presets = todaysPresets();
  const schema = await readExposedSchema().catch(() => null);
  const preset = presets.find((p) => p.id === first(params.exemple));
  const fromUrl = first(params.sql);
  const initial = preset?.sql ?? (fromUrl && fromUrl.length <= URL_SQL_MAX ? fromUrl : "");

  return (
    <div className="flex flex-col gap-6">
      <header>
        <h1 className="flex items-center gap-1.5 text-2xl font-semibold tracking-tight text-ink-1">
          Données
          <span className="relative inline-flex">
            <SourceTip
              label="Comment la console lit la base"
              text={`Lecture directe de la base du produit (Postgres en production), dans une transaction en lecture seule de ${TIMEOUT_MS / 1000} s au plus, ${MAX_ROWS} lignes au plus. Seules les tables listées à droite se lisent : jetons, secrets et état interne restent hors d'atteinte. Chaque requête est notée au journal d'audit.`}
            />
          </span>
        </h1>
        <p className="mt-1 text-[0.8rem] text-ink-3">
          SELECT ou WITH, une instruction. Dates en texte UTC « AAAA-MM-JJ HH:MM:SS ».
        </p>
      </header>
      <SqlConsole initial={initial} presets={presets} schema={schema} urlMax={URL_SQL_MAX} autorun={!!preset} />
    </div>
  );
}
