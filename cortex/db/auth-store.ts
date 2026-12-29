import type Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import { dbDriverName, type SqlParam } from "./q";
import { toDollarParams, type ReadOnlyQuery } from "./driver-postgres";
import type { AuthPgQuery } from "./driver-postgres-auth";
import { DDL_LOCK_TIMEOUT, ident, retryDdl } from "./pg-ddl";
import { dataRoot } from "../lib/courses";
import { REDESIGN_LIVE_AT, REDESIGN_NOTICE_MARK_KEY } from "../lib/onboarding/redesign-notice-config";

/**
 * STORE D'AUTH global — utilisateurs, comptes OAuth, jetons magic-link.
 * SÉPARÉ des données de cours (qui vivent par tenant) :
 *  - DB_DRIVER=sqlite → data/auth.db (fichier dédié, gitignoré — e-mails = données perso) ;
 *  - DB_DRIVER=postgres → schéma `public` de DATABASE_URL (postgres.js ou PGlite).
 * Sessions : stratégie JWT (aucune table session nécessaire).
 * Y vit aussi la table `courses` : un cours appartient à un UTILISATEUR,
 * pas à un schéma de cours — il ne peut donc pas vivre dans un tenant.
 */

const AUTH_DDL: Record<"sqlite" | "postgres", string[]> = {
  sqlite: [
    `CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT UNIQUE,
      name TEXT,
      image TEXT,
      email_verified TEXT
    )`,
    `CREATE TABLE IF NOT EXISTS accounts (
      provider TEXT NOT NULL,
      provider_account_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      type TEXT NOT NULL,
      access_token TEXT, refresh_token TEXT, expires_at INTEGER,
      token_type TEXT, scope TEXT, id_token TEXT,
      PRIMARY KEY (provider, provider_account_id)
    )`,
    `CREATE TABLE IF NOT EXISTS verification_tokens (
      identifier TEXT NOT NULL,
      token TEXT NOT NULL,
      expires TEXT NOT NULL,
      PRIMARY KEY (identifier, token)
    )`,
    `CREATE TABLE IF NOT EXISTS tenants (
      user_id TEXT NOT NULL,
      course TEXT NOT NULL,
      schema_name TEXT NOT NULL,
      last_seen TEXT NOT NULL,
      PRIMARY KEY (user_id, course)
    )`,
    `CREATE TABLE IF NOT EXISTS llm_usage (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL,
      course TEXT NOT NULL,
      provider TEXT NOT NULL,
      model TEXT NOT NULL,
      tokens_in INTEGER,
      tokens_out INTEGER,
      cache_read INTEGER,
      cache_write INTEGER,
      cost_usd REAL NOT NULL DEFAULT 0,
      rate_in_per_m REAL,
      rate_out_per_m REAL,
      estimated INTEGER NOT NULL DEFAULT 0,
      job_id TEXT,
      call_site TEXT,
      attempt INTEGER,
      latency_ms INTEGER,
      created_at TEXT NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS llm_usage_user_idx ON llm_usage (user_id, created_at)`,
    `CREATE INDEX IF NOT EXISTS llm_usage_user_day_idx ON llm_usage (user_id, created_at, cost_usd)`,
    // Console admin, page santé : latences d'une période, tous comptes confondus.
    `CREATE INDEX IF NOT EXISTS llm_usage_created_idx ON llm_usage (created_at)`,
    `CREATE TABLE IF NOT EXISTS gen_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL,
      bucket TEXT NOT NULL,
      kind TEXT NOT NULL,
      course TEXT NOT NULL,
      day TEXT NOT NULL,
      created_at TEXT NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS gen_events_quota_idx ON gen_events (user_id, bucket, day)`,
    `CREATE TABLE IF NOT EXISTS credit_transactions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL,
      delta INTEGER NOT NULL,
      reason TEXT NOT NULL,
      ref TEXT UNIQUE,
      sub_amount INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS credit_tx_user_idx ON credit_transactions (user_id)`,
    `CREATE TABLE IF NOT EXISTS courses (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL,
      name TEXT NOT NULL,
      short TEXT NOT NULL,
      code TEXT,
      exam_name TEXT,
      exam_kind TEXT,
      university TEXT,
      university_lines TEXT,
      faculty TEXT,
      teachers TEXT,
      language TEXT NOT NULL DEFAULT 'fr',
      profile_id TEXT,
      duration_min INTEGER,
      exam_date TEXT,
      db_file TEXT,
      refs_rel TEXT,
      exams_rel TEXT,
      uploads_rel TEXT,
      content_rel TEXT,
      created_at TEXT NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS courses_owner_idx ON courses (owner_user_id)`,
    `CREATE TABLE IF NOT EXISTS course_creation_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      course_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      created_at TEXT NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS course_creation_events_user_time_idx ON course_creation_events (user_id, created_at)`,
    // Demandes de lien magique (lib/magic-link-limits) : adresse et IP HACHÉES, purgées après 2 jours.
    `CREATE TABLE IF NOT EXISTS magic_link_sends (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      address_key TEXT NOT NULL,
      ip_key TEXT,
      created_at TEXT NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS magic_link_sends_address_idx ON magic_link_sends (address_key, created_at)`,
    `CREATE INDEX IF NOT EXISTS magic_link_sends_ip_idx ON magic_link_sends (ip_key, created_at)`,
    `CREATE INDEX IF NOT EXISTS magic_link_sends_time_idx ON magic_link_sends (created_at)`,
    // Offre gratuite une fois par personne (lib/billing/free-offer) : boîte et IP HACHÉES,
    // gardées après suppression du compte (sinon recréer le compte rouvrirait l'offre).
    `CREATE TABLE IF NOT EXISTS free_offers (
      person_key TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      ip_key TEXT,
      created_at TEXT NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS free_offers_ip_idx ON free_offers (ip_key, created_at)`,
    // Outil gratuit « What's on my exam? » (lib/exam-topics) : une ligne par analyse, IP HACHÉE
    // (effacée après 2 jours), résultat partageable sans le texte des annales.
    `CREATE TABLE IF NOT EXISTS exam_topic_runs (
      id TEXT PRIMARY KEY,
      ip_key TEXT,
      status TEXT NOT NULL,
      result_json TEXT,
      error TEXT,
      created_at TEXT NOT NULL,
      finished_at TEXT
    )`,
    `CREATE INDEX IF NOT EXISTS exam_topic_runs_ip_idx ON exam_topic_runs (ip_key, created_at)`,
    `CREATE INDEX IF NOT EXISTS exam_topic_runs_status_idx ON exam_topic_runs (status, created_at)`,
    `CREATE TABLE IF NOT EXISTS app_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS active_jobs (
      user_id TEXT NOT NULL,
      course TEXT NOT NULL,
      job_ref TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (user_id, job_ref)
    )`,
    // File GLOBALE des workers (lib/job-queue) : MAX_GLOBAL_JOBS en cours au plus, FIFO au-delà.
    `CREATE TABLE IF NOT EXISTS job_queue (
      user_id TEXT NOT NULL,
      course TEXT NOT NULL,
      job_id INTEGER NOT NULL,
      state TEXT NOT NULL,
      enqueued_at TEXT NOT NULL,
      started_at TEXT,
      heartbeat_at TEXT,
      PRIMARY KEY (user_id, course, job_id)
    )`,
    `CREATE INDEX IF NOT EXISTS job_queue_state_idx ON job_queue (state, enqueued_at)`,
    `CREATE TABLE IF NOT EXISTS stripe_purchases (
      session_id TEXT PRIMARY KEY,
      payment_intent TEXT,
      user_id TEXT NOT NULL,
      credits_centi INTEGER NOT NULL,
      livemode INTEGER,
      created_at TEXT NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS stripe_purchases_pi_idx ON stripe_purchases (payment_intent)`,
    `CREATE TABLE IF NOT EXISTS stripe_orphan_reversals (
      payment_intent TEXT PRIMARY KEY,
      why TEXT NOT NULL,
      amount_cents INTEGER,
      created_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS course_deletions (
      user_id TEXT NOT NULL,
      course TEXT NOT NULL,
      started_at TEXT NOT NULL,
      PRIMARY KEY (user_id, course)
    )`,
    `CREATE TABLE IF NOT EXISTS subscriptions (
      user_id TEXT PRIMARY KEY,
      customer_id TEXT,
      subscription_id TEXT,
      status TEXT NOT NULL DEFAULT 'active',
      plan TEXT,
      monthly_credits INTEGER NOT NULL DEFAULT 2000,
      remaining INTEGER NOT NULL DEFAULT 0,
      period_end TEXT,
      month_anchor TEXT,
      period_start TEXT,
      window_anchor TEXT,
      suspended INTEGER NOT NULL DEFAULT 0,
      status_at TEXT,
      cancel_at_period_end INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS subscriptions_customer_idx ON subscriptions (customer_id)`,
    // Client Stripe UNIQUE par compte, créé au premier checkout (lib/billing/checkout-session).
    `CREATE TABLE IF NOT EXISTS stripe_customers (
      user_id TEXT PRIMARY KEY,
      customer_id TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL
    )`,
    // Checkout d'abonnement ouvert par compte (session_id NULL = en cours d'ouverture).
    `CREATE TABLE IF NOT EXISTS checkout_locks (
      user_id TEXT PRIMARY KEY,
      session_id TEXT,
      created_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS stripe_invoices (
      invoice_id TEXT PRIMARY KEY,
      subscription_id TEXT,
      customer_id TEXT,
      payment_intent TEXT,
      user_id TEXT NOT NULL,
      granted_centi INTEGER NOT NULL,
      period_end TEXT,
      created_at TEXT NOT NULL,
      reversed_centi INTEGER NOT NULL DEFAULT 0,
      unused_centi INTEGER
    )`,
    `CREATE INDEX IF NOT EXISTS stripe_invoices_pi_idx ON stripe_invoices (payment_intent)`,
    // Argent RÉELLEMENT encaissé par paiement (pack ou facture), en unités mineures
    // de sa devise : base du budget IA par compte (lib/billing/revenue).
    `CREATE TABLE IF NOT EXISTS stripe_payments (
      source_id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      payment_intent TEXT,
      user_id TEXT NOT NULL,
      currency TEXT NOT NULL,
      amount_cents INTEGER NOT NULL,
      tax_cents INTEGER NOT NULL DEFAULT 0,
      fee_cents INTEGER NOT NULL DEFAULT 0,
      fee_estimated INTEGER NOT NULL DEFAULT 0,
      livemode INTEGER,
      paid_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS stripe_payments_pi_idx ON stripe_payments (payment_intent)`,
    `CREATE INDEX IF NOT EXISTS stripe_payments_user_idx ON stripe_payments (user_id, paid_at)`,
    // Reçus Cortex à envoyer (lib/billing/receipts) : un par paiement encaissé, posé par le webhook.
    `CREATE TABLE IF NOT EXISTS stripe_receipts (
      source_id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      user_id TEXT NOT NULL,
      invoice_id TEXT,
      plan TEXT,
      attempts INTEGER NOT NULL DEFAULT 0,
      sent_at TEXT,
      failed_at TEXT,
      last_error TEXT,
      created_at TEXT NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS stripe_receipts_user_idx ON stripe_receipts (user_id)`,
    // Pertes d'un paiement (remboursé cumulé, contesté, frais de litige), par payment_intent :
    // un remboursement arrivé AVANT l'achat s'y applique dès que l'achat est enregistré.
    `CREATE TABLE IF NOT EXISTS stripe_payment_losses (
      payment_intent TEXT PRIMARY KEY,
      refunded_cents INTEGER NOT NULL DEFAULT 0,
      disputed_cents INTEGER NOT NULL DEFAULT 0,
      dispute_fee_cents INTEGER NOT NULL DEFAULT 0,
      dispute_fee_estimated INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS processed_events (
      event_id TEXT PRIMARY KEY,
      created_at TEXT NOT NULL
    )`,
    // Droits permanents (lib/billing/entitlements) : la méthode achetée à vie (16/12/2026), ou accordée à la main.
    `CREATE TABLE IF NOT EXISTS entitlements (
      user_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      source TEXT NOT NULL,
      stripe_ref TEXT,
      payment_intent TEXT,
      granted_at TEXT NOT NULL,
      revoked_at TEXT,
      revoked_why TEXT,
      PRIMARY KEY (user_id, kind)
    )`,
    `CREATE INDEX IF NOT EXISTS entitlements_pi_idx ON entitlements (payment_intent)`,
    // Pass examens (lib/billing/exam-pass, 24/12/2026) : des crédits DATÉS par achat (une ligne par
    // session Checkout), servis entre starts_at et ends_at (exclusif), perdus ensuite.
    `CREATE TABLE IF NOT EXISTS exam_passes (
      session_id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      payment_intent TEXT,
      granted_centi INTEGER NOT NULL,
      remaining_centi INTEGER NOT NULL,
      reversed_centi INTEGER NOT NULL DEFAULT 0,
      exam_date TEXT,
      starts_at TEXT NOT NULL,
      ends_at TEXT NOT NULL,
      livemode INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS exam_passes_user_idx ON exam_passes (user_id, ends_at)`,
    `CREATE INDEX IF NOT EXISTS exam_passes_pi_idx ON exam_passes (payment_intent)`,
    // Ce qu'un débit (ref du ledger) a pris sur chaque pass : un remboursement le rend au bon pass.
    `CREATE TABLE IF NOT EXISTS exam_pass_spends (
      ref TEXT NOT NULL,
      session_id TEXT NOT NULL,
      amount_centi INTEGER NOT NULL,
      restored_centi INTEGER NOT NULL DEFAULT 0,
      debt_back_centi INTEGER NOT NULL DEFAULT 0,
      offered_back_centi INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      PRIMARY KEY (ref, session_id)
    )`,
    // Taille de l'index (texte extrait) de chaque cours d'un compte, relevée à chaque ingestion :
    // borne le quota d'index d'un compte gratuit, dont les originaux ne restent pas (lib/originals).
    `CREATE TABLE IF NOT EXISTS index_usage (
      user_id TEXT NOT NULL,
      course TEXT NOT NULL,
      bytes INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (user_id, course)
    )`,
    `CREATE TABLE IF NOT EXISTS terms_acceptances (
      user_id TEXT NOT NULL,
      version TEXT NOT NULL,
      accepted_at TEXT NOT NULL,
      withdrawal_waiver_at TEXT,
      retained_until TEXT,
      PRIMARY KEY (user_id, version)
    )`,
    `CREATE TABLE IF NOT EXISTS purchase_consents (
      stripe_session_id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      purchase_type TEXT NOT NULL,
      terms_version TEXT NOT NULL,
      consented_at TEXT NOT NULL,
      retained_until TEXT
    )`,
    `CREATE TABLE IF NOT EXISTS withdrawal_requests (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      email TEXT,
      purchase_type TEXT NOT NULL,
      purchase_id TEXT NOT NULL,
      requested_at TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'reçue',
      retained_until TEXT
    )`,
    // ── OAuth 2.1 du serveur MCP (lib/oauth) : AUCUN secret en clair, seulement des
    // empreintes SHA-256 (jetons, codes, tickets de consentement). Clients publics
    // seulement (PKCE) : aucun secret client n'existe. `family` = lignée d'un code
    // (empreinte du code) : un code ou un refresh rejoué ne coupe que sa lignée.
    `CREATE TABLE IF NOT EXISTS oauth_clients (
      client_id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      client_name TEXT,
      client_uri TEXT,
      redirect_uris TEXT NOT NULL,
      created_at TEXT NOT NULL,
      refresh_after TEXT
    )`,
    `CREATE TABLE IF NOT EXISTS oauth_requests (
      id_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      client_id TEXT NOT NULL,
      redirect_uri TEXT NOT NULL,
      code_challenge TEXT NOT NULL,
      scope TEXT NOT NULL,
      resource TEXT NOT NULL,
      state TEXT,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      consumed_at TEXT
    )`,
    `CREATE TABLE IF NOT EXISTS oauth_grants (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      client_id TEXT NOT NULL,
      client_name TEXT,
      client_host TEXT,
      scope TEXT NOT NULL,
      resource TEXT NOT NULL,
      created_at TEXT NOT NULL,
      last_used_at TEXT,
      revoked_at TEXT
    )`,
    `CREATE INDEX IF NOT EXISTS oauth_grants_user_idx ON oauth_grants (user_id)`,
    `CREATE TABLE IF NOT EXISTS oauth_codes (
      code_hash TEXT PRIMARY KEY,
      grant_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      client_id TEXT NOT NULL,
      redirect_uri TEXT NOT NULL,
      code_challenge TEXT NOT NULL,
      scope TEXT NOT NULL,
      resource TEXT NOT NULL,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      used_at TEXT
    )`,
    `CREATE TABLE IF NOT EXISTS oauth_tokens (
      token_hash TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      family TEXT NOT NULL,
      grant_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      client_id TEXT NOT NULL,
      scope TEXT NOT NULL,
      resource TEXT NOT NULL,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      revoked_at TEXT,
      rotated_at TEXT
    )`,
    `CREATE INDEX IF NOT EXISTS oauth_tokens_grant_idx ON oauth_tokens (grant_id)`,
    `CREATE INDEX IF NOT EXISTS oauth_tokens_family_idx ON oauth_tokens (family)`,
    `CREATE TABLE IF NOT EXISTS mcp_quotes (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      grant_id TEXT NOT NULL,
      tool TEXT NOT NULL,
      args_hash TEXT NOT NULL,
      cost_centi INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      used_at TEXT
    )`,
    // Tickets d'upload (lib/method/upload) : URL signée à usage unique qu'un assistant utilise
    // depuis un shell ou un navigateur pour déposer un fichier dans un cours. Empreinte seule.
    `CREATE TABLE IF NOT EXISTS upload_tickets (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      course TEXT NOT NULL,
      filename TEXT NOT NULL,
      category TEXT,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      used_at TEXT,
      stored_as TEXT
    )`,
    `CREATE INDEX IF NOT EXISTS upload_tickets_user_idx ON upload_tickets (user_id)`,
    // Morceaux base64 d'un ticket (environnement sans réseau vers Cortex, 30 Mo au plus) : effacés à l'assemblage.
    `CREATE TABLE IF NOT EXISTS upload_chunks (
      token_hash TEXT NOT NULL,
      part INTEGER NOT NULL,
      parts INTEGER NOT NULL,
      data TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (token_hash, part)
    )`,
    // Jetons personnels de cortex push (lib/push/tokens) : empreinte seule, révoqué = ligne effacée.
    `CREATE TABLE IF NOT EXISTS push_tokens (
      id TEXT PRIMARY KEY,
      token_hash TEXT NOT NULL UNIQUE,
      user_id TEXT NOT NULL,
      name TEXT NOT NULL,
      created_at TEXT NOT NULL,
      last_used_at TEXT,
      expires_at TEXT NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS push_tokens_user_idx ON push_tokens (user_id)`,
    // Fichiers envoyés par push et pas encore indexés, par cours (lib/push/batch) : effacé quand une
    // ingestion plus récente que le dernier fichier (after_job) est finie.
    `CREATE TABLE IF NOT EXISTS push_pending (
      user_id TEXT NOT NULL,
      course TEXT NOT NULL,
      last_at TEXT NOT NULL,
      after_job INTEGER NOT NULL DEFAULT 0,
      finished_at TEXT,
      rev INTEGER NOT NULL DEFAULT 1,
      PRIMARY KEY (user_id, course)
    )`,
    // Fiche étudiant (lib/method/profile, méthode B0) : un document JSON par compte, chaque champ
    // avec sa provenance (déclaré, déduit, confirmé) et sa date.
    `CREATE TABLE IF NOT EXISTS student_profiles (
      user_id TEXT PRIMARY KEY,
      data TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`,
    // Conversations MCP par connecteur (lib/method/first-contact) : dernier appel, jeton de l'appel qui a
    // ouvert la conversation en cours (présenter Cortex une fois), dernière présentation au plan gratuit.
    `CREATE TABLE IF NOT EXISTS mcp_conversations (
      grant_id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      last_call_at TEXT NOT NULL,
      started_by TEXT NOT NULL,
      shown_at TEXT
    )`,
    `CREATE INDEX IF NOT EXISTS mcp_conversations_user_idx ON mcp_conversations (user_id)`,
    // Signalements de questions (lib/question-reports) : par compte ET par cours, dans le
    // store global pour que le propriétaire les liste sans parcourir les bases des cours.
    `CREATE TABLE IF NOT EXISTS question_reports (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL,
      course TEXT NOT NULL,
      exam_id INTEGER NOT NULL,
      kind TEXT NOT NULL,
      item_id INTEGER NOT NULL,
      reason TEXT NOT NULL,
      comment TEXT,
      stem TEXT NOT NULL,
      status TEXT NOT NULL,
      refunded_centi INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS question_reports_course_idx ON question_reports (user_id, course, created_at)`,
    // Journal des actions du propriétaire dans la console (lib/admin/grant : crédits offerts…).
    `CREATE TABLE IF NOT EXISTS admin_audit (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      actor_id TEXT NOT NULL,
      action TEXT NOT NULL,
      target_user_id TEXT,
      detail_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS admin_audit_target_idx ON admin_audit (target_user_id, created_at)`,
    // RELANCES (lib/relances) : réglages (une ligne), préférences par étudiant, envois (une ligne par
    // étudiant + règle + fait déclencheur : la clé UNIQUE est le claim d'envoi), journal des décisions
    // (une ligne par clé), accords et retraits de l'admin. Dates : ISO 8601 UTC.
    `CREATE TABLE IF NOT EXISTS relance_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      enabled INTEGER NOT NULL DEFAULT 0,
      first_started_at TEXT,
      modes_json TEXT NOT NULL,
      weekly_max INTEGER NOT NULL,
      daily_max INTEGER NOT NULL,
      hour_from INTEGER NOT NULL,
      hour_to INTEGER NOT NULL,
      sunday INTEGER NOT NULL,
      sleep_after INTEGER NOT NULL,
      sleep_days INTEGER NOT NULL,
      keep_days INTEGER NOT NULL,
      holdout INTEGER NOT NULL,
      holdout_share REAL NOT NULL,
      delays_json TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      updated_by TEXT
    )`,
    `CREATE TABLE IF NOT EXISTS relance_prefs (
      user_id TEXT PRIMARY KEY,
      reminders_off_at TEXT,
      tips_off_at TEXT,
      offers_optin INTEGER NOT NULL DEFAULT 0,
      offers_optin_at TEXT,
      offers_off_at TEXT,
      timezone TEXT,
      paused_at TEXT,
      bounced_at TEXT,
      complained_at TEXT,
      updated_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS relance_sends (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      key TEXT NOT NULL UNIQUE,
      user_id TEXT NOT NULL,
      rule TEXT NOT NULL,
      idempotency_key TEXT NOT NULL,
      status TEXT NOT NULL,
      claim_token TEXT,
      claimed_at TEXT NOT NULL,
      -- Premier essai (une reprise ne le change pas) : au-delà de 20 h, plus de renvoi (Resend ne dédoublonne que 24 h).
      first_claimed_at TEXT,
      sent_at TEXT,
      delivered_at TEXT,
      clicked_at TEXT,
      bounced_at TEXT,
      complained_at TEXT,
      provider_id TEXT,
      detail_json TEXT
    )`,
    `CREATE INDEX IF NOT EXISTS relance_sends_user_idx ON relance_sends (user_id, sent_at)`,
    `CREATE TABLE IF NOT EXISTS relance_decisions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      key TEXT NOT NULL UNIQUE,
      user_id TEXT NOT NULL,
      rule TEXT NOT NULL,
      status TEXT NOT NULL,
      reason TEXT,
      planned_at TEXT NOT NULL,
      decided_at TEXT NOT NULL,
      detail_json TEXT NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS relance_decisions_user_idx ON relance_decisions (user_id, decided_at)`,
    `CREATE INDEX IF NOT EXISTS relance_decisions_decided_idx ON relance_decisions (decided_at)`,
    `CREATE TABLE IF NOT EXISTS relance_overrides (
      key TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      action TEXT NOT NULL,
      actor_id TEXT NOT NULL,
      created_at TEXT NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS relance_overrides_user_idx ON relance_overrides (user_id)`,
    // Paiements Stripe expirés sans être finis (checkout.session.expired, lu par le webhook en
    // lecture seule) : un fait « paiement interrompu » pour le moteur. Une ligne par session.
    `CREATE TABLE IF NOT EXISTS relance_checkout_expired (
      session_id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      started_at TEXT NOT NULL,
      expired_at TEXT NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS relance_checkout_expired_user_idx ON relance_checkout_expired (user_id)`,
    // Pauses générales de l'interrupteur des relances (après la première mise en marche) : ce qui
    // était en attente pendant une pause ne part pas à la reprise (lib/relances/engine).
    `CREATE TABLE IF NOT EXISTS relance_pauses (
      started_at TEXT PRIMARY KEY,
      ended_at TEXT
    )`,
    // Première observation d'une résiliation (lib/relances/facts) : subscriptions.status_at est réécrit à
    // chaque événement Stripe ; le fait « résiliation » garde la date où on l'a vu la première fois.
    `CREATE TABLE IF NOT EXISTS relance_cancels (
      user_id TEXT NOT NULL,
      subscription_ref TEXT NOT NULL,
      first_seen_at TEXT NOT NULL,
      PRIMARY KEY (user_id, subscription_ref)
    )`,
  ],
  postgres: [
    `CREATE TABLE IF NOT EXISTS public.users (
      id text PRIMARY KEY,
      email text UNIQUE,
      name text,
      image text,
      email_verified text
    )`,
    `CREATE TABLE IF NOT EXISTS public.accounts (
      provider text NOT NULL,
      provider_account_id text NOT NULL,
      user_id text NOT NULL,
      type text NOT NULL,
      access_token text, refresh_token text, expires_at integer,
      token_type text, scope text, id_token text,
      PRIMARY KEY (provider, provider_account_id)
    )`,
    `CREATE TABLE IF NOT EXISTS public.tenants (
      user_id text NOT NULL,
      course text NOT NULL,
      schema_name text NOT NULL,
      last_seen text NOT NULL,
      PRIMARY KEY (user_id, course)
    )`,
    `CREATE TABLE IF NOT EXISTS public.llm_usage (
      id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
      user_id text NOT NULL,
      course text NOT NULL,
      provider text NOT NULL,
      model text NOT NULL,
      tokens_in integer,
      tokens_out integer,
      cache_read integer,
      cache_write integer,
      cost_usd double precision NOT NULL DEFAULT 0,
      rate_in_per_m double precision,
      rate_out_per_m double precision,
      estimated integer NOT NULL DEFAULT 0,
      job_id text,
      call_site text,
      attempt integer,
      latency_ms integer,
      created_at text NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS llm_usage_user_idx ON public.llm_usage (user_id, created_at)`,
    `CREATE INDEX IF NOT EXISTS llm_usage_user_day_idx ON public.llm_usage (user_id, created_at, cost_usd)`,
    `CREATE INDEX IF NOT EXISTS llm_usage_created_idx ON public.llm_usage (created_at)`,
    `CREATE TABLE IF NOT EXISTS public.gen_events (
      id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
      user_id text NOT NULL,
      bucket text NOT NULL,
      kind text NOT NULL,
      course text NOT NULL,
      day text NOT NULL,
      created_at text NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS gen_events_quota_idx ON public.gen_events (user_id, bucket, day)`,
    `CREATE TABLE IF NOT EXISTS public.credit_transactions (
      id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
      user_id text NOT NULL,
      delta integer NOT NULL,
      reason text NOT NULL,
      ref text UNIQUE,
      sub_amount integer NOT NULL DEFAULT 0,
      created_at text NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS credit_tx_user_idx ON public.credit_transactions (user_id)`,
    `CREATE TABLE IF NOT EXISTS public.verification_tokens (
      identifier text NOT NULL,
      token text NOT NULL,
      expires text NOT NULL,
      PRIMARY KEY (identifier, token)
    )`,
    `CREATE TABLE IF NOT EXISTS public.courses (
      id text PRIMARY KEY,
      owner_user_id text NOT NULL,
      name text NOT NULL,
      short text NOT NULL,
      code text,
      exam_name text,
      exam_kind text,
      university text,
      university_lines text,
      faculty text,
      teachers text,
      language text NOT NULL DEFAULT 'fr',
      profile_id text,
      duration_min integer,
      exam_date text,
      db_file text,
      refs_rel text,
      exams_rel text,
      uploads_rel text,
      content_rel text,
      created_at text NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS courses_owner_idx ON public.courses (owner_user_id)`,
    `CREATE TABLE IF NOT EXISTS public.course_creation_events (
      id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
      course_id text NOT NULL,
      user_id text NOT NULL,
      created_at text NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS course_creation_events_user_time_idx ON public.course_creation_events (user_id, created_at)`,
    `CREATE TABLE IF NOT EXISTS public.magic_link_sends (
      id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
      address_key text NOT NULL,
      ip_key text,
      created_at text NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS magic_link_sends_address_idx ON public.magic_link_sends (address_key, created_at)`,
    `CREATE INDEX IF NOT EXISTS magic_link_sends_ip_idx ON public.magic_link_sends (ip_key, created_at)`,
    `CREATE INDEX IF NOT EXISTS magic_link_sends_time_idx ON public.magic_link_sends (created_at)`,
    `CREATE TABLE IF NOT EXISTS public.free_offers (
      person_key text PRIMARY KEY,
      user_id text NOT NULL,
      ip_key text,
      created_at text NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS free_offers_ip_idx ON public.free_offers (ip_key, created_at)`,
    `CREATE TABLE IF NOT EXISTS public.exam_topic_runs (
      id text PRIMARY KEY,
      ip_key text,
      status text NOT NULL,
      result_json text,
      error text,
      created_at text NOT NULL,
      finished_at text
    )`,
    `CREATE INDEX IF NOT EXISTS exam_topic_runs_ip_idx ON public.exam_topic_runs (ip_key, created_at)`,
    `CREATE INDEX IF NOT EXISTS exam_topic_runs_status_idx ON public.exam_topic_runs (status, created_at)`,
    `CREATE TABLE IF NOT EXISTS public.app_meta (
      key text PRIMARY KEY,
      value text NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS public.active_jobs (
      user_id text NOT NULL,
      course text NOT NULL,
      job_ref text NOT NULL,
      created_at text NOT NULL,
      PRIMARY KEY (user_id, job_ref)
    )`,
    `CREATE TABLE IF NOT EXISTS public.job_queue (
      user_id text NOT NULL,
      course text NOT NULL,
      job_id integer NOT NULL,
      state text NOT NULL,
      enqueued_at text NOT NULL,
      started_at text,
      heartbeat_at text,
      PRIMARY KEY (user_id, course, job_id)
    )`,
    `CREATE INDEX IF NOT EXISTS job_queue_state_idx ON public.job_queue (state, enqueued_at)`,
    `CREATE TABLE IF NOT EXISTS public.stripe_purchases (
      session_id text PRIMARY KEY,
      payment_intent text,
      user_id text NOT NULL,
      credits_centi integer NOT NULL,
      livemode integer,
      created_at text NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS stripe_purchases_pi_idx ON public.stripe_purchases (payment_intent)`,
    `CREATE TABLE IF NOT EXISTS public.stripe_orphan_reversals (
      payment_intent text PRIMARY KEY,
      why text NOT NULL,
      amount_cents integer,
      created_at text NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS public.course_deletions (
      user_id text NOT NULL,
      course text NOT NULL,
      started_at text NOT NULL,
      PRIMARY KEY (user_id, course)
    )`,
    `CREATE TABLE IF NOT EXISTS public.subscriptions (
      user_id text PRIMARY KEY,
      customer_id text,
      subscription_id text,
      status text NOT NULL DEFAULT 'active',
      plan text,
      monthly_credits integer NOT NULL DEFAULT 2000,
      remaining integer NOT NULL DEFAULT 0,
      period_end text,
      month_anchor text,
      period_start text,
      window_anchor text,
      suspended integer NOT NULL DEFAULT 0,
      status_at text,
      cancel_at_period_end integer NOT NULL DEFAULT 0,
      updated_at text NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS subscriptions_customer_idx ON public.subscriptions (customer_id)`,
    `CREATE TABLE IF NOT EXISTS public.stripe_customers (
      user_id text PRIMARY KEY,
      customer_id text NOT NULL UNIQUE,
      created_at text NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS public.checkout_locks (
      user_id text PRIMARY KEY,
      session_id text,
      created_at text NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS public.stripe_invoices (
      invoice_id text PRIMARY KEY,
      subscription_id text,
      customer_id text,
      payment_intent text,
      user_id text NOT NULL,
      granted_centi integer NOT NULL,
      period_end text,
      created_at text NOT NULL,
      reversed_centi integer NOT NULL DEFAULT 0,
      unused_centi integer
    )`,
    `CREATE INDEX IF NOT EXISTS stripe_invoices_pi_idx ON public.stripe_invoices (payment_intent)`,
    `CREATE TABLE IF NOT EXISTS public.stripe_payments (
      source_id text PRIMARY KEY,
      kind text NOT NULL,
      payment_intent text,
      user_id text NOT NULL,
      currency text NOT NULL,
      amount_cents integer NOT NULL,
      tax_cents integer NOT NULL DEFAULT 0,
      fee_cents integer NOT NULL DEFAULT 0,
      fee_estimated integer NOT NULL DEFAULT 0,
      livemode integer,
      paid_at text NOT NULL,
      updated_at text NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS stripe_payments_pi_idx ON public.stripe_payments (payment_intent)`,
    `CREATE INDEX IF NOT EXISTS stripe_payments_user_idx ON public.stripe_payments (user_id, paid_at)`,
    `CREATE TABLE IF NOT EXISTS public.stripe_receipts (
      source_id text PRIMARY KEY,
      kind text NOT NULL,
      user_id text NOT NULL,
      invoice_id text,
      plan text,
      attempts integer NOT NULL DEFAULT 0,
      sent_at text,
      failed_at text,
      last_error text,
      created_at text NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS stripe_receipts_user_idx ON public.stripe_receipts (user_id)`,
    // Pertes d'un paiement (remboursé cumulé, contesté, frais de litige), par payment_intent :
    // un remboursement arrivé AVANT l'achat s'y applique dès que l'achat est enregistré.
    `CREATE TABLE IF NOT EXISTS public.stripe_payment_losses (
      payment_intent text PRIMARY KEY,
      refunded_cents integer NOT NULL DEFAULT 0,
      disputed_cents integer NOT NULL DEFAULT 0,
      dispute_fee_cents integer NOT NULL DEFAULT 0,
      dispute_fee_estimated integer NOT NULL DEFAULT 0,
      updated_at text NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS public.processed_events (
      event_id text PRIMARY KEY,
      created_at text NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS public.entitlements (
      user_id text NOT NULL,
      kind text NOT NULL,
      source text NOT NULL,
      stripe_ref text,
      payment_intent text,
      granted_at text NOT NULL,
      revoked_at text,
      revoked_why text,
      PRIMARY KEY (user_id, kind)
    )`,
    `CREATE INDEX IF NOT EXISTS entitlements_pi_idx ON public.entitlements (payment_intent)`,
    `CREATE TABLE IF NOT EXISTS public.exam_passes (
      session_id text PRIMARY KEY,
      user_id text NOT NULL,
      payment_intent text,
      granted_centi integer NOT NULL,
      remaining_centi integer NOT NULL,
      reversed_centi integer NOT NULL DEFAULT 0,
      exam_date text,
      starts_at text NOT NULL,
      ends_at text NOT NULL,
      livemode integer NOT NULL DEFAULT 0,
      created_at text NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS exam_passes_user_idx ON public.exam_passes (user_id, ends_at)`,
    `CREATE INDEX IF NOT EXISTS exam_passes_pi_idx ON public.exam_passes (payment_intent)`,
    `CREATE TABLE IF NOT EXISTS public.exam_pass_spends (
      ref text NOT NULL,
      session_id text NOT NULL,
      amount_centi integer NOT NULL,
      restored_centi integer NOT NULL DEFAULT 0,
      debt_back_centi integer NOT NULL DEFAULT 0,
      offered_back_centi integer NOT NULL DEFAULT 0,
      created_at text NOT NULL,
      PRIMARY KEY (ref, session_id)
    )`,
    `CREATE TABLE IF NOT EXISTS public.index_usage (
      user_id text NOT NULL,
      course text NOT NULL,
      bytes bigint NOT NULL DEFAULT 0,
      updated_at text NOT NULL,
      PRIMARY KEY (user_id, course)
    )`,
    `CREATE TABLE IF NOT EXISTS public.terms_acceptances (
      user_id text NOT NULL,
      version text NOT NULL,
      accepted_at text NOT NULL,
      withdrawal_waiver_at text,
      retained_until text,
      PRIMARY KEY (user_id, version)
    )`,
    `CREATE TABLE IF NOT EXISTS public.purchase_consents (
      stripe_session_id text PRIMARY KEY,
      user_id text NOT NULL,
      purchase_type text NOT NULL,
      terms_version text NOT NULL,
      consented_at text NOT NULL,
      retained_until text
    )`,
    `CREATE TABLE IF NOT EXISTS public.withdrawal_requests (
      id text PRIMARY KEY,
      user_id text NOT NULL,
      email text,
      purchase_type text NOT NULL,
      purchase_id text NOT NULL,
      requested_at text NOT NULL,
      status text NOT NULL DEFAULT 'reçue',
      retained_until text
    )`,
    // ── OAuth 2.1 du serveur MCP (lib/oauth) : AUCUN secret en clair, seulement des
    // empreintes SHA-256 (jetons, codes, tickets de consentement). Clients publics
    // seulement (PKCE) : aucun secret client n'existe. `family` = lignée d'un code
    // (empreinte du code) : un code ou un refresh rejoué ne coupe que sa lignée.
    `CREATE TABLE IF NOT EXISTS public.oauth_clients (
      client_id text PRIMARY KEY,
      kind text NOT NULL,
      client_name text,
      client_uri text,
      redirect_uris text NOT NULL,
      created_at text NOT NULL,
      refresh_after text
    )`,
    `CREATE TABLE IF NOT EXISTS public.oauth_requests (
      id_hash text PRIMARY KEY,
      user_id text NOT NULL,
      client_id text NOT NULL,
      redirect_uri text NOT NULL,
      code_challenge text NOT NULL,
      scope text NOT NULL,
      resource text NOT NULL,
      state text,
      created_at text NOT NULL,
      expires_at text NOT NULL,
      consumed_at text
    )`,
    `CREATE TABLE IF NOT EXISTS public.oauth_grants (
      id text PRIMARY KEY,
      user_id text NOT NULL,
      client_id text NOT NULL,
      client_name text,
      client_host text,
      scope text NOT NULL,
      resource text NOT NULL,
      created_at text NOT NULL,
      last_used_at text,
      revoked_at text
    )`,
    `CREATE INDEX IF NOT EXISTS oauth_grants_user_idx ON public.oauth_grants (user_id)`,
    `CREATE TABLE IF NOT EXISTS public.oauth_codes (
      code_hash text PRIMARY KEY,
      grant_id text NOT NULL,
      user_id text NOT NULL,
      client_id text NOT NULL,
      redirect_uri text NOT NULL,
      code_challenge text NOT NULL,
      scope text NOT NULL,
      resource text NOT NULL,
      created_at text NOT NULL,
      expires_at text NOT NULL,
      used_at text
    )`,
    `CREATE TABLE IF NOT EXISTS public.oauth_tokens (
      token_hash text PRIMARY KEY,
      kind text NOT NULL,
      family text NOT NULL,
      grant_id text NOT NULL,
      user_id text NOT NULL,
      client_id text NOT NULL,
      scope text NOT NULL,
      resource text NOT NULL,
      created_at text NOT NULL,
      expires_at text NOT NULL,
      revoked_at text,
      rotated_at text
    )`,
    `CREATE INDEX IF NOT EXISTS oauth_tokens_grant_idx ON public.oauth_tokens (grant_id)`,
    `CREATE INDEX IF NOT EXISTS oauth_tokens_family_idx ON public.oauth_tokens (family)`,
    `CREATE TABLE IF NOT EXISTS public.mcp_quotes (
      token_hash text PRIMARY KEY,
      user_id text NOT NULL,
      grant_id text NOT NULL,
      tool text NOT NULL,
      args_hash text NOT NULL,
      cost_centi integer NOT NULL,
      created_at text NOT NULL,
      expires_at text NOT NULL,
      used_at text
    )`,
    `CREATE TABLE IF NOT EXISTS public.upload_tickets (
      token_hash text PRIMARY KEY,
      user_id text NOT NULL,
      course text NOT NULL,
      filename text NOT NULL,
      category text,
      created_at text NOT NULL,
      expires_at text NOT NULL,
      used_at text,
      stored_as text
    )`,
    `CREATE INDEX IF NOT EXISTS upload_tickets_user_idx ON public.upload_tickets (user_id)`,
    `CREATE TABLE IF NOT EXISTS public.upload_chunks (
      token_hash text NOT NULL,
      part integer NOT NULL,
      parts integer NOT NULL,
      data text NOT NULL,
      created_at text NOT NULL,
      PRIMARY KEY (token_hash, part)
    )`,
    `CREATE TABLE IF NOT EXISTS public.push_tokens (
      id text PRIMARY KEY,
      token_hash text NOT NULL UNIQUE,
      user_id text NOT NULL,
      name text NOT NULL,
      created_at text NOT NULL,
      last_used_at text,
      expires_at text NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS push_tokens_user_idx ON public.push_tokens (user_id)`,
    `CREATE TABLE IF NOT EXISTS public.push_pending (
      user_id text NOT NULL,
      course text NOT NULL,
      last_at text NOT NULL,
      after_job integer NOT NULL DEFAULT 0,
      finished_at text,
      rev integer NOT NULL DEFAULT 1,
      PRIMARY KEY (user_id, course)
    )`,
    `CREATE TABLE IF NOT EXISTS public.student_profiles (
      user_id text PRIMARY KEY,
      data text NOT NULL,
      updated_at text NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS public.mcp_conversations (
      grant_id text PRIMARY KEY,
      user_id text NOT NULL,
      last_call_at text NOT NULL,
      started_by text NOT NULL,
      shown_at text
    )`,
    `CREATE INDEX IF NOT EXISTS mcp_conversations_user_idx ON public.mcp_conversations (user_id)`,
    `CREATE TABLE IF NOT EXISTS public.question_reports (
      id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
      user_id text NOT NULL,
      course text NOT NULL,
      exam_id integer NOT NULL,
      kind text NOT NULL,
      item_id integer NOT NULL,
      reason text NOT NULL,
      comment text,
      stem text NOT NULL,
      status text NOT NULL,
      refunded_centi integer NOT NULL DEFAULT 0,
      created_at text NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS question_reports_course_idx ON public.question_reports (user_id, course, created_at)`,
    `CREATE TABLE IF NOT EXISTS public.admin_audit (
      id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
      actor_id text NOT NULL,
      action text NOT NULL,
      target_user_id text,
      detail_json text NOT NULL,
      created_at text NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS admin_audit_target_idx ON public.admin_audit (target_user_id, created_at)`,
    // Relances (lib/relances) : mêmes tables que la version SQLite ci-dessus, mêmes commentaires.
    `CREATE TABLE IF NOT EXISTS public.relance_settings (
      id integer PRIMARY KEY CHECK (id = 1),
      enabled integer NOT NULL DEFAULT 0,
      first_started_at text,
      modes_json text NOT NULL,
      weekly_max integer NOT NULL,
      daily_max integer NOT NULL,
      hour_from integer NOT NULL,
      hour_to integer NOT NULL,
      sunday integer NOT NULL,
      sleep_after integer NOT NULL,
      sleep_days integer NOT NULL,
      keep_days integer NOT NULL,
      holdout integer NOT NULL,
      holdout_share double precision NOT NULL,
      delays_json text NOT NULL,
      updated_at text NOT NULL,
      updated_by text
    )`,
    `CREATE TABLE IF NOT EXISTS public.relance_prefs (
      user_id text PRIMARY KEY,
      reminders_off_at text,
      tips_off_at text,
      offers_optin integer NOT NULL DEFAULT 0,
      offers_optin_at text,
      offers_off_at text,
      timezone text,
      paused_at text,
      bounced_at text,
      complained_at text,
      updated_at text NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS public.relance_sends (
      id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
      key text NOT NULL UNIQUE,
      user_id text NOT NULL,
      rule text NOT NULL,
      idempotency_key text NOT NULL,
      status text NOT NULL,
      claim_token text,
      claimed_at text NOT NULL,
      first_claimed_at text,
      sent_at text,
      delivered_at text,
      clicked_at text,
      bounced_at text,
      complained_at text,
      provider_id text,
      detail_json text
    )`,
    `CREATE INDEX IF NOT EXISTS relance_sends_user_idx ON public.relance_sends (user_id, sent_at)`,
    `CREATE TABLE IF NOT EXISTS public.relance_decisions (
      id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
      key text NOT NULL UNIQUE,
      user_id text NOT NULL,
      rule text NOT NULL,
      status text NOT NULL,
      reason text,
      planned_at text NOT NULL,
      decided_at text NOT NULL,
      detail_json text NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS relance_decisions_user_idx ON public.relance_decisions (user_id, decided_at)`,
    `CREATE INDEX IF NOT EXISTS relance_decisions_decided_idx ON public.relance_decisions (decided_at)`,
    `CREATE TABLE IF NOT EXISTS public.relance_overrides (
      key text PRIMARY KEY,
      user_id text NOT NULL,
      action text NOT NULL,
      actor_id text NOT NULL,
      created_at text NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS relance_overrides_user_idx ON public.relance_overrides (user_id)`,
    `CREATE TABLE IF NOT EXISTS public.relance_checkout_expired (
      session_id text PRIMARY KEY,
      user_id text NOT NULL,
      started_at text NOT NULL,
      expired_at text NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS relance_checkout_expired_user_idx ON public.relance_checkout_expired (user_id)`,
    `CREATE TABLE IF NOT EXISTS public.relance_pauses (
      started_at text PRIMARY KEY,
      ended_at text
    )`,
    `CREATE TABLE IF NOT EXISTS public.relance_cancels (
      user_id text NOT NULL,
      subscription_ref text NOT NULL,
      first_seen_at text NOT NULL,
      PRIMARY KEY (user_id, subscription_ref)
    )`,
  ],
};

