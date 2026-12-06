// i18n-allow-file: console interne du seul propriétaire (404 pour tout autre compte), en français
"use client";
/** « Envoyer un test » : le bilan complet part tout de suite au destinataire réglé, et la réponse de l'envoi est dite telle quelle. */
import { Send } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/Button";

type Out = { status?: string; subject?: string | null; reason?: string | null; error?: string };

export function SendTest({ to }: { to: string | null }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const send = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const res = await fetch("/api/admin/alerts/test", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
      const out = (await res.json().catch(() => ({}))) as Out;
      if (!res.ok) setMsg({ ok: false, text: out.error ?? `Refusé (${res.status}).` });
      else if (out.status === "sent") setMsg({ ok: true, text: `Parti${to ? ` à ${to}` : ""} : « ${out.subject} ».` });
      else if (out.status === "no_recipient") setMsg({ ok: false, text: "Aucun destinataire : règle une adresse, puis enregistre." });
      else setMsg({ ok: false, text: `Pas parti : ${out.reason ?? out.status ?? "raison inconnue"}.` });
      router.refresh();
    } catch {
      setMsg({ ok: false, text: "Réseau indisponible : rien n'est parti." });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col items-start gap-2">
      <Button type="button" variant="secondary" size="sm" onClick={() => void send()} loading={busy}>
        {!busy && <Send className="size-4" aria-hidden="true" />}
        Envoyer un test
      </Button>
      <p role="status" className={msg?.ok === false ? "text-[0.78rem] text-danger-hi" : "text-[0.78rem] text-ink-3"}>
        {msg?.text ?? "Le bilan complet, tout de suite, même e-mails coupés ; le passage du matin a lieu quand même."}
      </p>
    </div>
  );
}
