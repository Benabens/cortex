"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { CortexMark } from "@/components/shell/CortexMark";

/** Suit une analyse en cours : dès qu'elle n'est plus « running », la page se recharge côté serveur. */
export function RunPoller({ id }: { id: string }) {
  const router = useRouter();
  useEffect(() => {
    let stop = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      const view = await fetch(`/api/exam-topics/${id}`, { cache: "no-store" }).then((r) => r.json()).catch(() => null) as { status?: string } | null;
      if (stop) return;
      if (view?.status && view.status !== "running") { router.refresh(); return; }
      timer = setTimeout(tick, 2500);
    };
    timer = setTimeout(tick, 2000);
    return () => { stop = true; clearTimeout(timer); };
  }, [id, router]);
  // Le signe « ça travaille » de l'app : la marque qui tourne (fixe si l'on a demandé moins de mouvement).
  return <CortexMark size={28} spinning />;
}
