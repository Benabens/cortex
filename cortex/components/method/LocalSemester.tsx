"use client";

import { useEffect, useMemo, useState } from "react";
import { useTranslations } from "use-intl/react";
import { NoteBlocks } from "@/components/method/NoteBlocks";
import { Button } from "@/components/ui/Button";
import { MathText } from "@/components/ui/MathText";
import { readLocalSemester, type LocalSemester as Semester } from "@/lib/local-folder";
import { parseMarkdown } from "@/lib/method/md-blocks";
import { useLocalFolder } from "./useLocalFolder";

/**
 * Le semestre depuis le dossier de l'ordinateur (local-first) : le plan du jour que la tâche de nuit écrit en tête
 * de `Cortex/README.md`, et la dernière entrée d'avancement de chaque cours. Lu dans le navigateur, rien n'est
 * envoyé. Le dossier se connecte sur la page Dossier matière ; ici, seulement le relire ou en rouvrir l'accès.
 */
export function LocalSemester() {
  const t = useTranslations("folder.local");
  const { state, reopen } = useLocalFolder(true);
  const [data, setData] = useState<Semester | null>(null);
  const dir = state.kind === "ready" ? state.dir : null;

  useEffect(() => {
    if (!dir) return;
    let alive = true;
    void readLocalSemester(dir).then((s) => { if (alive) setData(s); }, () => {});
    return () => { alive = false; };
  }, [dir]);

  const plan = useMemo(() => (data?.plan ? parseMarkdown(data.plan) : null), [data]);

  if (state.kind === "prompt") {
    return (
      <div className="flex flex-wrap items-center gap-3 rounded-lg border border-line bg-surface-2/40 px-4 py-3">
        <p className="text-[0.88rem] text-ink-2">{t("reopenBody")}</p>
        <Button size="sm" variant="secondary" onClick={() => void reopen()}>{t("reopenCta")}</Button>
      </div>
    );
  }
  if (!dir || !data || (!plan && data.courses.length === 0)) return null;
  return (
    <section className="d2-card flex flex-col gap-4 p-5 sm:p-6" aria-labelledby="local-semester-title">
      <div>
        <h2 id="local-semester-title" className="text-xl font-semibold text-ink-1">{t("semester.title")}</h2>
        <p className="mt-0.5 text-[0.8rem] text-ink-3">{t("semester.hint")}</p>
      </div>
      {plan && (
        <div>
          <h3 className="text-[0.85rem] font-medium text-ink-3">{t("semester.plan")}</h3>
          <div className="mt-2"><NoteBlocks blocks={plan} /></div>
        </div>
      )}
      {data.courses.length > 0 && (
        <ul className="flex flex-col divide-y divide-line">
          {data.courses.map((c) => (
            <li key={c.folder} className="flex flex-col gap-0.5 py-2.5">
              <span className="font-medium text-ink-1">{c.matiere && c.matiere !== c.folder ? `${c.matiere} · ${c.folder}` : c.folder}</span>
              <span className="text-[0.88rem] text-ink-2">
                {c.next ? <MathText text={t("semester.next", { next: c.next })} /> : c.progress ? <MathText text={c.progress.split("\n")[0].replace(/^##\s*/, "")} /> : t("semester.noProgress")}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
