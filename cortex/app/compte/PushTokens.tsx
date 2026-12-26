"use client";

import { useEffect, useState } from "react";
import { ChevronDown } from "lucide-react";
import { useTranslations } from "use-intl/react";
import { Button } from "@/components/ui/Button";
import { CopyButton } from "@/components/ui/CopyButton";
import { useFmt } from "@/lib/i18n/use-fmt";
import { Skeleton } from "@/components/ui/primitives";
import { PUSH_TOKEN_NAME_MAX } from "@/lib/push/config";
import type { PushToken } from "@/lib/push/tokens";
import { body, groupTitle, note, section, sectionHint, sectionTitle } from "./section";

const API = "/api/account/push-tokens";
type Created = PushToken & { token: string };

/**
 * Jetons personnels de `cortex push` (docs/PUSH.md) : en créer un pour cet ordinateur, le copier (il
 * n'est rendu qu'à sa création), voir quand il a servi, le révoquer.
 */
export function PushTokens({ install }: { install: string | null }) {
  const t = useTranslations("account.push");
  const [tokens, setTokens] = useState<PushToken[] | null>(null);
  const [created, setCreated] = useState<Created | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    fetch(API, { cache: "no-store" })
      .then((res) => (res.ok ? (res.json() as Promise<{ tokens: PushToken[] }>) : Promise.reject(new Error(String(res.status)))))
      .then((d) => { if (alive) setTokens(d.tokens); })
      .catch(() => { if (alive) setError(t("loadFailed")); });
    return () => { alive = false; };
  }, [t]);

  /** Un refus du serveur s'affiche avec sa phrase ; une panne, avec `fallback`. */
  const call = async (id: string, url: string, init: RequestInit, fallback: string, done: (body: unknown) => void) => {
    setBusy(id);
    setError(null);
    try {
      const res = await fetch(url, init);
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (res.ok) done(body);
      else setError(body.error ?? fallback);
    } catch {
      setError(fallback);
    } finally {
      setBusy(null);
    }
  };

  return (
    <PushTokensView
      install={install}
      tokens={tokens}
      created={created}
      error={error}
      busy={busy}
      onCreate={(name) => void call("create", API, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name }) }, t("createFailed"), (body) => {
        const { token, ...row } = body as Created;
        setCreated({ token, ...row });
        setTokens((list) => [row, ...(list ?? [])]);
      })}
      onRevoke={(id) => void call(id, `${API}?id=${encodeURIComponent(id)}`, { method: "DELETE" }, t("revokeFailed"), () => {
        setTokens((list) => (list ?? []).filter((x) => x.id !== id));
        setCreated((c) => (c?.id === id ? null : c));
      })}
      onDismiss={() => setCreated(null)}
    />
  );
}

export type PushTokensProps = {
  /** Ligne d'installation de la commande ; null quand l'instance ne connaît pas son adresse. */
  install: string | null;
  tokens: PushToken[] | null;
  created: Created | null;
  error: string | null;
  busy: string | null;
  onCreate: (name: string) => void;
  onRevoke: (id: string) => void;
  onDismiss: () => void;
};

