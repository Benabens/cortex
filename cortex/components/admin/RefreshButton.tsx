// i18n-allow-file: console interne du seul propriétaire (404 pour tout autre compte), en français
"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { RotateCw } from "lucide-react";
import { cn } from "@/lib/ux/cn";

/** Oublie le cache court des faits (20 s) et recalcule la page. */
export function RefreshButton() {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [failed, setFailed] = useState(false);
  const run = async () => {
    setFailed(false);
    const res = await fetch("/api/admin/refresh", { method: "POST" }).catch(() => null);
    if (!res?.ok) {
      setFailed(true);
      return;
    }
    startTransition(() => router.refresh());
  };
  return (
    <button
      type="button"
      onClick={run}
      disabled={pending}
      className="inline-flex items-center gap-1.5 rounded-sm px-2 py-1 text-[0.8rem] text-ink-3 transition-[color,transform] duration-150 ease-out hover:text-ink-1 active:scale-[0.97] disabled:opacity-60"
    >
      <RotateCw className={cn("size-3.5", pending && "animate-spin")} strokeWidth={2} aria-hidden="true" />
      {failed ? "Échec, réessayer" : pending ? "Calcul…" : "Actualiser"}
    </button>
  );
}
