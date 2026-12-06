// i18n-allow-file: console interne du seul propriétaire (404 pour tout autre compte), en français
/**
 * CONSOLE ADMIN — les pages de la console : une seule table pour la barre latérale (client) et les
 * titres des pages (serveur).
 */
import { Activity, Banknote, Bell, Database, Funnel, Gauge, Repeat, Shapes, Users } from "lucide-react";

/** `key` : la lettre qui suit « g » au clavier ; `period` : la page a la barre de période. */
export const ADMIN_NAV = [
  { href: "/admin", label: "Cockpit", icon: Gauge, key: "c", period: true },
  { href: "/admin/revenus", label: "Revenus et coûts", icon: Banknote, key: "r", period: true },
  { href: "/admin/acquisition", label: "Acquisition", icon: Funnel, key: "a", period: true },
  { href: "/admin/retention", label: "Rétention", icon: Repeat, key: "t", period: true },
  { href: "/admin/produit", label: "Produit", icon: Shapes, key: "p", period: true },
  { href: "/admin/comptes", label: "Comptes", icon: Users, key: "u", period: false },
  { href: "/admin/sante", label: "Santé", icon: Activity, key: "s", period: true },
  { href: "/admin/alertes", label: "Alertes", icon: Bell, key: "l", period: false },
  { href: "/admin/donnees", label: "Données", icon: Database, key: "d", period: false },
] as const;

export type AdminPath = (typeof ADMIN_NAV)[number]["href"];

export const adminTitle = (href: AdminPath): string => ADMIN_NAV.find((n) => n.href === href)!.label;