/**
 * Colonnes AJOUTÉES à `llm_usage` ultérieurement (instrumentation des coûts).
 * `CREATE TABLE IF NOT EXISTS` ne les ajoute PAS à une table
 * existante : on les applique par ALTER idempotent. Toutes additives et
 * nullable (sauf `estimated` avec DEFAULT) → sûres sur une table vivante.
 */
const LLM_USAGE_ADDED: Array<{ name: string; sqlite: string; pg: string }> = [
  { name: "cache_read", sqlite: "INTEGER", pg: "integer" },
  { name: "cache_write", sqlite: "INTEGER", pg: "integer" },
  { name: "rate_in_per_m", sqlite: "REAL", pg: "double precision" },
  { name: "rate_out_per_m", sqlite: "REAL", pg: "double precision" },
  { name: "estimated", sqlite: "INTEGER NOT NULL DEFAULT 0", pg: "integer NOT NULL DEFAULT 0" },
  { name: "job_id", sqlite: "TEXT", pg: "text" },
  { name: "call_site", sqlite: "TEXT", pg: "text" },
  { name: "attempt", sqlite: "INTEGER", pg: "integer" },
  { name: "latency_ms", sqlite: "INTEGER", pg: "integer" },
  // Réservation débitée que l'appel consomme (`job:…`, `assist:…`) : plafond de dépense par
  // réservation et crédits rendus après dépense (lib/billing). NULL : propriétaire, ligne d'avant.
  { name: "credit_ref", sqlite: "TEXT", pg: "text" },
];
/** Index posé APRÈS la migration des colonnes (une base existante n'a pas encore credit_ref). */
const LLM_USAGE_CREDIT_REF_IDX = `CREATE INDEX IF NOT EXISTS llm_usage_credit_ref_idx ON llm_usage (credit_ref)`;
const LLM_USAGE_CREDIT_REF_IDX_PG = `CREATE INDEX IF NOT EXISTS llm_usage_credit_ref_idx ON public.llm_usage (credit_ref)`;

