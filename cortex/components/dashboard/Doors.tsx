import { ChevronRight } from "lucide-react";
import { Row, SectionHeader } from "@/components/ui/primitives";
import { useTranslations } from "use-intl/react";

/**
 * Les portes : au plus deux lignes vers les écrans qui ont vraiment quelque chose en attente.
 * Jamais une jauge ni un badge rouge : leur contenu vit sur leur page, ici on ouvre la porte.
 * Rien à signaler : le composant ne rend rien (pas de « 0 » à contempler).
 */
export function Doors({ weaknessCount, reviewsDue }: { weaknessCount: number; reviewsDue: number }) {
  const t = useTranslations("dashboard");
  const doors: { href: string; label: string }[] = [];
  if (weaknessCount > 0) doors.push({ href: "/faiblesses", label: t("weaknesses", { count: weaknessCount }) });
  if (reviewsDue > 0) doors.push({ href: "/entrainement", label: t("reviews", { count: reviewsDue }) });
  if (doors.length === 0) return null;

  return (
    <nav aria-label={t("otherPending")}>
      <SectionHeader title={t("otherPending")} />
      <ul className="divide-y divide-line border-y border-line">
        {doors.map((d) => (
          <li key={d.href}>
            <Row href={d.href} className="group">
              <span className="min-w-0 flex-1 text-ink-1">{d.label}</span>
              <ChevronRight className="size-4 shrink-0 text-ink-3 transition-colors duration-quick group-hover:text-accent-hi" strokeWidth={1.75} aria-hidden="true" />
            </Row>
          </li>
        ))}
      </ul>
    </nav>
  );
}
