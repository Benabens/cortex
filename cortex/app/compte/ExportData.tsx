import { Download } from "lucide-react";
import { getT } from "@/lib/i18n/server";
import { section, sectionHint, sectionTitle, standaloneLink } from "./section";

/**
 * Portabilité : un lien direct vers l'archive (le serveur répond en pièce
 * jointe, en flux). Pas d'état client : le navigateur gère le téléchargement.
 *
 * Un <a> simple, jamais un <Link> ni un <Button href> : Next précharge un <Link> dès qu'il
 * approche de l'écran, ce qui lançait un export sans clic (réponse en flux jamais lue, donc
 * jamais terminée, et un export du jour compté). Garde-fou : tests/ui-api-links.test.ts.
 */
export async function ExportData() {
  const t = await getT("account");
  return (
    <section className={section} aria-labelledby="export-title">
      <div className="grid gap-1">
        <h2 id="export-title" className={sectionTitle}>{t("export.title")}</h2>
        <p className={sectionHint}>{t("export.description")}</p>
      </div>
      <a href="/api/account/export" className={standaloneLink}>
        <Download className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
        {t("export.button")}
      </a>
    </section>
  );
}