/** Colonnes ajoutées à `credit_transactions` : part d'un débit financée par
 *  l'abonnement (centièmes), pour rendre chaque part dans sa poche. */
/** Colonne ajoutée à `terms_acceptances` : date de l'accord exprès à l'exécution
 *  immédiate + reconnaissance de la perte du droit de rétractation (L221-28 13°). */
const TERMS_ADDED: Array<{ name: string; sqlite: string; pg: string }> = [
  { name: "withdrawal_waiver_at", sqlite: "TEXT", pg: "text" },
  { name: "retained_until", sqlite: "TEXT", pg: "text" },
];
/** Colonnes ajoutées à `subscriptions` : fenêtres ancrées sur la période de
 *  facturation (lib/billing/subscription-windows) et suspension après reprise. */
const SUBS_ADDED: Array<{ name: string; sqlite: string; pg: string }> = [
  { name: "period_start", sqlite: "TEXT", pg: "text" },
  { name: "window_anchor", sqlite: "TEXT", pg: "text" },
  { name: "suspended", sqlite: "INTEGER NOT NULL DEFAULT 0", pg: "integer NOT NULL DEFAULT 0" },
  // Date (chez Stripe) de l'événement qui a posé le statut : un événement plus
  // ancien, livré en retard, ne l'écrase pas. Et résiliation programmée en fin de période.
  { name: "status_at", sqlite: "TEXT", pg: "text" },
  { name: "cancel_at_period_end", sqlite: "INTEGER NOT NULL DEFAULT 0", pg: "integer NOT NULL DEFAULT 0" },
];

