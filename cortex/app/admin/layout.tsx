// i18n-allow-file: console interne du seul propriétaire (404 pour tout autre compte), en français
import { Suspense } from "react";
import { AdminSidebar, AdminTopbar } from "@/components/admin/AdminNav";
import { CommandPalette } from "@/components/admin/CommandPalette";
import { adminLinks } from "@/lib/admin/links";
import { requireAdminPage } from "@/lib/admin/page-gate";
import { todaysPresets } from "@/lib/admin/sql-presets";

export const dynamic = "force-dynamic";
export const metadata = { title: { default: "Console", template: "%s · Console" }, robots: { index: false, follow: false } };

/** Coquille de la console : hors coquille de l'app (components/shell/AppShell BARE_ROUTES), sa propre navigation. */
export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  await requireAdminPage();
  return (
    <div className="flex min-h-dvh bg-bg text-ink-1">
      <a href="#contenu" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded-sm focus:bg-surface-3 focus:px-3 focus:py-2 focus:text-[0.85rem]">
        Aller au contenu
      </a>
      <Suspense>
        <AdminSidebar tools={adminLinks()} />
      </Suspense>
      <div className="flex min-w-0 flex-1 flex-col">
        <Suspense>
          <AdminTopbar />
        </Suspense>
        <main id="contenu" tabIndex={-1} className="mx-auto w-full max-w-[90rem] min-w-0 flex-1 px-4 pt-6 pb-16 outline-none lg:px-10 lg:pt-8">
          {children}
        </main>
      </div>
      <Suspense>
        <CommandPalette tools={adminLinks()} presets={todaysPresets().map(({ id, title }) => ({ id, title }))} />
      </Suspense>
    </div>
  );
}
