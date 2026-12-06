// i18n-allow-file: console interne du seul propriétaire (404 pour tout autre compte), en français
"use client";
/**
 * Réglages des alertes : e-mails (interrupteur, destinataire, bilan, heure, silence) et table des
 * règles (seuils, mail immédiat, coupée). Un seul enregistrement pour tout ; seul ce qui s'écarte
 * des variables d'environnement est gardé, le reste continue de les suivre. Les bornes sont celles
 * du serveur (lib/admin/alert-settings) : un refus nomme le champ, rien n'est corrigé en silence.
 */
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Segmented } from "@/components/ui/Segmented";
import { Toggle } from "@/components/ui/Toggle";
import {
  BOUNDS, capInverted, DEFAULT_INSTANT, HOUR_BOUNDS, inBounds, isEmail, RULE_LABELS, RULES, SILENCE_BOUNDS,
  type AlertSettings, type Digest, type RuleKey, type StoredSettings, type Thresholds,
} from "@/lib/admin/alert-settings";
import { cn } from "@/lib/ux/cn";

/** État d'une règle maintenant ; `unmeasured` : pourquoi elle n'a pas pu être évaluée (lecture ratée ou rien de réglé). */
export type RuleState = { firing: boolean; text: string | null; unmeasured: { why: string; unreadable: boolean } | null };

type Unit = "pct" | "min" | "jobs" | "x" | "mb" | "count";
type Field = { key: keyof Thresholds; unit: Unit; label: string };

/** Ce que chaque règle regarde, et les seuils qui la règlent (dans l'ordre de la phrase). */
const RULE_SPEC: Record<RuleKey, { what: string; fields: Field[]; fixed?: string }> = {
  paying_loss: { what: "Un compte qui a payé coûte plus en modèle que son encaissé net.", fields: [], fixed: "dès un compte" },
  cap: { what: "Dépense IA du mois face au plafond SPEND_CAP_USD.", fields: [{ key: "capWarn", unit: "pct", label: "attention à" }, { key: "capCritical", unit: "pct", label: "critique à" }] },
  fail_rate: { what: "Générations terminées en échec sur 24 h.", fields: [{ key: "failRate", unit: "pct", label: "au-delà de" }, { key: "failMinJobs", unit: "jobs", label: "sur au moins" }] },
  stuck: { what: "Job en cours sans signe de vie du worker.", fields: [{ key: "stuckMinutes", unit: "min", label: "depuis plus de" }] },
  incomplete: { what: "Examens livrés avec moins de questions que demandé, sur 24 h.", fields: [{ key: "incompleteRate", unit: "pct", label: "au-delà de" }, { key: "incompleteMinJobs", unit: "jobs", label: "sur au moins" }] },
  refunds: { what: "Remboursements automatiques sur 24 h.", fields: [{ key: "refundsMin", unit: "count", label: "à partir de" }] },
  slow: { what: "Job plus long que la médiane de son type sur 7 jours.", fields: [{ key: "slowFactor", unit: "x", label: "plus de" }, { key: "slowMinJobs", unit: "jobs", label: "médiane sur" }] },
  job_cost: { what: "Coût du modèle d'un job face à son plafond.", fields: [{ key: "costCapRatio", unit: "pct", label: "au-delà de" }] },
  volume: { what: "Volume des fichiers presque plein.", fields: [], fixed: "sous 2 × la marge des envois" },
  db: { what: "Taille de la base Postgres (0 Mo : limite non déclarée, pas d'alerte).", fields: [{ key: "dbLimitMb", unit: "mb", label: "limite" }, { key: "dbRatio", unit: "pct", label: "alerte à" }] },
};

