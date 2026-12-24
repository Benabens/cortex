"use client";

import { useState } from "react";
import { Check, Link2 } from "lucide-react";
import { useTranslations } from "use-intl/react";
import { Button } from "@/components/ui/Button";

/** Copie l'adresse du résultat, sans `?lang=` : chacun le lit dans sa langue. */
export function CopyLink() {
  const t = useTranslations("examTopics");
  const [copied, setCopied] = useState(false);
  return (
    <Button
      type="button"
      variant="secondary"
      onClick={async () => {
        const url = `${window.location.origin}${window.location.pathname}`;
        await navigator.clipboard?.writeText(url).then(() => setCopied(true), () => setCopied(false));
        setTimeout(() => setCopied(false), 2500);
      }}
    >
      {copied ? <Check aria-hidden className="size-4 text-accent-hi" strokeWidth={2} /> : <Link2 aria-hidden className="size-4" strokeWidth={2} />}
      <span aria-live="polite">{copied ? t("copied") : t("copyLink")}</span>
    </Button>
  );
}
