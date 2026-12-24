import { ArrivalFrame } from "@/components/arrivee/ArrivalFrame";
import { LOCALES, LOCALE_NAMES, type Locale } from "@/lib/i18n/locale";
import { getT } from "@/lib/i18n/server";

/**
 * Cadre des pages de l'outil gratuit : celui des pages hors coquille, le logotype menant à la
 * vitrine, et la langue en liens `?lang=` (pas le sélecteur de l'app) : chaque version a son
 * adresse, lisible par un moteur sans cookie.
 */
export async function ToolFrame({
  locale,
  home,
  dots = false,
  children,
}: {
  locale: Locale;
  home: string;
  /** Champ de points : la page d'accueil de l'outil seulement, pas la page de résultat. */
  dots?: boolean;
  children: React.ReactNode;
}) {
  const t = await getT("locale");
  return (
    <ArrivalFrame
      dots={dots}
      brandHref={home}
      aside={
        <nav aria-label={t("label")} className="-mr-2 flex items-center gap-1">
          {LOCALES.map((l) => (
            <a
              key={l}
              href={`?lang=${l}`}
              hrefLang={l}
              lang={l}
              aria-current={l === locale ? "true" : undefined}
              className="inline-flex min-h-11 items-center rounded-xs px-2 text-[0.8125rem] text-ink-3 underline decoration-line-strong underline-offset-[0.22em] transition-colors duration-quick hover:text-ink-1 aria-[current]:font-medium aria-[current]:text-ink-1 aria-[current]:no-underline"
            >
              {LOCALE_NAMES[l]}
            </a>
          ))}
        </nav>
      }
    >
      {children}
    </ArrivalFrame>
  );
}