const SUFFIX: Record<Unit, string> = { pct: "%", min: "min", jobs: "jobs", x: "× la médiane", mb: "Mo", count: "" };
const THRESHOLD_KEYS = Object.keys(BOUNDS) as Array<keyof Thresholds>;
const PCT = new Set<keyof Thresholds>(["capWarn", "capCritical", "failRate", "incompleteRate", "costCapRatio", "dbRatio"]);
const round = (n: number, d: number) => Math.round(n * 10 ** d) / 10 ** d;
// Valeur d'un champ de saisie, pas un chiffre affiché : virgule décimale, jamais de séparateur de
// milliers (fmt en mettrait un, que l'analyse ci-dessous ne relirait pas).
const shown = (k: keyof Thresholds, v: number) => String(PCT.has(k) ? round(v * 100, 2) : v).replace(".", ",");
const parsed = (k: keyof Thresholds, s: string) => {
  const n = s.trim() ? Number(s.trim().replace(",", ".")) : NaN;
  return Number.isFinite(n) ? (PCT.has(k) ? round(n / 100, 4) : n) : NaN;
};
const sameSet = (a: RuleKey[], b: RuleKey[]) => a.length === b.length && a.every((r) => b.includes(r));

/** Libellés des champs refusés par le serveur, pour le message. */
type FieldKey = keyof Thresholds | "to" | "hour" | "silenceHours" | "muted" | "instant";
const FIELD_LABEL: Record<FieldKey, string> = {
  to: "destinataire", hour: "heure du bilan", silenceHours: "fenêtre de silence", muted: "règles coupées", instant: "mail immédiat",
  capWarn: "plafond, attention", capCritical: "plafond, critique (jamais sous l'attention)", failRate: "taux d'échec", failMinJobs: "minimum de jobs (échecs)",
  stuckMinutes: "jobs bloqués", incompleteRate: "examens incomplets", incompleteMinJobs: "minimum d'examens", refundsMin: "remboursements",
  slowFactor: "facteur de durée", slowMinJobs: "minimum de jobs (durée)", costCapRatio: "coût d'un job", dbLimitMb: "limite de la base", dbRatio: "part de la base",
};

type Draft = {
  enabled: boolean; to: string; digest: Digest; hour: string; silence: string;
  muted: RuleKey[]; instant: RuleKey[]; values: Record<keyof Thresholds, string>;
};

const draftOf = (s: AlertSettings): Draft => ({
  enabled: s.mail.enabled, to: s.mail.to ?? "", digest: s.mail.digest, hour: String(s.mail.hour), silence: String(s.silenceHours),
  muted: [...s.muted], instant: [...s.instant],
  values: Object.fromEntries(THRESHOLD_KEYS.map((k) => [k, shown(k, s.thresholds[k])])) as Record<keyof Thresholds, string>,
});

/** Ce qui sera gardé : seulement les écarts aux variables. `bad` : premier champ hors bornes. */
function bodyOf(d: Draft, defaults: AlertSettings): { body: StoredSettings; bad: FieldKey | null } {
  const thresholds: Partial<Thresholds> = {};
  for (const k of THRESHOLD_KEYS) {
    // Champ resté tel qu'affiché : il suit la variable, même si elle a plus de décimales que le champ.
    if (d.values[k] === shown(k, defaults.thresholds[k])) continue;
    const v = parsed(k, d.values[k]);
    if (v === defaults.thresholds[k]) continue;
    if (!inBounds(v, BOUNDS[k])) return { body: {}, bad: k };
    thresholds[k] = v;
  }
  if (capInverted({ capWarn: defaults.thresholds.capWarn, capCritical: defaults.thresholds.capCritical, ...thresholds })) return { body: {}, bad: "capCritical" };
  const hour = Number(d.hour);
  const silence = Number(d.silence);
  if (!inBounds(hour, HOUR_BOUNDS)) return { body: {}, bad: "hour" };
  if (!inBounds(silence, SILENCE_BOUNDS)) return { body: {}, bad: "silenceHours" };
  const to = d.to.trim().toLowerCase();
  if (to && !isEmail(to)) return { body: {}, bad: "to" };
  const mail: NonNullable<StoredSettings["mail"]> = {};
  if (d.enabled !== defaults.mail.enabled) mail.enabled = d.enabled;
  if (to) mail.to = to;
  if (d.digest !== defaults.mail.digest) mail.digest = d.digest;
  if (hour !== defaults.mail.hour) mail.hour = hour;
  const body: StoredSettings = {};
  if (Object.keys(thresholds).length) body.thresholds = thresholds;
  if (d.muted.length) body.muted = RULES.filter((r) => d.muted.includes(r));
  if (!sameSet(d.instant, DEFAULT_INSTANT)) body.instant = RULES.filter((r) => d.instant.includes(r));
  if (silence !== defaults.silenceHours) body.silenceHours = silence;
  if (Object.keys(mail).length) body.mail = mail;
  return { body, bad: null };
}

