// i18n-allow-file: console interne du seul propriétaire (404 pour tout autre compte), en français
/**
 * CONSOLE ADMIN — Alertes : une seule table de règles pour le bandeau du cockpit, la page santé,
 * le bilan du matin et le mail immédiat. On y règle les seuils, les règles coupées, celles qui
 * préviennent tout de suite, l'interrupteur et le destinataire des e-mails ; on y voit l'état de
 * chaque règle maintenant et ce qui est parti. Réglages bornés, gardés dans app_meta, chaque
 * geste noté au journal d'audit.
 */
import { BellOff, BellRing } from "lucide-react";
import { RefreshButton } from "@/components/admin/RefreshButton";
import { SourceTip } from "@/components/admin/SourceTip";
import { RULE_LABELS, RULES, resolveSettings, watchedRules, type RuleKey } from "@/lib/admin/alert-settings";
import { readAlertAudit, readAlertSettings, readMailLog, type AlertAuditRow, type DigestLog } from "@/lib/admin/alert-store";
import { cached, cachedAt } from "@/lib/admin/cache";
import { adminTitle } from "@/lib/admin/nav";
import { requireAdminPage } from "@/lib/admin/page-gate";
import { f } from "@/lib/admin/present";
import { parseStamp } from "@/lib/admin/snapshot";
import { ownerAlertRecipient } from "@/lib/billing/owner-alert";
import { currentRuleAlerts } from "@/lib/ops-digest";
import { cn } from "@/lib/ux/cn";
import { AlertSettingsForm, type RuleState } from "./AlertSettingsForm";
import { SendTest } from "./SendTest";

export const dynamic = "force-dynamic";
export const metadata = { title: adminTitle("/admin/alertes") };

/** État des règles : 30 s, comme une lecture du bilan (jobs de 7 jours, registre, coûts) ; oublié à l'enregistrement. */
const STATE_TTL_MS = 30_000;

const DIGEST_SAY: Record<DigestLog["outcome"], string> = {
  sent: "envoyé",
  quiet: "jour calme, rien envoyé",
  refused: "refusé par le service d'envoi",
  pending: "envoi en cours ou incertain",
};

function auditLine(r: AlertAuditRow): string {
  if (r.action === "alert_settings") return "Réglages enregistrés";
  let d: { status?: string; reason?: string | null } = {};
  try {
    d = JSON.parse(r.detail_json ?? "{}") as typeof d;
  } catch { /* trace illisible : le geste reste nommé */ }
  return d.status === "sent" ? "Mail de test envoyé" : `Mail de test pas parti${d.reason ? ` : ${d.reason}` : d.status ? ` (${d.status})` : ""}`;
}