/** Colonne ajoutée à `relance_sends` (base créée avant elle) : premier essai d'un envoi (lib/relances/store). */
const RELANCE_SENDS_ADDED: Array<{ name: string; sqlite: string; pg: string }> = [
  { name: "first_claimed_at", sqlite: "TEXT", pg: "text" },
];

/**
 * Colonnes ajoutées à `courses` après coup. `exam_format` : format d'examen
 * DÉCLARÉ par l'étudiant (JSON : type, nombre de questions, durée, langue) —
 * seule source de format d'un cours sans annale (lib/exam-format).
 */
/** Langue de l'interface choisie par le compte (lib/i18n/account-locale) ; NULL = pas choisie.
 *  Intro du premier login (lib/onboarding/intro) : NULL = compte d'avant, jamais montrée. */
const USERS_ADDED: Array<{ name: string; sqlite: string; pg: string }> = [
  { name: "locale", sqlite: "TEXT", pg: "text" },
  { name: "intro_state", sqlite: "TEXT", pg: "text" },
  { name: "intro_seen_at", sqlite: "TEXT", pg: "text" },
  { name: "intro_done_at", sqlite: "TEXT", pg: "text" },
  { name: "intro_path", sqlite: "TEXT", pg: "text" },
  { name: "first_steps_hidden_at", sqlite: "TEXT", pg: "text" },
  // Console admin (lib/admin) : date d'inscription (NULL = compte d'avant, estimée par sa
  // première trace), pays (code ISO à deux lettres, tiré des en-têtes de la plateforme ou de
  // la langue du navigateur, jamais de l'adresse IP, qui n'est pas gardée), méthode de la
  // première connexion et dernière connexion.
  { name: "created_at", sqlite: "TEXT", pg: "text" },
  { name: "country", sqlite: "TEXT", pg: "text" },
  { name: "signup_method", sqlite: "TEXT", pg: "text" },
  { name: "last_login_at", sqlite: "TEXT", pg: "text" },
  // Analytique produit (lib/analytics/posthog) : 1 = le navigateur de ce compte refuse le suivi
  // (Do Not Track / GPC), mémorisé pour les événements envoyés hors requête (worker, webhook).
  { name: "analytics_refused", sqlite: "INTEGER", pg: "integer" },
  // Annonce du nouveau design (lib/onboarding/redesign-notice) : NULL = rien à montrer (compte né
  // avec le nouveau design), pending | shown | done | skipped ; date du premier affichage.
  { name: "redesign_notice", sqlite: "TEXT", pg: "text" },
  { name: "redesign_notice_at", sqlite: "TEXT", pg: "text" },
];
const COURSES_ADDED: Array<{ name: string; sqlite: string; pg: string }> = [
  { name: "exam_format", sqlite: "TEXT", pg: "text" },
  // Cours archivé (update_course, 16/12) : date de l'archivage ; NULL = actif. Masqué de list_courses et du plan.
  { name: "archived_at", sqlite: "TEXT", pg: "text" },
  // Source unique de la date et du format d'examen (16/12) : la provenance de exam_date ({provenance, at}, NULL =
  // dite par l'étudiant dans l'app ou un outil) et la description libre du format venue de la fiche
  // ({value, provenance, at}) ; jamais lue par le générateur, qui suit exam_format.
  { name: "exam_date_meta", sqlite: "TEXT", pg: "text" },
  { name: "exam_format_note", sqlite: "TEXT", pg: "text" },
];
/** Empreinte sha256 attendue du fichier d'un ticket (request_upload ou premier morceau), vérifiée à la réception. */
const UPLOAD_TICKETS_ADDED: Array<{ name: string; sqlite: string; pg: string }> = [
  { name: "sha256", sqlite: "TEXT", pg: "text" },
  // Envoi de `cortex push` (lib/push/upload) : chemin relatif et taille du fichier ; absents d'un ticket MCP.
  { name: "rel", sqlite: "TEXT", pg: "text" },
  { name: "size", sqlite: "INTEGER", pg: "integer" },
];
/** Longueur (caractères base64) d'un morceau, posée à l'écriture : les sommes de quota ne relisent pas les données. */
const UPLOAD_CHUNKS_ADDED: Array<{ name: string; sqlite: string; pg: string }> = [
  { name: "chars", sqlite: "INTEGER", pg: "integer" },
];
/** File des workers : la file de l'entrée (lib/job-queue, audit fuites B3) ; les anciennes sont des générations. */
const JOB_QUEUE_ADDED: Array<{ name: string; sqlite: string; pg: string }> = [
  { name: "pool", sqlite: "TEXT NOT NULL DEFAULT 'gen'", pg: "text NOT NULL DEFAULT 'gen'" },
];
/** Coût de calcul ATTENDU d'un job admis, réservé jusqu'à sa fin (lib/billing/limits). */
const ACTIVE_JOBS_ADDED: Array<{ name: string; sqlite: string; pg: string }> = [
  { name: "kind", sqlite: "TEXT", pg: "text" },
  { name: "expected_usd", sqlite: "REAL NOT NULL DEFAULT 0", pg: "double precision NOT NULL DEFAULT 0" },
];
const CREDIT_TX_ADDED: Array<{ name: string; sqlite: string; pg: string }> = [
  { name: "sub_amount", sqlite: "INTEGER NOT NULL DEFAULT 0", pg: "integer NOT NULL DEFAULT 0" },
  // Unité de `delta` PAR LIGNE : 'centi' (écrit par ce code), NULL = crédits
  // entiers (ancien code — déploiement glissant, base héritée). Les lectures
  // normalisent (lib/billing/credits DELTA_CENTI) : aucune ne dépend d'un drapeau.
  { name: "unit", sqlite: "TEXT", pg: "text" },
  // Part d'un débit qu'une ligne de remboursement rend, en millièmes (NULL : ligne d'avant, ou
  // pas un remboursement) : la somme des parts d'un même débit ne dépasse jamais 1000.
  { name: "share_milli", sqlite: "INTEGER", pg: "integer" },
  // 1 = crédits OFFERTS, qu'aucun paiement ne couvre (inscription, crédits rendus après une
  // dépense, pack à 0 €) : le budget lié au revenu s'applique à eux (lib/billing/budget).
  { name: "offered", sqlite: "INTEGER", pg: "integer" },
  // Part d'un débit prise sur un pass examens (lib/billing/exam-pass), comme `sub_amount` pour
  // l'abonnement : débité au total = −delta + sub_amount + pass_amount.
  { name: "pass_amount", sqlite: "INTEGER NOT NULL DEFAULT 0", pg: "integer NOT NULL DEFAULT 0" },
];
/**
 * Référence de la réservation qui a compté la génération (`job:…`, `assist:…`) : une
 * réservation rendue sans avoir servi (double clic perdu, lib/jobs) rend aussi sa place
 * dans le quota du jour. NULL : ligne d'avant, ou compteur sans réservation (guards).
 */
