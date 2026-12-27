"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
import { StatusLine } from "@/components/ui/Notice";
import { Select } from "@/components/ui/primitives";
import { useLocale, useTranslations } from "use-intl/react";
import { useFmt } from "@/lib/i18n/use-fmt";
import { body, note, section, sectionHint, sectionTitle } from "./section";

export type Purchase = { id: string; type: "pack" | "subscription"; item?: "methode" | "pass"; purchasedAt: string; label: string };

/** Clé du libellé d'un achat : la méthode à vie a le sien, le reste suit son régime (pack, abonnement). */
const labelKey = (p: Purchase) => `purchaseType.${p.item ?? p.type}` as const;

export function WithdrawalForm({ initialPurchases = [], initialSelected = "", initialConfirming = false }: { initialPurchases?: Purchase[]; initialSelected?: string; initialConfirming?: boolean } = {}) {
  const t = useTranslations("account.withdrawal");
  const locale = useLocale();
  const f = useFmt();
  const [purchases, setPurchases] = useState<Purchase[]>(initialPurchases);
  const [selected, setSelected] = useState(initialSelected);
  const [confirming, setConfirming] = useState(initialConfirming);
  const [busy, setBusy] = useState(false);
  const [receipt, setReceipt] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { void fetch("/api/account/withdrawal").then(async (r) => {
    if (!r.ok) throw new Error(t("errorStatus", { status: r.status }));
    return r.json();
  }).then((d) => setPurchases(d.purchases ?? [])).catch(() => setError(t("loadFailed"))); }, [t]);
  const chosen = purchases.find((p) => `${p.type}:${p.id}` === selected);
  const submit = async () => {
    if (!chosen || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/account/withdrawal", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ type: chosen.type, purchaseId: chosen.id, confirm: true }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? t("sendFailed"));
      setReceipt(data.requestedAt);
    } catch (e) {
      setError(e instanceof Error ? e.message : t("sendRetry"));
    } finally {
      setBusy(false);
    }
  };
  if (!purchases.length && !receipt && !error) return null;
  return (
    <section className={section} aria-labelledby="withdrawal-title">
      <h2 id="withdrawal-title" className={sectionTitle}>{t("title")}</h2>
      {receipt ? <p role="status" className={body}>{t("receipt", { date: f.dateTime(receipt) })}</p> : !confirming ? <>
        <p className={sectionHint}>{t("hint")}</p>
        <div className="max-w-[30rem]">
          <Select aria-label={t("purchaseLabel")} value={selected} onChange={(e) => setSelected(e.target.value)}>
            <option value="">{t("choose")}</option>
            {purchases.map((p) => <option key={`${p.type}:${p.id}`} value={`${p.type}:${p.id}`}>{t("option", { label: t(labelKey(p)), date: f.date(p.purchasedAt) })}</option>)}
          </Select>
        </div>
        <Button className="w-fit" size="sm" disabled={!chosen} onClick={() => setConfirming(true)}>{t("continue")}</Button>
      </> : <>
        <p className={`${body} max-w-[46rem]`}>{t("confirm", { label: chosen ? t(labelKey(chosen)) : "" })}</p>
        {/* Le résumé garde sa balise nue (le test de rendu la lit telle quelle) : il est habillé depuis son parent. */}
        {locale === "en" && <><p className={note}>{t("binding")}</p><details className={`${note} max-w-[46rem] [&>summary]:cursor-pointer pointer-coarse:[&>summary]:py-3`}><summary>{t("frenchVersion")}</summary><p className="mt-2" lang="fr">{t("frenchLegal", { label: chosen!.label })}</p></details></>}
        <div className="flex flex-wrap gap-2"><Button size="sm" loading={busy} onClick={() => void submit()}>{t("submit")}</Button><Button size="sm" variant="secondary" disabled={busy} onClick={() => setConfirming(false)}>{t("back")}</Button></div>
      </>}
      {error && <StatusLine tone="error">{error}</StatusLine>}
    </section>
  );
}
