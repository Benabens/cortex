// i18n-allow-file: console interne du seul propriétaire (404 pour tout autre compte), en français
/**
 * CONSOLE ADMIN — requêtes d'exemple de la page « Données » : des questions courantes, écrites dans
 * un SQL qui tourne tel quel en SQLite (local) et en Postgres (prod). Les dates de la base sont du
 * texte « AAAA-MM-JJ HH:MM:SS » en UTC : on compare des chaînes, la borne est calculée ici.
 */

export type SqlPreset = { id: string; title: string; sql: string };

const day = (t: number) => new Date(t).toISOString().slice(0, 10);

export function sqlPresets(now: number): SqlPreset[] {
  const d30 = day(now - 30 * 86_400_000);
  const d14 = day(now - 14 * 86_400_000);
  return [
    {
      id: "inscriptions",
      title: "Inscriptions par jour, 30 derniers jours",
      sql: `SELECT substr(created_at, 1, 10) AS jour, count(*) AS inscriptions\nFROM users\nWHERE created_at >= '${d30}'\nGROUP BY 1\nORDER BY 1 DESC`,
    },
    {
      id: "cout-modele",
      title: "Coût du modèle par modèle et site d'appel, 30 jours",
      sql: `SELECT model, call_site, count(*) AS appels, round(CAST(sum(cost_usd) AS numeric), 2) AS cout_usd\nFROM llm_usage\nWHERE created_at >= '${d30}'\nGROUP BY model, call_site\nORDER BY cout_usd DESC`,
    },
    {
      id: "comptes-couteux",
      title: "Comptes qui coûtent le plus en modèle, 30 jours",
      sql: `SELECT u.email, count(*) AS appels, round(CAST(sum(l.cost_usd) AS numeric), 2) AS cout_usd\nFROM llm_usage l\nJOIN users u ON u.id = l.user_id\nWHERE l.created_at >= '${d30}'\nGROUP BY u.email\nORDER BY cout_usd DESC\nLIMIT 20`,
    },
    {
      id: "generations",
      title: "Générations par jour et par type, 14 jours",
      sql: `SELECT day AS jour, kind AS type, count(*) AS generations\nFROM gen_events\nWHERE day >= '${d14}'\nGROUP BY day, kind\nORDER BY day DESC, generations DESC`,
    },
    {
      id: "encaissements",
      title: "Encaissements par mois et devise",
      sql: `SELECT substr(paid_at, 1, 7) AS mois, currency AS devise, livemode AS reel, count(*) AS paiements,\n  sum(amount_cents) / 100.0 AS montant, sum(fee_cents) / 100.0 AS frais\nFROM stripe_payments\nGROUP BY 1, 2, 3\nORDER BY 1 DESC`,
    },
    {
      id: "abonnements",
      title: "Abonnements par plan et statut",
      sql: `SELECT plan, status AS statut, count(*) AS abonnements, sum(CASE WHEN cancel_at_period_end = 1 THEN 1 ELSE 0 END) AS resiliations_prevues\nFROM subscriptions\nGROUP BY plan, status\nORDER BY abonnements DESC`,
    },
    {
      id: "signalements",
      title: "Derniers signalements de questions",
      sql: `SELECT created_at, course AS cours, kind AS type, reason AS motif, status AS statut, comment AS commentaire\nFROM question_reports\nORDER BY created_at DESC\nLIMIT 50`,
    },
    {
      id: "journal",
      title: "Derniers gestes de la console",
      sql: `SELECT created_at, action, target_user_id AS compte, detail_json AS detail\nFROM admin_audit\nORDER BY id DESC\nLIMIT 50`,
    },
  ];
}

/** Les exemples du jour (bornes de date calculées maintenant). */
export const todaysPresets = (): SqlPreset[] => sqlPresets(Date.now());
