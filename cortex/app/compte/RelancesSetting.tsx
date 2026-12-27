"use client";

import { useRef, useState } from "react";
import { useTranslations } from "use-intl/react";
import { postRelancesPatch, useRecordTimeZone } from "@/lib/relances/student-client";
import type { StudentPrefsView } from "@/lib/relances/student-prefs";
import { checkBox, checkRow, note, section, sectionHint, sectionTitle } from "./section";

type Choice = "reminders" | "tips" | "offers";
type Status = "idle" | "saved" | "failed";

/**
 * E-mails de relance : trois choix, cochés = « je reçois ». Les rappels et les conseils sont reçus par défaut,
 * les offres jamais sans accord. Chaque case s'enregistre tout de suite (le moteur relit avant chaque envoi) et le
 * résultat est annoncé au lecteur d'écran. Le mail de service et celui de résiliation ne se refusent pas.
 */
export function RelancesSetting({ initial }: { initial: StudentPrefsView }) {
  const t = useTranslations("account.relances");
  // Offres : cochée si le moteur en enverrait vraiment (accord, ou client) et qu'il n'y a pas de refus.
  const [on, setOn] = useState<Record<Choice, boolean>>({
    reminders: !initial.remindersOff,
    tips: !initial.tipsOff,
    offers: !initial.offersOff && (initial.offersOptIn || initial.paid),
  });
  const [status, setStatus] = useState<Status>("idle");
  // Les envois partent l'un après l'autre (jamais deux en vol) : le serveur garde le dernier clic. Une case
  // qui échoue revient à sa dernière valeur confirmée, sauf si un clic plus récent l'a déjà changée.
  const queue = useRef<Promise<void>>(Promise.resolve());
  const confirmed = useRef<Record<Choice, boolean>>({ ...on });
  const latest = useRef<Record<Choice, number>>({ reminders: 0, tips: 0, offers: 0 });
  const seq = useRef(0);
  useRecordTimeZone(initial.timezone);

  const change = (choice: Choice, value: boolean) => {
    const mine = ++seq.current;
    latest.current[choice] = mine;
    setOn((s) => ({ ...s, [choice]: value }));
    const body =
      choice === "reminders" ? { remindersOff: !value }
      : choice === "tips" ? { tipsOff: !value }
      : value ? { offersOptIn: true, offersOff: false } : { offersOptIn: false, offersOff: true };
    queue.current = queue.current.then(async () => {
      const ok = await postRelancesPatch(body);
      if (ok) confirmed.current[choice] = value;
      else if (latest.current[choice] === mine) setOn((s) => ({ ...s, [choice]: confirmed.current[choice] }));
      if (mine === seq.current) setStatus(ok ? "saved" : "failed");
    });
  };

  const rows: Array<{ id: Choice; label: string; hint: string }> = [
    { id: "reminders", label: t("reminders"), hint: t("remindersHint") },
    { id: "tips", label: t("tips"), hint: t("tipsHint") },
    { id: "offers", label: t("offers"), hint: initial.paid ? t("offersHintPaid") : t("offersHint") },
  ];

  return (
    <section id="relances" className={section} aria-labelledby="relances-heading">
      <div className="grid gap-1">
        <h2 id="relances-heading" className={sectionTitle}>{t("title")}</h2>
        <p className={sectionHint}>{t("description")}</p>
      </div>
      <div className="grid gap-3">
        {rows.map((r) => (
          <div key={r.id} className={checkRow}>
            <input
              id={`relances-${r.id}`}
              type="checkbox"
              className={checkBox}
              checked={on[r.id]}
              aria-describedby={`relances-${r.id}-hint`}
              onChange={(e) => change(r.id, e.target.checked)}
            />
            <div className="grid gap-0.5">
              <label htmlFor={`relances-${r.id}`} className="text-[0.8125rem] leading-[1.4] text-ink-1">{r.label}</label>
              <p id={`relances-${r.id}-hint`} className={note}>{r.hint}</p>
            </div>
          </div>
        ))}
      </div>
      <p className={note}>{t("service")}</p>
      <p role="status" aria-live="polite" className={status === "failed" ? "text-[0.8125rem] text-danger-hi" : note}>
        {status === "saved" ? t("saved") : status === "failed" ? t("failed") : ""}
      </p>
    </section>
  );
}