const GEN_EVENTS_ADDED: Array<{ name: string; sqlite: string; pg: string }> = [
  { name: "ref", sqlite: "TEXT", pg: "text" },
  // Canal du lancement : 'web' (l'app) ou 'mcp' (un assistant par le connecteur, lib/analytics/channel).
  // NULL : ligne d'avant.
  { name: "via", sqlite: "TEXT", pg: "text" },
  // Client OAuth du connecteur quand via = 'mcp' (oauth_clients.client_id) : la page Usage dit
  // « Claude » ou « ChatGPT ». NULL : lancé depuis l'app, ou ligne d'avant.
  { name: "client", sqlite: "TEXT", pg: "text" },
];
const STRIPE_PURCHASE_ADDED: Array<{ name: string; sqlite: string; pg: string }> = [
  { name: "livemode", sqlite: "INTEGER", pg: "integer" },
];
const STRIPE_INVOICE_ADDED: Array<{ name: string; sqlite: string; pg: string }> = [
  // Reprise CUMULÉE de la facture (remboursements partiels successifs, litige), en centièmes :
  // un rejeu ou un nouvel événement au même cumul ne reprend jamais deux fois.
  { name: "reversed_centi", sqlite: "INTEGER NOT NULL DEFAULT 0", pg: "integer NOT NULL DEFAULT 0" },
  // Crédits de la période restés inutilisés à son terme (posé au renouvellement ; NULL : inconnu).
  { name: "unused_centi", sqlite: "INTEGER", pg: "integer" },
];
/** Base déjà convertie ×100 (marqueur posé) AVANT l'arrivée de la colonne `unit` : ses lignes sont en centièmes. */
const UNIT_BACKFILL_SQL = `UPDATE credit_transactions SET unit = 'centi' WHERE unit IS NULL AND EXISTS (SELECT 1 FROM app_meta WHERE key = 'credits_unit')`;

