"use client";

import { useTranslations } from "use-intl/react";
import { useFmt } from "@/lib/i18n/use-fmt";
import type { ToReviewView } from "@/lib/method/folder-view";
import { NoteBlocks } from "./NoteBlocks";

/** Au-delà, la liste arrive repliée : la page de révision reste lisible, un clic la déroule. */
export const TO_REVIEW_OPEN_MAX_CHARS = 1_500;

/**
 * La liste « à revoir » de l'étudiant, telle que Cortex en a la copie (page de révision) : rendue par NoteBlocks
 * (md-blocks, jamais de HTML brut), avec le nom du fichier et la date de la copie. Repliable (<details>, sans script) ;
 * ouverte d'office quand elle est courte. Rien du tout quand il n'y a pas de liste : l'appelant ne la monte pas.
 */
export function ToReviewPanel({ toReview, language }: { toReview: ToReviewView; language?: string }) {
  const t = useTranslations("revisionPage");
  const f = useFmt();
  return (
    <details className="card mb-4" open={toReview.chars <= TO_REVIEW_OPEN_MAX_CHARS} data-testid="to-review">
      <summary className="flex cursor-pointer flex-wrap items-baseline gap-x-3 gap-y-1 px-4 py-3">
        <h2 className="text-[15px] font-semibold text-ink-1">{t("toReviewTitle")}</h2>
        <span className="min-w-0 break-words text-xs text-ink-3">
          {t("toReviewStamp", { file: toReview.path, when: f.dateTime(toReview.updated_at) })}
        </span>
      </summary>
      <div className="max-w-full overflow-x-auto px-4 pb-4" lang={language}>
        <NoteBlocks blocks={toReview.blocks} />
      </div>
    </details>
  );
}
