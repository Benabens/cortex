// i18n-allow-file: console interne du seul propriétaire (404 pour tout autre compte), en français
"use client";
/**
 * « Offrir des crédits » : deux temps dans un <dialog> natif (focus piégé, Échap ferme). On
 * saisit le nombre et le motif, on relit ce qui va se passer, on confirme. Le jeton tiré à
 * l'ouverture rend l'envoi idempotent : un double clic ou un renvoi n'offre qu'une fois.
 */
import { Gift } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";

type Step = "form" | "confirm";

export function GrantCredits({ userId, label, max }: { userId: string; label: string; max: number }) {
  const router = useRouter();
  const dialog = useRef<HTMLDialogElement>(null);
  const [step, setStep] = useState<Step>("form");
  const [credits, setCredits] = useState("5");
  const [reason, setReason] = useState("");
  const [nonce, setNonce] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const amount = useRef<HTMLInputElement>(null);
  const moved = useRef(false);

  // Changer d'étape retire le bouton qui avait le focus : on le pose sur ce qui suit (titre de la
  // confirmation, ou le champ au retour), pas sur le <body>.
  useEffect(() => {
    if (!moved.current) return;
    if (step === "confirm") title.current?.focus();
    else amount.current?.focus();
  }, [step]);

  const n = Number(credits);
  const valid = Number.isInteger(n) && n >= 1 && n <= max && reason.trim().length >= 3;

  const open = () => {
    moved.current = false;
    setStep("form");
    setError(null);
    setNonce(crypto.randomUUID());
    dialog.current?.showModal();
  };
  const close = () => dialog.current?.close();

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/admin/accounts/${encodeURIComponent(userId)}/grant`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ credits: n, reason: reason.trim(), nonce }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string; duplicate?: boolean };
      if (!res.ok) {
        setError(body.error ?? `Refusé (${res.status}).`);
        return;
      }
      setDone(body.duplicate ? "Déjà offerts : rien de plus n'a été crédité." : `${n} crédit${n > 1 ? "s" : ""} offert${n > 1 ? "s" : ""}, noté${n > 1 ? "s" : ""} au journal.`);
      setReason("");
      close();
      router.refresh();
    } catch {
      setError("Réseau indisponible : rien n'a été envoyé, ou réessaie (le même jeton n'offrira qu'une fois).");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col items-start">
      <Button variant="secondary" size="sm" onClick={open}>
        <Gift className="size-4" aria-hidden="true" />
        Offrir des crédits
      </Button>
      {/* Toujours montée : un message ajouté à une région déjà présente est bien annoncé. */}
      <p role="status" className="mt-2 text-[0.78rem] text-ink-3 empty:mt-0">{done}</p>

      <dialog
        ref={dialog}
        aria-labelledby="grant-title"
        className="admin-dialog m-auto w-[min(28rem,calc(100vw-2rem))] rounded-xl border border-line-strong bg-surface-1 p-0 text-ink-1"
        onClose={() => setBusy(false)}
      >
        <form
          method="dialog"
          className="flex flex-col gap-4 p-5"
          onSubmit={(e) => {
            e.preventDefault();
            if (step === "form" && valid) {
              moved.current = true;
              setStep("confirm");
            }
            else if (step === "confirm" && !busy) void submit();
          }}
        >
          <h2 id="grant-title" ref={title} tabIndex={-1} className="text-[1rem] font-semibold tracking-tight focus:outline-none">
            {step === "form" ? "Offrir des crédits" : "Confirmer"}
          </h2>

          {step === "form" ? (
            <>
              <p className="text-[0.82rem] text-ink-3">À <span className="text-ink-1">{label}</span>.</p>
              <label className="flex flex-col gap-1.5 text-[0.8rem] text-ink-2">
                Crédits (1 à {max})
                <input
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={max}
                  step={1}
                  required
                  value={credits}
                  onChange={(e) => setCredits(e.target.value)}
                  ref={amount}
                  className="h-9 w-28 rounded-md border border-line bg-bg px-2.5 font-data text-ink-1 focus:border-accent focus:outline-none"
                  autoFocus
                />
              </label>
              <label className="flex flex-col gap-1.5 text-[0.8rem] text-ink-2">
                Motif (reste dans le journal de la console)
                <textarea
                  required
                  minLength={3}
                  maxLength={300}
                  rows={3}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="Geste après un examen raté, test d'un relecteur…"
                  className="resize-none rounded-md border border-line bg-bg px-2.5 py-2 text-ink-1 placeholder:text-ink-3 focus:border-accent focus:outline-none"
                />
              </label>
            </>
          ) : (
            <div className="flex flex-col gap-2 text-[0.82rem] text-ink-2">
              <p className="text-[0.95rem] text-ink-1">
                Offrir <span className="font-data">{n}</span> crédit{n > 1 ? "s" : ""} à {label} ?
              </p>
              <ul className="flex list-disc flex-col gap-1 pl-4 text-ink-3">
                <li>Comptés comme offerts : consommés après les crédits achetés, jamais comme du revenu.</li>
                <li>Bornés par le budget IA du compte (règle de rentabilité) : au-delà, la génération reste refusée.</li>
                <li>Le client voit « Crédits offerts » dans son historique ; le motif n’apparaît que dans l’export de ses données.</li>
                <li>Motif noté au journal : « {reason.trim()} ».</li>
              </ul>
            </div>
          )}

          {error && <p role="alert" className="text-[0.8rem] text-danger-hi">{error}</p>}

          <div className="mt-1 flex justify-end gap-2">
            {step === "form" ? (
              <>
                <Button type="button" variant="ghost" size="sm" onClick={close}>Annuler</Button>
                <Button type="submit" variant="secondary" size="sm" disabled={!valid}>Vérifier</Button>
              </>
            ) : (
              <>
                <Button type="button" variant="ghost" size="sm" onClick={() => { moved.current = true; setStep("form"); }} disabled={busy}>Retour</Button>
                <Button type="submit" variant="primary" size="sm" loading={busy}>
                  Offrir {n} crédit{n > 1 ? "s" : ""}
                </Button>
              </>
            )}
          </div>
        </form>
      </dialog>
    </div>
  );
}