/**
 * ANNONCE DU NOUVEAU DESIGN : marque `pending`, UNE seule fois dans la vie de la base, les comptes
 * qui existent quand ce code démarre pour la première fois. La clé `app_meta` posée dans la même
 * transaction (sqlite) ou la même instruction (Postgres) empêche tout second passage : un compte
 * créé ensuite garde NULL et ne voit jamais l'annonce, quel que soit le nombre de redémarrages.
 * Écartés : un compte dont l'intro du premier login attend encore (il n'a pas connu l'ancienne
 * interface, il aura l'intro, jamais les deux) et, si REDESIGN_LIVE_AT est posée, un compte créé
 * après la mise en ligne du nouveau design (quand sa date de création est connue).
 */
function redesignMarkSql(liveAt: string | null): { where: string; params: SqlParam[] } {
  let where = `redesign_notice IS NULL AND (intro_state IS NULL OR intro_state <> 'pending')`;
  const params: SqlParam[] = [];
  if (liveAt) {
    where += ` AND (created_at IS NULL OR substr(replace(created_at, 'T', ' '), 1, 19) < ?)`;
    params.push(liveAt);
  }
  return { where, params };
}

function markRedesignNoticeSqlite(db: Database.Database, liveAt: string | null): number | null {
  const { where, params } = redesignMarkSql(liveAt);
  return db.transaction(() => {
    const claim = db.prepare(`INSERT INTO app_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO NOTHING`)
      .run(REDESIGN_NOTICE_MARK_KEY, new Date().toISOString());
    if (claim.changes !== 1) return null;
    return db.prepare(`UPDATE users SET redesign_notice = 'pending' WHERE ${where}`).run(...params).changes;
  })();
}

async function markRedesignNoticePg(query: AuthPgQuery, liveAt: string | null): Promise<number | null> {
  // Clé déjà posée : rien à faire, sans écrire (le cas de tous les démarrages après le premier).
  if ((await query(`SELECT 1 FROM public.app_meta WHERE key = $1`, [REDESIGN_NOTICE_MARK_KEY])).length) return null;
  const { where, params } = redesignMarkSql(liveAt);
  // Une seule instruction : la clé et le marquage réussissent ou échouent ensemble, et deux
  // processus qui démarrent en même temps (serveur, worker) ne marquent qu'une fois.
  const rows = await query(toDollarParams(
    `WITH claim AS (
       INSERT INTO public.app_meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO NOTHING RETURNING key
     ), marked AS (
       UPDATE public.users SET redesign_notice = 'pending'
        WHERE EXISTS (SELECT 1 FROM claim) AND ${where}
        RETURNING id
     )
     SELECT (SELECT count(*) FROM claim) AS claimed, (SELECT count(*) FROM marked) AS marked`,
  ), [REDESIGN_NOTICE_MARK_KEY, new Date().toISOString(), ...params]);
  return Number(rows[0]?.claimed) === 1 ? Number(rows[0]?.marked) : null;
}

/** Le marquage du démarrage ne doit jamais l'empêcher : en cas d'échec, rien n'est posé et il sera retenté. */
function logRedesignMark(marked: number | null): void {
  if (marked !== null) console.log(`[auth-store] annonce du nouveau design : ${marked} compte(s) existant(s) marqué(s)`);
}

/**
 * Le même marquage, à la demande. Sert aux tests (deux « démarrages » de suite) ; en service, il ne
 * fait rien de plus que celui du démarrage, puisque la clé est déjà posée.
 */
export async function markRedesignNoticeOnce(liveAt: string | null = REDESIGN_LIVE_AT): Promise<number | null> {
  if (dbDriverName() === "sqlite") return markRedesignNoticeSqlite(sqliteAuth(), liveAt);
  const { query } = await pgExec();
  return markRedesignNoticePg(query, liveAt);
}

// ---------------- backend sqlite (fichier dédié) ----------------

let _sqliteAuth: Database.Database | null = null;

