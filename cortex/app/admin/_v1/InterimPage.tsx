// i18n-allow-file: console interne du seul propriétaire (404 pour tout autre compte), en français
import type { ReactNode } from "react";
import { adminTitle, type AdminPath } from "@/lib/admin/nav";
import { requireAdminPage } from "@/lib/admin/page-gate";
import { readAdminDashboard, type AdminDashboard } from "@/lib/admin/snapshot";
import { fmt } from "@/lib/i18n/format";

/** Page provisoire : les sections de la première console, en attendant le lot qui la refait. */
export async function InterimPage({ path, lot, render }: { path: AdminPath; lot: string; render: (data: AdminDashboard) => ReactNode }) {
  await requireAdminPage();
  const data = await readAdminDashboard();
  return (
    <div className="flex max-w-6xl flex-col gap-10">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight text-ink-1">{adminTitle(path)}</h1>
        <p className="mt-1 text-[0.8rem] text-ink-3">
          Vue de la première console, calculée à {fmt("fr").time(data.generatedAt)} : refonte avec le lot « {lot} ».
        </p>
      </header>
      {render(data)}
    </div>
  );
}
