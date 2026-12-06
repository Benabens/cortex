// i18n-allow-file: console interne du seul propriétaire (404 pour tout autre compte), en français
"use client"; // Les error boundaries doivent être des Client Components (Next App Router).

import { useEffect } from "react";
import Link from "next/link";
import { RotateCw } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { captureClientError } from "@/lib/observability-browser";

/**
 * Une page de la console a planté : la barre latérale reste (l'erreur est dans le segment), on dit
 * ce qui s'est passé, l'empreinte à chercher dans les journaux, et on propose de recommencer.
 */
export default function AdminError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error(error);
    captureClientError(error);
  }, [error]);

  return (
    <div role="alert" className="mx-auto mt-[10vh] max-w-md rounded-md border border-line bg-surface-1 px-6 py-6">
      <h1 className="text-lg font-semibold text-ink-1">Cette page n&apos;a pas pu se calculer</h1>
      <p className="mt-2 text-[0.85rem] leading-relaxed text-ink-2">
        Une lecture a échoué côté serveur (base, Stripe, Sentry ou PostHog). Les autres pages de la console restent utilisables.
      </p>
      {error.digest && (
        <p className="mt-3 text-[0.78rem] text-ink-3">
          Empreinte dans les journaux : <code className="font-data text-ink-2">{error.digest}</code>
        </p>
      )}
      <div className="mt-5 flex flex-wrap items-center gap-3">
        <Button type="button" variant="primary" size="sm" onClick={reset}>
          <RotateCw className="size-3.5" strokeWidth={2.25} aria-hidden="true" />
          Réessayer
        </Button>
        <Link href="/admin" className="text-[0.8rem] text-ink-3 underline-offset-2 hover:text-ink-1 hover:underline">Revenir au cockpit</Link>
      </div>
    </div>
  );
}