function sqliteAuth(): Database.Database {
  if (!_sqliteAuth) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const BetterSqlite3 = require("better-sqlite3") as typeof import("better-sqlite3");
    const file = path.join(dataRoot(), "auth.db");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    _sqliteAuth = new BetterSqlite3(file);
    _sqliteAuth.pragma("journal_mode = WAL");
    // Plusieurs process écrivent ce fichier (serveur, worker de jobs, workers du
    // build Next) : sans attente, le second perdant prend « database is locked ».
    _sqliteAuth.pragma("busy_timeout = 8000");
    for (const ddl of AUTH_DDL.sqlite) _sqliteAuth.exec(ddl);
    // Migration additive des bases existantes (SQLite n'a pas ADD COLUMN IF NOT EXISTS).
    const have = new Set(
      (_sqliteAuth.prepare("PRAGMA table_info(llm_usage)").all() as Array<{ name: string }>).map((c) => c.name),
    );
    for (const c of LLM_USAGE_ADDED) {
      if (!have.has(c.name)) _sqliteAuth.exec(`ALTER TABLE llm_usage ADD COLUMN ${c.name} ${c.sqlite}`);
    }
    _sqliteAuth.exec(LLM_USAGE_CREDIT_REF_IDX);
    const haveTx = new Set(
      (_sqliteAuth.prepare("PRAGMA table_info(credit_transactions)").all() as Array<{ name: string }>).map((c) => c.name),
    );
    for (const c of CREDIT_TX_ADDED) {
      if (!haveTx.has(c.name)) {
        _sqliteAuth.exec(`ALTER TABLE credit_transactions ADD COLUMN ${c.name} ${c.sqlite}`);
        if (c.name === "unit") _sqliteAuth.exec(UNIT_BACKFILL_SQL);
      }
    }
    const havePurchases = new Set(
      (_sqliteAuth.prepare("PRAGMA table_info(stripe_purchases)").all() as Array<{ name: string }>).map((c) => c.name),
    );
    for (const c of STRIPE_PURCHASE_ADDED) {
      if (!havePurchases.has(c.name)) _sqliteAuth.exec(`ALTER TABLE stripe_purchases ADD COLUMN ${c.name} ${c.sqlite}`);
    }
    const haveInvoices = new Set(
      (_sqliteAuth.prepare("PRAGMA table_info(stripe_invoices)").all() as Array<{ name: string }>).map((c) => c.name),
    );
    for (const c of STRIPE_INVOICE_ADDED) {
      if (!haveInvoices.has(c.name)) _sqliteAuth.exec(`ALTER TABLE stripe_invoices ADD COLUMN ${c.name} ${c.sqlite}`);
    }
    ensureCreditRefUniqueSqlite(_sqliteAuth);
    const haveTerms = new Set(
      (_sqliteAuth.prepare("PRAGMA table_info(terms_acceptances)").all() as Array<{ name: string }>).map((c) => c.name),
    );
    for (const c of TERMS_ADDED) {
      if (!haveTerms.has(c.name)) _sqliteAuth.exec(`ALTER TABLE terms_acceptances ADD COLUMN ${c.name} ${c.sqlite}`);
    }
    const haveSubs = new Set(
      (_sqliteAuth.prepare("PRAGMA table_info(subscriptions)").all() as Array<{ name: string }>).map((c) => c.name),
    );
    for (const c of SUBS_ADDED) {
      if (!haveSubs.has(c.name)) _sqliteAuth.exec(`ALTER TABLE subscriptions ADD COLUMN ${c.name} ${c.sqlite}`);
    }
    const haveRelanceSends = new Set(
      (_sqliteAuth.prepare("PRAGMA table_info(relance_sends)").all() as Array<{ name: string }>).map((c) => c.name),
    );
    for (const c of RELANCE_SENDS_ADDED) {
      if (!haveRelanceSends.has(c.name)) _sqliteAuth.exec(`ALTER TABLE relance_sends ADD COLUMN ${c.name} ${c.sqlite}`);
    }
    const haveUsers = new Set(
      (_sqliteAuth.prepare("PRAGMA table_info(users)").all() as Array<{ name: string }>).map((c) => c.name),
    );
    for (const c of USERS_ADDED) {
      if (!haveUsers.has(c.name)) _sqliteAuth.exec(`ALTER TABLE users ADD COLUMN ${c.name} ${c.sqlite}`);
    }
    try {
      logRedesignMark(markRedesignNoticeSqlite(_sqliteAuth, REDESIGN_LIVE_AT));
    } catch (e) {
      console.error(`[auth-store] annonce du nouveau design : marquage non fait (${(e as Error).message}), retenté au prochain démarrage`);
    }
    const haveCourses = new Set(
      (_sqliteAuth.prepare("PRAGMA table_info(courses)").all() as Array<{ name: string }>).map((c) => c.name),
    );
    for (const c of COURSES_ADDED) {
      if (!haveCourses.has(c.name)) _sqliteAuth.exec(`ALTER TABLE courses ADD COLUMN ${c.name} ${c.sqlite}`);
    }
    const haveGen = new Set(
      (_sqliteAuth.prepare("PRAGMA table_info(gen_events)").all() as Array<{ name: string }>).map((c) => c.name),
    );
    for (const c of GEN_EVENTS_ADDED) {
      if (!haveGen.has(c.name)) _sqliteAuth.exec(`ALTER TABLE gen_events ADD COLUMN ${c.name} ${c.sqlite}`);
    }
    const haveActive = new Set(
      (_sqliteAuth.prepare("PRAGMA table_info(active_jobs)").all() as Array<{ name: string }>).map((c) => c.name),
    );
    for (const c of ACTIVE_JOBS_ADDED) {
      if (!haveActive.has(c.name)) _sqliteAuth.exec(`ALTER TABLE active_jobs ADD COLUMN ${c.name} ${c.sqlite}`);
    }
    const haveQueue = new Set(
      (_sqliteAuth.prepare("PRAGMA table_info(job_queue)").all() as Array<{ name: string }>).map((c) => c.name),
    );
    for (const c of JOB_QUEUE_ADDED) {
      if (!haveQueue.has(c.name)) _sqliteAuth.exec(`ALTER TABLE job_queue ADD COLUMN ${c.name} ${c.sqlite}`);
    }
    const haveUploads = new Set(
      (_sqliteAuth.prepare("PRAGMA table_info(upload_tickets)").all() as Array<{ name: string }>).map((c) => c.name),
    );
    for (const c of UPLOAD_TICKETS_ADDED) {
      if (!haveUploads.has(c.name)) _sqliteAuth.exec(`ALTER TABLE upload_tickets ADD COLUMN ${c.name} ${c.sqlite}`);
    }
    const haveChunks = new Set(
      (_sqliteAuth.prepare("PRAGMA table_info(upload_chunks)").all() as Array<{ name: string }>).map((c) => c.name),
    );
    for (const c of UPLOAD_CHUNKS_ADDED) {
      if (!haveChunks.has(c.name)) _sqliteAuth.exec(`ALTER TABLE upload_chunks ADD COLUMN ${c.name} ${c.sqlite}`);
    }
  }
  return _sqliteAuth;
}

/**
 * Connexion SQLite BRUTE du store global, ou null hors dialecte sqlite.
 * Réservée aux lectures qui doivent rester SYNCHRONES (cf. db/courses-store) :
 * `getCourse()` est appelé au cœur du moteur, dans des chemins non-async.
 */
export function authSqlite(): Database.Database | null {
  return dbDriverName() === "sqlite" ? sqliteAuth() : null;
}

let _sqliteReadOnly: Database.Database | null = null;

/** Connexion SQLite à part, ouverte en lecture seule ET `query_only` : rien de ce qu'elle exécute n'écrit. */
function sqliteReadOnly(): Database.Database {
  if (!_sqliteReadOnly) {
    sqliteAuth(); // le fichier et ses tables existent avant qu'on l'ouvre en lecture
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const BetterSqlite3 = require("better-sqlite3") as typeof import("better-sqlite3");
    _sqliteReadOnly = new BetterSqlite3(path.join(dataRoot(), "auth.db"), { readonly: true, fileMustExist: true });
    _sqliteReadOnly.pragma("query_only = ON");
    _sqliteReadOnly.pragma("busy_timeout = 2000");
  }
  return _sqliteReadOnly;
}

// ---------------- backend postgres (schéma public) ----------------

let _pgReady = false;
let _pgBoot: Promise<void> | null = null;

/**
 * Joue de la DDL (idempotente) dans UNE transaction, sans jamais attendre un verrou plus de 3 s : une
 * transaction longue de l'ancien conteneur mettrait sinon en file, derrière notre ALTER, toutes les
 * requêtes de la table. Verrou refusé → tout est annulé, puis rejoué après une pause ; au bout du
 * compte l'erreur remonte (un démarrage raté vaut mieux qu'une colonne manquante).
 */
export async function pgDdlTx(statements: string[], opts: { schema?: string } = {}): Promise<void> {
  if (!statements.length) return;
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { authPgTx } = require("./driver-postgres-auth") as typeof import("./driver-postgres-auth");
  await retryDdl(`${opts.schema ?? "public"} : ${statements[0].split("\n")[0].slice(0, 120)}`, () => authPgTx(async (query) => {
    await query(DDL_LOCK_TIMEOUT, []);
    if (opts.schema) await query(`SET LOCAL search_path TO ${ident(opts.schema)}`, []);
    for (const ddl of statements) await query(ddl, []);
  }));
}

/** Colonnes ajoutées après coup, par table du schéma public. */
const PG_ADDED: Array<[string, Array<{ name: string; pg: string }>]> = [
  ["llm_usage", LLM_USAGE_ADDED], ["credit_transactions", CREDIT_TX_ADDED], ["stripe_purchases", STRIPE_PURCHASE_ADDED],
  ["stripe_invoices", STRIPE_INVOICE_ADDED], ["terms_acceptances", TERMS_ADDED], ["subscriptions", SUBS_ADDED], ["relance_sends", RELANCE_SENDS_ADDED],
  ["users", USERS_ADDED], ["courses", COURSES_ADDED], ["gen_events", GEN_EVENTS_ADDED], ["active_jobs", ACTIVE_JOBS_ADDED],
  ["job_queue", JOB_QUEUE_ADDED], ["upload_tickets", UPLOAD_TICKETS_ADDED], ["upload_chunks", UPLOAD_CHUNKS_ADDED],
];

/**
 * Schéma public à jour. UNE lecture du catalogue dit ce qui manque ; seul ce qui manque est joué.
 * `ADD COLUMN IF NOT EXISTS` et `CREATE INDEX IF NOT EXISTS` prennent leur verrou même quand il n'y a
 * rien à faire : les rejouer à chaque démarrage bloquait la table derrière la moindre transaction longue.
 */
async function bootPgSchema(query: AuthPgQuery): Promise<void> {
  const rels = new Set<string>();
  const cols = new Set<string>();
  for (const r of await query(
    `SELECT c.relname::text AS rel, a.attname::text AS col FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
       LEFT JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped AND c.relkind IN ('r', 'p')
      WHERE c.relkind IN ('r', 'p', 'i', 'I')`, [],
  )) {
    rels.add(String(r.rel));
    if (r.col) cols.add(`${r.rel}.${r.col}`);
  }
  // Instruction non reconnue : jouée à chaque fois, comme avant (elle est idempotente).
  const missing = (ddl: string) => {
    const name = /^\s*CREATE (?:TABLE|(?:UNIQUE )?INDEX) IF NOT EXISTS (?:public\.)?(\w+)/i.exec(ddl)?.[1];
    return !name || !rels.has(name);
  };
  await pgDdlTx(AUTH_DDL.postgres.filter(missing));
  for (const [table, added] of PG_ADDED) {
    const ddl: string[] = [];
    for (const c of added) {
      if (cols.has(`${table}.${c.name}`)) continue;
      ddl.push(`ALTER TABLE public.${table} ADD COLUMN IF NOT EXISTS ${c.name} ${c.pg}`);
      if (table === "credit_transactions" && c.name === "unit") ddl.push(UNIT_BACKFILL_SQL.replace(/credit_transactions|app_meta/g, (t) => `public.${t}`));
    }
    await pgDdlTx(ddl);
  }
  if (missing(LLM_USAGE_CREDIT_REF_IDX_PG)) await pgDdlTx([LLM_USAGE_CREDIT_REF_IDX_PG]);
  try {
    logRedesignMark(await markRedesignNoticePg(query, REDESIGN_LIVE_AT));
  } catch (e) {
    console.error(`[auth-store] annonce du nouveau design : marquage non fait (${(e as Error).message}), retenté au prochain démarrage`);
  }
}