export function PushTokensView({ install, tokens, created, error, busy, onCreate, onRevoke, onDismiss }: PushTokensProps) {
  const t = useTranslations("account.push");
  const f = useFmt();
  const [name, setName] = useState("");

  return (
    <section className={section} aria-labelledby="push-title">
      <div className="grid gap-1">
        <h2 id="push-title" className={sectionTitle}>{t("title")}</h2>
        <p className={sectionHint}>{t("description")}</p>
      </div>

      {created ? (
        <div className="grid gap-1 border-t border-line pt-3.5" role="status">
          <h3 className={groupTitle}>{t("createdTitle", { name: created.name })}</h3>
          <p className={body}>{t("once")}</p>
          <Code id="push-token" code={created.token} label={t("copyToken")} />
          <Steps install={install} />
          <Button size="sm" className="mt-4" onClick={onDismiss}>{t("dismiss")}</Button>
        </div>
      ) : (
        <form
          className="flex flex-col gap-2 sm:flex-row sm:items-end"
          onSubmit={(e) => { e.preventDefault(); if (name.trim()) { onCreate(name); setName(""); } }}
        >
          <div className="min-w-0 sm:w-72">
            <label htmlFor="push-name" className="block text-[0.8125rem] leading-[1.4] text-ink-2">{t("nameLabel")}</label>
            <input
              id="push-name"
              type="text"
              required
              maxLength={PUSH_TOKEN_NAME_MAX}
              autoComplete="off"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t("namePlaceholder")}
              className="mt-1.5 h-11 w-full rounded-md border border-line-strong bg-surface-2 px-3 text-base text-ink-1 outline-none placeholder:text-ink-3 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent sm:text-sm"
            />
          </div>
          <Button type="submit" loading={busy === "create"}>{t("create")}</Button>
        </form>
      )}

      {error && <p role="alert" className="text-[0.8125rem] leading-[1.5] text-danger-hi">{error}</p>}
      {!tokens && !error && (
        <div className="grid gap-2" role="status" aria-label={t("loading")} aria-busy="true">
          <Skeleton className="h-10 w-full" />
        </div>
      )}
      {tokens?.length === 0 && <p className="text-[0.8125rem] leading-[1.5] text-ink-3">{t("empty")}</p>}
      {!!tokens?.length && (
        <ul>
          {tokens.map((k) => (
            <li key={k.id} className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 border-t border-line py-3">
              <div className="grid min-w-0 gap-0.5">
                <div className="break-words text-[0.8125rem] font-medium leading-[1.4] text-ink-1">{k.name}</div>
                <div className={note}>
                  {[
                    t("createdOn", { date: f.date(k.createdAt) }),
                    k.lastUsedAt ? t("usedOn", { date: f.date(k.lastUsedAt) }) : t("neverUsed"),
                    t(k.expired ? "expiredOn" : "expiresOn", { date: f.date(k.expiresAt) }),
                  ].join(" · ")}
                </div>
              </div>
              <Button size="sm" variant="subtle" loading={busy === k.id} onClick={() => onRevoke(k.id)} aria-label={t("revokeNamed", { name: k.name })}>
                {t("revoke")}
              </Button>
            </li>
          ))}
        </ul>
      )}
      {!created && (
        <details className="group border-t border-line pt-1">
          <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 text-[0.8125rem] text-ink-2 hover:text-ink-1 [&::-webkit-details-marker]:hidden">
            {t("howTo")}
            <ChevronDown className="size-4 shrink-0 text-ink-3 transition-transform duration-150 group-open:rotate-180" strokeWidth={2} aria-hidden="true" />
          </summary>
          <Steps install={install} />
        </details>
      )}
    </section>
  );
}

/** Installer, se connecter, envoyer : les lignes exactes, dans l'ordre. */
function Steps({ install }: { install: string | null }) {
  const t = useTranslations("account.push");
  const steps = [
    ...(install ? [{ id: "push-install", text: t("install"), code: install, copy: t("copyInstall") }] : []),
    { id: "push-login", text: t("login"), code: "cortex login", copy: t("copyLogin") },
    { id: "push-send", text: t("send"), code: t("sendCommand"), copy: t("copySend") },
  ];
  return (
    <ol className="mt-4 flex flex-col gap-4">
      {steps.map((s, i) => (
        <li key={s.id}>
          <p className={`max-w-[46rem] ${body}`}><span className="font-medium text-ink-1">{i + 1}.</span> {s.text}</p>
          <Code id={s.id} code={s.code} label={s.copy} />
        </li>
      ))}
    </ol>
  );
}

function Code({ id, code, label }: { id: string; code: string; label: string }) {
  return (
    <div className="mt-2 flex items-start gap-2 rounded-lg border border-line bg-surface-2/60 p-2 pl-3">
      <pre id={id} className="min-w-0 flex-1 whitespace-pre-wrap py-1.5 [overflow-wrap:anywhere] font-mono text-[0.8rem] leading-relaxed text-ink-1"><code>{code}</code></pre>
      <CopyButton text={code} label={label} selectId={id} />
    </div>
  );
}