export default async function AlertsPage() {
  await requireAdminPage();
  const settings = await readAlertSettings();
  const defaults = resolveSettings({}, process.env);
  const stateKey = `alert-state:${JSON.stringify(settings.thresholds)}`;
  const live = await cached(stateKey, STATE_TTL_MS, () => currentRuleAlerts(settings.thresholds)).catch(() => null);
  const computedAt = cachedAt(stateKey);
  const [log, audit] = await Promise.all([readMailLog().catch(() => null), readAlertAudit(6).catch(() => [])]);

  const state = live
    ? (Object.fromEntries(RULES.map((r) => {
        const hits = live.alerts.filter((a) => a.key === r);
        const u = live.unmeasured.find((x) => x.rule === r);
        return [r, { firing: hits.length > 0, text: hits.map((a) => a.text).join(" ") || null, unmeasured: u ? { why: u.why, unreadable: !!u.unreadable } : null }];
      })) as Record<RuleKey, RuleState>)
    : null;
  const firing = live ? RULES.filter((r) => state![r].firing && !settings.muted.includes(r)) : [];

  const envTo = process.env.OPS_DIGEST_TO?.trim() || null;
  const ownerTo = ownerAlertRecipient();
  const fallbackTo = envTo ?? ownerTo;
  const fallbackSource = envTo ? "OPS_DIGEST_TO" : ownerTo ? "adresse des alertes du propriétaire" : null;
  const to = settings.mail.to ?? fallbackTo;
  const resend = !!process.env.RESEND_API_KEY?.trim();

  const summary = settings.mail.enabled
    ? `E-mails allumés · bilan ${settings.mail.digest === "daily" ? "tous les jours" : "les jours d'alerte"} à ${settings.mail.hour} h · ${watchedRules(settings).length} règles en mail immédiat`
    : "E-mails coupés : rien ne part";
  const StateIcon = settings.mail.enabled ? BellRing : BellOff;

  const aside = (
    <section aria-labelledby="sent-title" className="min-w-0 rounded-md border border-line bg-surface-1 px-5 pt-4 pb-5">
      <div className="mb-4 flex items-center gap-1.5">
        <h2 id="sent-title" className="text-[0.9rem] font-semibold text-ink-1">Envois</h2>
        <SourceTip
          label="Source : Envois"
          text="Clés d'envoi unique d'app_meta (ops_digest:jour, ops_instant:règle:tranche) écrites par chaque passage ; journal admin_audit pour les gestes de la console. RESEND_API_KEY : seule sa présence est lue."
        />
      </div>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2.5 text-[0.8rem]">
        <dt className="text-ink-3">Service d&apos;envoi</dt>
        <dd className={resend ? "text-ink-1" : "text-warning"}>{resend ? "Resend configuré" : "RESEND_API_KEY absente : aucun mail ne peut partir"}</dd>
        <dt className="text-ink-3">Destinataire</dt>
        <dd className={cn("min-w-0 [overflow-wrap:anywhere]", to ? "text-ink-1" : "text-warning")}>
          {to ? <>{to} <span className="text-ink-3">· {settings.mail.to ? "réglé ici" : fallbackSource}</span></> : "aucun"}
        </dd>
        <dt className="text-ink-3">Dernier bilan</dt>
        <dd className="text-ink-1">
          {log === null ? <span className="text-warning">lecture impossible</span>
            : log.digest ? <>{f.date(log.digest.day, "short")} · <span className={log.digest.outcome === "refused" ? "text-warning" : undefined}>{DIGEST_SAY[log.digest.outcome]}{log.digest.at ? ` à ${f.time(log.digest.at)}` : ""}{log.digest.status ? ` (HTTP ${log.digest.status})` : ""}</span></>
            : <span className="text-ink-3">aucun passage enregistré</span>}
        </dd>
        <dt className="text-ink-3">Dernier mail immédiat</dt>
        <dd className="text-ink-1">
          {log === null ? <span className="text-warning">lecture impossible</span>
            : log.instant ? <>{f.date(log.instant.at, "short")} à {f.time(log.instant.at)} · {log.instant.rules.map((r) => RULE_LABELS[r]).join(", ")}</>
            : <span className="text-ink-3">aucun sur 7 jours</span>}
        </dd>
      </dl>
      <div className="mt-5 border-t border-line-soft pt-4">
        <SendTest to={to} />
      </div>
      {audit.length > 0 && (
        <div className="mt-5 border-t border-line-soft pt-4">
          <h3 className="mb-2 text-[0.78rem] font-medium text-ink-2">Gestes récents</h3>
          <ol className="flex flex-col gap-1.5 text-[0.78rem]">
            {audit.map((r) => {
              const at = parseStamp(r.created_at);
              return (
                <li key={r.id} className="flex gap-3">
                  <span className="shrink-0 font-data text-ink-3">{at ? `${f.date(at, "short")} ${f.time(at)}` : r.created_at}</span>
                  <span className="min-w-0 truncate text-ink-2">{auditLine(r)}</span>
                </li>
              );
            })}
          </ol>
        </div>
      )}
    </section>
  );

  return (
    <div className="flex flex-col gap-6">
      <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-semibold tracking-tight text-ink-1">
            Alertes
            <StateIcon className={cn("size-5", settings.mail.enabled ? "text-ink-2" : "text-ink-3")} strokeWidth={2.25} aria-label={settings.mail.enabled ? "E-mails allumés" : "E-mails coupés"} />
          </h1>
          <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[0.8rem] text-ink-3">
            {summary}
            {live && <span>· {firing.length ? `${firing.length} règle${firing.length > 1 ? "s" : ""} allumée${firing.length > 1 ? "s" : ""} maintenant` : "aucune règle allumée"}</span>}
            {computedAt !== null && <span>· état calculé à {f.time(computedAt)}</span>}
            <RefreshButton />
          </p>
        </div>
      </header>

      <AlertSettingsForm
        settings={settings}
        defaults={defaults}
        state={state}
        stateSource={
          <SourceTip
            label="Source : état des règles"
            text="Calculé par les mêmes lectures que le bilan e-mail : jobs des 7 derniers jours de tous les cours, registre des crédits, coûts du modèle, place libre du volume, taille de la base, et faits de la console pour le compte à perte et le plafond. Gardé 30 s, oublié à l'enregistrement. « Non mesuré » : rien n'est réglé pour l'évaluer ; « Non vérifié » : une lecture a échoué."
          />
        }
        fallbackTo={fallbackTo}
        fallbackSource={fallbackSource}
        aside={aside}
      />
    </div>
  );
}