async function pgExec(): Promise<{
  query(text: string, params: SqlParam[]): Promise<Record<string, unknown>[]>;
}> {
  // Réutilise l'infra du driver postgres, mais SANS search_path tenant (schéma public).
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { authPgQuery } = require("./driver-postgres-auth") as typeof import("./driver-postgres-auth");
  if (!_pgReady) {
    // Appels simultanés du démarrage : une seule passe. Un échec est oublié, l'appel suivant réessaie.
    _pgBoot ??= bootPgSchema(authPgQuery).then(async () => {
      _pgReady = true;
      await ensureCreditRefUnique();
    }).finally(() => { _pgBoot = null; });
    await _pgBoot;
  }
  return { query: authPgQuery };
}

/**
 * IDEMPOTENCE DU LEDGER : `credit_transactions.ref` doit être UNIQUE (l'index
 * est ce qui tranche une course entre deux webhooks ou deux reprises). Les
 * bases neuves l'ont par la DDL ; une base créée par une DDL plus ancienne le
 * reçoit ici — seulement si aucun doublon n'existe déjà (sinon on le signale :
 * un index impossible à poser vaut mieux qu'un index qui casse le démarrage).
 */
const DUP_SQL = `SELECT ref FROM credit_transactions WHERE ref IS NOT NULL GROUP BY ref HAVING count(*) > 1 LIMIT 5`;
function ensureCreditRefUniqueSqlite(db: Database.Database): "present" | "created" | "duplicates" {
  const list = db.prepare(`PRAGMA index_list(credit_transactions)`).all() as Array<{ name: string; unique: number }>;
  for (const i of list) {
    if (!i.unique) continue;
    const cols = db.prepare(`PRAGMA index_info("${i.name}")`).all() as Array<{ name: string }>;
    if (cols.length === 1 && cols[0].name === "ref") return "present";
  }
  const dups = db.prepare(DUP_SQL).all() as Array<{ ref: string }>;
  if (dups.length) {
    console.error(`[auth-store] credit_transactions.ref non unique : doublons ${dups.map((d) => d.ref).join(", ")} — index UNIQUE non posé, à dédoublonner`);
    return "duplicates";
  }
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS credit_tx_ref_uidx ON credit_transactions (ref)`);
  return "created";
}
export async function ensureCreditRefUnique(): Promise<"present" | "created" | "duplicates"> {
  if (dbDriverName() === "sqlite") return ensureCreditRefUniqueSqlite(sqliteAuth());
  const idx = await authAll<{ indexdef: string }>(
    `SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'credit_transactions'`,
  );
  if (idx.some((i) => /UNIQUE/i.test(i.indexdef) && /\(ref\)/.test(i.indexdef))) return "present";
  const dups = await authAll<{ ref: string }>(DUP_SQL);
  if (dups.length) {
    console.error(`[auth-store] credit_transactions.ref non unique : doublons ${dups.map((d) => d.ref).join(", ")} — index UNIQUE non posé, à dédoublonner`);
    return "duplicates";
  }
  await pgDdlTx([`CREATE UNIQUE INDEX IF NOT EXISTS credit_tx_ref_uidx ON public.credit_transactions (ref)`]);
  return "created";
}

// ---------------- API unifiée ----------------

export async function authAll<T = Record<string, unknown>>(sql: string, ...params: SqlParam[]): Promise<T[]> {
  if (dbDriverName() === "sqlite") {
    return sqliteAuth().prepare(sql).all(...params) as T[];
  }
  const ex = await pgExec();
  return (await ex.query(toDollarParams(sql), params)) as T[];
}

export async function authGet<T = Record<string, unknown>>(sql: string, ...params: SqlParam[]): Promise<T | undefined> {
  return (await authAll<T>(sql, ...params))[0];
}

/** INSERT avec récupération de l'id (lastInsertRowid / RETURNING id). */
export async function authInsert(sql: string, ...params: SqlParam[]): Promise<number> {
  if (dbDriverName() === "sqlite") {
    await sqliteTxIdle();
    return Number(sqliteAuth().prepare(sql).run(...params).lastInsertRowid);
  }
  const ex = await pgExec();
  const withReturning = /returning\s/i.test(sql) ? sql : `${sql.replace(/;\s*$/, "")} RETURNING id`;
  const rows = await ex.query(toDollarParams(withReturning), params);
  return Number((rows[0] as { id?: number | string })?.id ?? 0);
}

export async function authRun(sql: string, ...params: SqlParam[]): Promise<void> {
  if (dbDriverName() === "sqlite") {
    await sqliteTxIdle();
    sqliteAuth().prepare(sql).run(...params);
    return;
  }
  const ex = await pgExec();
  await ex.query(toDollarParams(sql), params);
}

// ---------------- lecture seule (console « Données ») ----------------

export type { ReadOnlyQuery };

/**
 * Lectures de la console sur le store global, SANS pouvoir écrire :
 *  - Postgres : transaction `READ ONLY`, `statement_timeout` = `timeoutMs` par instruction ;
 *  - sqlite : connexion à part, ouverte en lecture seule et `query_only` ; pas de délai (better-sqlite3
 *    est synchrone), d'où la borne de lignes de l'appelant. Ce dialecte ne sert qu'en local et en e2e.
 */
export async function authReadOnly<T>(timeoutMs: number, fn: (read: ReadOnlyQuery) => Promise<T>): Promise<T> {
  if (dbDriverName() === "sqlite") {
    const db = sqliteReadOnly();
    return fn(async (text) => {
      const stmt = db.prepare(text);
      if (!stmt.reader) throw new Error("Lecture seulement : cette instruction ne rend pas de lignes.");
      return { columns: stmt.columns().map((c) => c.name), rows: stmt.raw(true).all() as unknown[][] };
    });
  }
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { authPgReadOnly } = require("./driver-postgres-auth") as typeof import("./driver-postgres-auth");
  return authPgReadOnly(timeoutMs, fn);
}

// ---------------- transaction ----------------

/** Exécuteur lié à UNE transaction du store (mêmes placeholders `?`). */
export type AuthTx = {
  all<T = Record<string, unknown>>(sql: string, ...params: SqlParam[]): Promise<T[]>;
  get<T = Record<string, unknown>>(sql: string, ...params: SqlParam[]): Promise<T | undefined>;
  run(sql: string, ...params: SqlParam[]): Promise<void>;
};

let _sqliteTxChain: Promise<unknown> = Promise.resolve();
/** Transaction sqlite en cours (connexion unique) : les écritures extérieures attendent sa fin. */
let _sqliteTxOpen: Promise<void> | null = null;
async function sqliteTxIdle(): Promise<void> {
  while (_sqliteTxOpen) await _sqliteTxOpen;
}

/**
 * TRANSACTION du store global — pour les décisions lire-puis-écrire qui
 * doivent être atomiques (réservation de crédits/quotas).
 *
 *  - Postgres : transaction native (connexion dédiée) ; l'appelant pose un
 *    `pg_advisory_xact_lock` par utilisateur pour sérialiser ses réservations.
 *  - sqlite : BEGIN IMMEDIATE (verrou d'écriture inter-process) + file
 *    in-process, et les écritures des autres tâches du process (authRun,
 *    authInsert) attendent la fin de la transaction — sur une connexion
 *    unique, elles tomberaient sinon dedans et seraient annulées par un
 *    ROLLBACK. `fn` RENVOIE un refus métier, il ne le lève pas.
 */
export async function authTx<T>(fn: (tx: AuthTx) => Promise<T>): Promise<T> {
  if (dbDriverName() === "sqlite") {
    const db = sqliteAuth();
    const tx: AuthTx = {
      async all<T2>(sql: string, ...params: SqlParam[]) { return db.prepare(sql).all(...params) as T2[]; },
      async get<T2>(sql: string, ...params: SqlParam[]) { return db.prepare(sql).get(...params) as T2 | undefined; },
      async run(sql: string, ...params: SqlParam[]) { db.prepare(sql).run(...params); },
    };
    const run = async () => {
      // Pendant la transaction, authRun/authInsert d'autres tâches ATTENDENT :
      // sur une connexion unique, une écriture étrangère glissée entre deux
      // await tomberait dans la transaction et serait annulée par un ROLLBACK
      // (crédit Stripe acquitté, ligne llm_usage…).
      let release!: () => void;
      _sqliteTxOpen = new Promise<void>((r) => { release = r; });
      try {
        // Si le BEGIN lève (SQLITE_BUSY au-delà du busy_timeout), il faut libérer le drapeau,
        // sinon toute écriture suivante du process attendrait pour toujours.
        db.exec("BEGIN IMMEDIATE");
      } catch (e) {
        _sqliteTxOpen = null;
        release();
        throw e; // pas de ROLLBACK : aucune transaction ouverte, il masquerait l'erreur d'origine
      }
      try {
        const out = await fn(tx);
        db.exec("COMMIT");
        return out;
      } catch (e) {
        try { db.exec("ROLLBACK"); } catch { /* déjà rollback */ }
        throw e;
      } finally {
        _sqliteTxOpen = null;
        release();
      }
    };
    const next = _sqliteTxChain.then(run, run);
    _sqliteTxChain = next.then(() => undefined, () => undefined);
    return next;
  }
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { authPgTx } = require("./driver-postgres-auth") as typeof import("./driver-postgres-auth");
  return authPgTx(async (query: AuthPgQuery) => {
    const tx: AuthTx = {
      async all<T2>(sql: string, ...params: SqlParam[]) { return (await query(toDollarParams(sql), params)) as T2[]; },
      async get<T2>(sql: string, ...params: SqlParam[]) { return ((await query(toDollarParams(sql), params)) as T2[])[0]; },
      async run(sql: string, ...params: SqlParam[]) { await query(toDollarParams(sql), params); },
    };
    return fn(tx);
  });
}
