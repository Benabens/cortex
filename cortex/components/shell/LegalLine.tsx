import { useTranslations } from "use-intl/react";
import type { LegalLinks } from "@/lib/legal";
import { cn } from "@/lib/ux/cn";

/** Lien de la ligne légale : discret, et 44 px de cible au doigt. */
const legalLink =
  "underline-offset-2 transition-colors duration-quick hover:text-ink-2 hover:underline " +
  "pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:min-w-11 pointer-coarse:items-center";

/**
 * Textes légaux et contact, au pied de chaque page de la coquille, /compte compris. La section
 * crédits ne les répète pas : elle lie déjà les CGV et les remboursements là où on les accepte.
 */
export function LegalLine({ legal, english, contact, className }: { legal: LegalLinks; english?: string | null; contact?: string; className?: string }) {
  const t = useTranslations("account.billing");
  const items: Array<[string, string | null]> = [
    [t("terms"), legal.terms],
    [t("privacy"), legal.privacy],
    [t("refunds"), legal.refund],
    [t("legalNotice"), legal.notice],
  ];
  const present = items.filter(([, href]) => href);
  if (!present.length && !contact) return null;
  return (
    <p className={cn("flex flex-wrap gap-x-4 gap-y-1 text-[0.75rem] text-ink-4 pointer-coarse:gap-y-0", className)}>
      {present.map(([label, href]) => (
        <a key={label} href={href!} target="_blank" rel="noreferrer" className={legalLink}>{label}</a>
      ))}
      {present.length > 0 && english && (
        <a href={english} hrefLang="en" lang="en" target="_blank" rel="noreferrer" className={legalLink}>{t("englishVersion")}</a>
      )}
      {contact && <a href={`mailto:${contact}`} className={legalLink}>{t("contact")}</a>}
    </p>
  );
}
