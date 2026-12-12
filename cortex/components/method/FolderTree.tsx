import { KEY_NOTES, type NoteType } from "@/lib/method/note-format";

type Tr = (key: string) => string;
type Row = { prefix: string; name: string; note?: string; key?: boolean };

/** La phrase (clé de messages) de chaque note clé de notes/, dans l'ordre de KEY_NOTES. */
const NOTE_TEXT: Partial<Record<NoteType, string>> = {
  avancement: "avancement", "a-revoir": "aRevoir", "journal-erreurs": "journal", "ce-qui-tombe": "ceQuiTombe", "infos-cours": "infos",
};

/**
 * LE DOSSIER D'UNE MATIÈRE (page Méthode) — rendu comme la sortie de `tree` : c'est du texte, comme ce que
 * lit l'assistant. Les dossiers sont ceux du format B5 (playbook common.md) ; les notes clés et leur ordre
 * viennent de KEY_NOTES : un renommage là se voit ici.
 */
export function FolderTree({ t }: { t: Tr }) {
  const keyNotes = Object.entries(KEY_NOTES).filter(([p, type]) => p.startsWith("notes/") && NOTE_TEXT[type]);
  const rows: Row[] = [
    { prefix: "", name: `${t("root")}/` },
    { prefix: "└─ ", name: `${t("course")}/` },
    { prefix: "   ├─ ", name: "README.md", note: t("readme") },
    { prefix: "   ├─ ", name: "cours/", note: t("cours") },
    { prefix: "   ├─ ", name: "series/", note: t("series") },
    { prefix: "   ├─ ", name: "annales/", note: t("annales") },
    { prefix: "   ├─ ", name: "fiches/", note: t("fiches") },
    { prefix: "   └─ ", name: "notes/", note: t("notes") },
    ...keyNotes.map(([p, type], i): Row => ({
      prefix: i === keyNotes.length - 1 ? "      └─ " : "      ├─ ",
      name: p.slice("notes/".length), note: t(NOTE_TEXT[type]!), key: true,
    })),
  ];

  return (
    <figure className="d2-card @container min-w-0 overflow-hidden">
      <figcaption className="sr-only">{t("caption")}</figcaption>
      <ul className="flex flex-col gap-2.5 p-5 font-mono text-[0.8rem] leading-snug sm:p-6 @xl:gap-1.5">
        {rows.map((r) => (
          <li key={r.prefix + r.name} className="min-w-0 @xl:grid @xl:grid-cols-[29ch_minmax(0,1fr)] @xl:items-baseline @xl:gap-4">
            <span className="whitespace-pre">
              <span className="text-ink-4" aria-hidden="true">{r.prefix}</span>
              {/* Noms réels du format B5, en français quelle que soit la langue de l’interface (pas la racine ni la matière). */}
              <span lang={r.note ? "fr" : undefined} translate={r.note ? "no" : undefined} className={r.key ? "text-ink-1" : r.note ? "text-ink-2" : "font-semibold text-ink-1"}>{r.name}</span>
            </span>
            {r.note && (
              <span className="mt-0.5 flex min-w-0 @xl:mt-0">
                {/* Sous le nom sur un écran étroit, aligné sur lui ; à côté dès que la place le permet. */}
                <span className="inline-block shrink-0 @xl:hidden" style={{ width: `${r.prefix.length}ch` }} aria-hidden="true" />
                <span className="min-w-0 font-sans text-[0.82rem] leading-snug text-ink-3">{r.note}</span>
              </span>
            )}
          </li>
        ))}
      </ul>
      <div className="border-t border-line bg-surface-2/50 px-5 py-4 sm:px-6">
        <p className="font-mono text-[0.75rem] text-ink-3">{t("excerptLabel")}</p>
        <pre className="mt-2 whitespace-pre-wrap break-words font-mono text-[0.78rem] leading-relaxed text-ink-2"><code>
          {/* Clés de l'en-tête en français (format B5) ; le nom de la matière est dans la langue de la page. */}
          <span className="text-ink-4">
            <span lang="fr" translate="no">{"---\nmatiere: "}</span>{t("excerptCourse")}
            <span lang="fr" translate="no">{"\ntype: journal-erreurs\nsemaine: -\nmaj: 2026-11-22\n---"}</span>
          </span>
          {`\n\n${t("excerptHeading")}\n`}
          <span className="text-ink-1">{t("excerptEntry")}</span>
        </code></pre>
      </div>
    </figure>
  );
}
