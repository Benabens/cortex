"use client";

import { Check, Minus, X } from "lucide-react";
import { useTranslations } from "use-intl/react";
import { MathText } from "@/components/ui/MathText";
import { ProgressBar, Skeleton } from "@/components/ui/primitives";
import { useFmt } from "@/lib/i18n/use-fmt";
import { cn } from "@/lib/ux/cn";
import styles from "./exam.module.css";

/** Sort d'une option une fois la copie corrigée : la bonne, le choix faux, ou les autres. */
export type ChoiceVerdict = "right" | "wrong" | "idle";

/**
 * Une option de réponse : grande cible, lettre dans une pastille (ronde = un seul choix, carrée =
 * cases à cocher), sélection en bleu. Après correction, la bonne réponse reste bleue avec une
 * coche, le choix faux passe au rouge avec une croix et, s'il y en a une, l'idée fausse dessous.
 *
 * Le bouton garde la classe `inset` et `aria-pressed`, et reste l'enfant direct du conteneur
 * d'options de sa question : le banc et les tests e2e retrouvent les options par là.
 */
export function ChoiceOption({
  letter,
  text,
  picked,
  multi = false,
  verdict,
  misconception,
  language,
  disabled,
  onSelect,
}: {
  letter: string;
  text: string;
  picked: boolean;
  multi?: boolean;
  verdict?: ChoiceVerdict;
  misconception?: string;
  language?: string;
  disabled: boolean;
  onSelect: () => void;
}) {
  const t = useTranslations("examChoice");
  return (
    <button
      type="button"
      onClick={onSelect}
      disabled={disabled}
      aria-pressed={picked}
      data-state={verdict}
      // `inset` n'habille rien : c'est le repère par lequel les captures de contrôle trouvent les options.
      className={cn("inset", styles.option)}
    >
      <span className={styles.mark} data-multi={multi ? "" : undefined}>
        {letter}
      </span>
      <span className={styles.optionBody}>
        <span lang={language}>
          <MathText text={text} />
        </span>
        {misconception && (
          <span className={styles.misconception}>
            <span lang={language}>
              <MathText text={misconception} />
            </span>
          </span>
        )}
      </span>
      {verdict === "right" && (
        <>
          <Check className={styles.optionIcon} data-tone="right" strokeWidth={2.25} aria-hidden="true" />
          <span className="sr-only">{t("correct")}</span>
        </>
      )}
      {verdict === "wrong" && (
        <>
          <X className={styles.optionIcon} data-tone="wrong" strokeWidth={2.25} aria-hidden="true" />
          <span className="sr-only">{t("wrong")}</span>
        </>
      )}
    </button>
  );
}

/**
 * Avancement de la copie, collé sous la barre du haut pendant qu'on répond : le décompte déjà
 * affiché près du bouton de correction, et sa barre. Rien à montrer sans question à cocher.
 */
export function ExamProgress({ answered, total, text }: { answered: number; total: number; text: string }) {
  if (total <= 0) return null;
  return (
    <div className={styles.progress}>
      <span aria-hidden="true">{text}</span>
      <ProgressBar value={answered / total} label={text} thin className="min-w-0 flex-1" />
    </div>
  );
}

/**
 * Note d'une question corrigée : bleu si tout est juste, ambre si une partie, rouge sinon. L'état
 * est porté par l'icône et un fond teinté ; le chiffre reste à l'encre, lisible dans les deux thèmes.
 */
export function PointsBadge({ points, max, state }: { points: number; max: number; state: "ok" | "partial" | "ko" }) {
  const f = useFmt();
  const Icon = state === "ok" ? Check : state === "partial" ? Minus : X;
  return (
    <span className={styles.points} data-state={state}>
      <Icon strokeWidth={2.25} aria-hidden="true" />
      {f.number(points)} / {f.number(max)}
    </span>
  );
}

/** Score final : les points, leur part en pourcentage et la même part en barre. */
export function ScoreSummary({ score, total, hint }: { score: number; total: number; hint: string }) {
  const f = useFmt();
  const ratio = total ? score / total : 0;
  // `f.tag` : la même balise de langue que les autres nombres de l'app (fr-FR, en-GB).
  const percent = new Intl.NumberFormat(f.tag, { style: "percent", maximumFractionDigits: 0 }).format(ratio);
  return (
    <div className={cn("d2-card rise-in", styles.score)}>
      <div className={styles.scoreTop}>
        <p className={styles.scoreFigure}>
          {f.number(score)} <span>/ {f.number(total)}</span>
        </p>
        <p className={styles.scorePct}>{percent}</p>
      </div>
      <ProgressBar value={ratio} />
      <p className={styles.scoreHint}>{hint}</p>
    </div>
  );
}

/** Squelette de la copie : le titre, la description, puis une question et ses options. */
export function ExamSkeleton({ label }: { label?: string }) {
  return (
    <div className={styles.exam} role={label ? "status" : undefined} aria-label={label}>
      <div className={cn(styles.column, "grid grid-cols-1 gap-3")}>
        <Skeleton className="h-6 w-52 max-w-full" />
        <Skeleton className="h-4 w-80 max-w-full" />
        <Skeleton className="mt-8 h-4 w-32" />
        <Skeleton className="h-5 w-full" />
        <Skeleton className="h-5 w-3/4" />
        <div className="mt-2 grid gap-2">
          {[0, 1, 2, 3].map((row) => (
            <Skeleton key={row} className="h-12 w-full rounded-sm" />
          ))}
        </div>
      </div>
    </div>
  );
}
