// i18n-allow-file: console interne du seul propriétaire (404 pour tout autre compte), en français
/**
 * CONSOLE ADMIN — les pages de la console : une seule table pour la barre latérale (client) et les
 * titres des pages (serveur).
 */
import { Activity, Banknote, Bell, Funnel, Gauge, Repeat, Shapes, Users } from "lucide-react";

export const ADMIN_NAV = [
  { href: "/admin", label: "Cockpit", icon: Gauge },
  { href: "/admin/revenus", label: "Revenus et coûts", icon: Banknote },
  { href: "/admin/acquisition", label: "Acquisition", icon: Funnel },
  { href: "/admin/retention", label: "Rétention", icon: Repeat },
  { href: "/admin/produit", label: "Produit", icon: Shapes },
  { href: "/admin/comptes", label: "Comptes", icon: Users },
  { href: "/admin/sante", label: "Santé", icon: Activity },
  { href: "/admin/alertes", label: "Alertes", icon: Bell },
] as const;

export type AdminPath = (typeof ADMIN_NAV)[number]["href"];

export const adminTitle = (href: AdminPath): string => ADMIN_NAV.find((n) => n.href === href)!.label;