/** Colonnes de la table des règles (grand écran) : en-têtes et lignes partagent la même grille. */
const RULE_GRID = "lg:grid-cols-[minmax(0,1.35fr)_minmax(0,0.8fr)_minmax(0,2fr)_5.5rem_4.5rem]";

const inputCls = "h-8 rounded-md border border-line bg-bg px-2 font-data text-[0.82rem] text-ink-1 focus:border-accent focus:outline-none aria-[invalid=true]:border-danger";

export function AlertSettingsForm({ settings, defaults, state, stateSource, fallbackTo, fallbackSource, aside }: {
  settings: AlertSettings;
  defaults: AlertSettings;
  /** État de chaque règle maintenant ; null : lecture impossible. */
  state: Record<RuleKey, RuleState> | null;
  /** Infobulle de la colonne « Maintenant » : d'où vient l'état. */
  stateSource: React.ReactNode;
  fallbackTo: string | null;
  fallbackSource: string | null;
  aside: React.ReactNode;
}) {
  const router = useRouter();
  const [draft, setDraft] = useState(() => draftOf(settings));
  const [baseline, setBaseline] = useState(() => JSON.stringify(bodyOf(draftOf(settings), defaults).body));
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [invalid, setInvalid] = useState<FieldKey | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);

  const { body, bad } = useMemo(() => bodyOf(draft, defaults), [draft, defaults]);
  const dirty = bad !== null || JSON.stringify(body) !== baseline;
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => {
    setDraft((d) => ({ ...d, [k]: v }));
    setStatus(null);
    setInvalid(null);
  };
  const toggleRule = (list: "muted" | "instant", rule: RuleKey, on: boolean) =>
    set(list, on ? RULES.filter((r) => r === rule || draft[list].includes(r)) : draft[list].filter((r) => r !== rule));

  const post = async (payload: StoredSettings, after: () => void) => {
    setBusy(true);
    setStatus(null);
    try {
      const res = await fetch("/api/admin/alerts", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
      const out = (await res.json().catch(() => ({}))) as { error?: string; field?: string };
      if (!res.ok) {
        const field = out.field && out.field in FIELD_LABEL ? (out.field as FieldKey) : null;
        setInvalid(field);
        setStatus({ tone: "error", text: field ? `« ${FIELD_LABEL[field]} » refusé par le serveur : rien n'a été enregistré.` : out.error ?? `Refusé (${res.status}).` });
        return;
      }
      after();
      setStatus({ tone: "ok", text: "Enregistré : le cockpit, la page santé et les e-mails suivent ces réglages dès maintenant." });
      router.refresh();
    } catch {
      setStatus({ tone: "error", text: "Réseau indisponible : rien n'a été enregistré." });
    } finally {
      setBusy(false);
    }
  };

  const save = () => {
    if (bad) {
      setInvalid(bad);
      setStatus({ tone: "error", text: `« ${FIELD_LABEL[bad]} » est hors des bornes : rien n'a été enregistré.` });
      return;
    }
    void post(body, () => setBaseline(JSON.stringify(body)));
  };
  const reset = () => {
    setConfirmReset(false);
    void post({}, () => {
      const d = draftOf(defaults);
      setDraft(d);
      setBaseline(JSON.stringify(bodyOf(d, defaults).body));
    });
  };

  const effectiveTo = draft.to.trim() || fallbackTo;
  const fieldInput = (field: Field, rule: RuleKey) => {
    const b = BOUNDS[field.key];
    const id = `t-${field.key}`;
    const def = shown(field.key, defaults.thresholds[field.key]);
    const changed = draft.values[field.key] !== def;
    return (
      <span key={field.key} className="inline-flex items-center gap-1.5">
        <label htmlFor={id} className="text-ink-3">{field.label}</label>
        <input
          id={id}
          inputMode="decimal"
          value={draft.values[field.key]}
          onChange={(e) => set("values", { ...draft.values, [field.key]: e.target.value })}
          aria-invalid={invalid === field.key || bad === field.key}
          aria-describedby={`${id}-hint`}
          className={cn(inputCls, "w-[4.5rem] text-right", changed && "border-accent/60")}
        />
        {SUFFIX[field.unit] && <span className="text-ink-3">{SUFFIX[field.unit]}</span>}
        <span id={`${id}-hint`} className="sr-only">
          {`${RULE_LABELS[rule]}, ${field.label} : de ${shown(field.key, b.min)} à ${shown(field.key, b.max)}${SUFFIX[field.unit] ? ` ${SUFFIX[field.unit]}` : ""}. Défaut : ${def}.`}
        </span>
      </span>
    );
  };

  return (
    <form
      className="flex flex-col gap-6"
      onSubmit={(e) => {
        e.preventDefault();
        if (!busy) save();
      }}
    >
      <div className="grid gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <section aria-labelledby="mail-title" className="min-w-0 rounded-md border border-line bg-surface-1 px-5 pt-4 pb-5">
          <h2 id="mail-title" className="mb-4 text-[0.9rem] font-semibold text-ink-1">E-mails</h2>
          <div className="flex flex-col divide-y divide-line-soft">
            <div className="flex items-start justify-between gap-4 pb-4">
              <div>
                <p className="text-[0.85rem] text-ink-1">Envoyer les e-mails</p>
                <p className="mt-0.5 text-[0.78rem] text-ink-3">
                  {draft.enabled ? "Bilan du matin et mails immédiats." : "Rien ne part. Le bandeau du cockpit suit quand même les règles ci-dessous."}
                  {" "}
                  {draft.enabled === defaults.mail.enabled
                    ? `Comme la variable OPS_DIGEST_ENABLED (${defaults.mail.enabled ? "1" : "absente"}).`
                    : "Réglé ici, la variable OPS_DIGEST_ENABLED ne compte plus."}
                </p>
              </div>
              <Toggle checked={draft.enabled} onChange={(v) => set("enabled", v)} label="Envoyer les e-mails" />
            </div>

            <div className="flex flex-col gap-1.5 py-4">
              <label htmlFor="mail-to" className="text-[0.85rem] text-ink-1">Destinataire</label>
              <input
                id="mail-to"
                type="email"
                autoComplete="email"
                spellCheck={false}
                value={draft.to}
                placeholder={fallbackTo ? `par défaut : ${fallbackTo}` : "aucune adresse par défaut"}
                onChange={(e) => set("to", e.target.value)}
                aria-invalid={invalid === "to" || bad === "to"}
                aria-describedby="mail-to-hint"
                className={cn(inputCls, "h-9 w-full max-w-[22rem] font-sans")}
              />
              <p id="mail-to-hint" className="text-[0.78rem] text-ink-3">
                {draft.to.trim()
                  ? "Réglé ici. Vide : retour à l'adresse par défaut."
                  : fallbackTo ? `Vide : ${fallbackTo} (${fallbackSource}).` : "Aucune adresse par défaut (ni OPS_DIGEST_TO ni adresse des alertes du propriétaire) : rien ne peut partir."}
              </p>
            </div>

            <div className="flex flex-col gap-2 py-4">
              <span className="text-[0.85rem] text-ink-1">Bilan du matin</span>
              <Segmented<Digest>
                className="self-start"
                label="Bilan du matin"
                size="sm"
                value={draft.digest}
                onChange={(v) => set("digest", v)}
                options={[{ value: "daily", label: "Tous les jours" }, { value: "alerts", label: "S'il y a une alerte" }]}
              />
              <p className="text-[0.78rem] text-ink-3">
                {draft.digest === "daily"
                  ? "Chaque matin : alertes et chiffres des dernières 24 h (jobs, coûts, marges, durées)."
                  : "Seulement les matins où une règle est allumée."}
                {" "}Le lundi, le bilan de la semaine part toujours.
              </p>
              <div className="mt-1 flex flex-wrap items-center gap-x-5 gap-y-2 text-[0.82rem]">
                <span className="inline-flex items-center gap-1.5">
                  <label htmlFor="mail-hour" className="text-ink-3">à</label>
                  <select
                    id="mail-hour"
                    value={draft.hour}
                    onChange={(e) => set("hour", e.target.value)}
                    aria-invalid={invalid === "hour"}
                    className={cn(inputCls, "w-[4.5rem]")}
                  >
                    {Array.from({ length: 24 }, (_, h) => <option key={h} value={String(h)}>{`${h} h`}</option>)}
                  </select>
                  <span className="text-ink-3">heure de Zurich</span>
                </span>
              </div>
            </div>

            <div className="flex flex-col gap-1.5 pt-4">
              <span className="text-[0.85rem] text-ink-1">Mail immédiat</span>
              <p className="text-[0.78rem] text-ink-3">
                Les règles cochées « immédiat » préviennent dès qu&apos;elles s&apos;allument (contrôle toutes les 10 min), regroupées dans un seul mail.
              </p>
              <span className="mt-1 inline-flex items-center gap-1.5 text-[0.82rem]">
                <label htmlFor="mail-silence" className="text-ink-3">puis silence pendant</label>
                <input
                  id="mail-silence"
                  inputMode="numeric"
                  value={draft.silence}
                  onChange={(e) => set("silence", e.target.value)}
                  aria-invalid={invalid === "silenceHours" || bad === "silenceHours"}
                  aria-describedby="mail-silence-hint"
                  className={cn(inputCls, "w-14 text-right")}
                />
                <span className="text-ink-3">h par règle</span>
                <span id="mail-silence-hint" className="sr-only">De 1 à 72 heures.</span>
              </span>
            </div>
          </div>
          {draft.enabled && !effectiveTo && (
            <p role="note" className="mt-4 text-[0.78rem] text-warning">E-mails allumés sans destinataire : rien ne partira.</p>
          )}
        </section>
        {aside}
      </div>

      <section aria-labelledby="rules-title" className="min-w-0 rounded-md border border-line bg-surface-1 px-5 pt-4 pb-2">
        <div className="mb-1 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <div className="flex items-center gap-1.5">
            <h2 id="rules-title" className="text-[0.9rem] font-semibold text-ink-1">Règles</h2>
            {stateSource}
          </div>
          <p className="text-[0.75rem] text-ink-3">Mêmes seuils pour le bandeau du cockpit, la page santé, le bilan et le mail immédiat.</p>
        </div>
        {state === null && <p role="note" className="mb-2 text-[0.78rem] text-warning">État en direct illisible pour l&apos;instant : les réglages restent modifiables.</p>}
        {/* En-têtes visuels seulement : chaque champ et chaque interrupteur porte son nom complet. */}
        <div aria-hidden="true" className={cn("hidden gap-4 border-b border-line py-2 text-[0.72rem] text-ink-3 lg:grid", RULE_GRID)}>
          <span>Règle</span>
          <span>Maintenant</span>
          <span>Seuil</span>
          <span className="text-center">Immédiat</span>
          <span className="text-center">Active</span>
        </div>
        <ul className="divide-y divide-line-soft">
          {RULES.map((rule) => {
            const spec = RULE_SPEC[rule];
            const muted = draft.muted.includes(rule);
            const live = state?.[rule];
            return (
              // scroll-mb : une ligne amenée au clavier ne se cache pas sous la barre d'enregistrement.
              <li key={rule} className={cn("grid scroll-mb-24 grid-cols-2 gap-x-4 gap-y-2 py-3 lg:items-center", RULE_GRID)}>
                {/* Règle coupée : tout s'estompe sauf l'interrupteur qui la rallume. */}
                <div className={cn("col-span-2 min-w-0 lg:col-span-1", muted && "opacity-55")}>
                  <p className="text-[0.85rem] text-ink-1">{RULE_LABELS[rule]}</p>
                  <p className="text-[0.75rem] text-ink-3">{spec.what}</p>
                </div>
                <div className={cn("col-span-2 min-w-0 text-[0.78rem] lg:col-span-1", muted && "opacity-55")}>
                  {!live ? (
                    <span className="text-ink-3">Non vérifié</span>
                  ) : live.unmeasured && !live.firing ? (
                    <span className="flex flex-col">
                      <span className={live.unmeasured.unreadable ? "text-warning" : "text-ink-3"}>{live.unmeasured.unreadable ? "Non vérifié" : "Non mesuré"}</span>
                      <span className="text-ink-3">{live.unmeasured.why}</span>
                    </span>
                  ) : live.firing ? (
                    <span className="flex flex-col">
                      <span className="inline-flex items-center gap-1.5 font-medium text-warning">
                        <span aria-hidden="true" className="size-1.5 rounded-full bg-warning" />
                        {muted ? "Allumée, mais coupée" : "Allumée"}
                      </span>
                      {live.text && <span className="line-clamp-2 text-ink-3" title={live.text}>{live.text}</span>}
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1.5 text-ink-3">
                      <span aria-hidden="true" className="size-1.5 rounded-full bg-ink-4" />
                      {muted ? "Coupée" : "Calme"}
                    </span>
                  )}
                </div>
                <div className={cn("col-span-2 flex flex-wrap items-center gap-x-4 gap-y-2 text-[0.8rem] lg:col-span-1", muted && "opacity-55")}>
                  {spec.fields.length ? spec.fields.map((field) => fieldInput(field, rule)) : <span className="text-ink-3">{spec.fixed}</span>}
                </div>
                <div className={cn("flex items-center gap-2 lg:justify-center", muted && "opacity-55")}>
                  <Toggle checked={draft.instant.includes(rule)} disabled={muted} onChange={(v) => toggleRule("instant", rule, v)} label={`Mail immédiat : ${RULE_LABELS[rule]}`} />
                  <span aria-hidden="true" className="text-[0.75rem] text-ink-3 lg:hidden">Immédiat</span>
                </div>
                <div className="flex items-center gap-2 lg:justify-center">
                  <Toggle className="switch-quiet" checked={!muted} onChange={(v) => toggleRule("muted", rule, !v)} label={`Règle active : ${RULE_LABELS[rule]}`} />
                  <span aria-hidden="true" className="text-[0.75rem] text-ink-3 lg:hidden">Active</span>
                </div>
              </li>
            );
          })}
        </ul>
      </section>

      {/* Collée en bas d'écran seulement quand il y a quelque chose à enregistrer. */}
      <div className={cn("-mx-1 flex flex-wrap items-center justify-between gap-3 rounded-md border border-line-strong bg-surface-2 px-4 py-3", (dirty || status?.tone === "error") && "sticky bottom-0 z-10")}>
        <p role="status" className={cn("min-w-0 flex-1 text-[0.8rem]", status?.tone === "error" ? "text-danger-hi" : status ? "text-ink-2" : "text-ink-3")}>
          {status?.text ?? (dirty ? "Modifications non enregistrées." : "Aucune modification.")}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          {confirmReset ? (
            <>
              <span className="text-[0.78rem] text-ink-2">Tout rendre aux variables ?</span>
              <Button type="button" variant="ghost" size="sm" onClick={() => setConfirmReset(false)}>Non</Button>
              <Button type="button" variant="secondary" size="sm" onClick={reset} disabled={busy}>Oui, revenir aux défauts</Button>
            </>
          ) : (
            <Button type="button" variant="ghost" size="sm" onClick={() => setConfirmReset(true)} disabled={busy}>Revenir aux défauts</Button>
          )}
          {dirty && (
            <Button type="button" variant="ghost" size="sm" onClick={() => { setDraft(draftOf(settings)); setStatus(null); setInvalid(null); }} disabled={busy}>
              Annuler
            </Button>
          )}
          <Button type="submit" variant="primary" size="sm" loading={busy} disabled={!dirty || busy}>Enregistrer</Button>
        </div>
      </div>
    </form>
  );
}
