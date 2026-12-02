import { Fragment } from "react";
import { MathText } from "@/components/ui/MathText";
import type { Block, Inline, ListItem } from "@/lib/method/md-blocks";

/**
 * Une note .md de l'étudiant rendue depuis l'arbre de md-blocks : uniquement des éléments React, jamais de
 * HTML brut (rien à assainir), formules composées par le serveur (MathText), liens https seulement.
 */
export function NoteBlocks({ blocks }: { blocks: Block[] }) {
  return <div className="flex flex-col gap-3 text-[0.94rem] leading-relaxed text-ink-2">{blocks.map((b, i) => <BlockView key={i} b={b} />)}</div>;
}

function Inlines({ xs }: { xs: Inline[] }) {
  return (
    <>
      {xs.map((x, i) => {
        switch (x.t) {
          case "text": return <Fragment key={i}>{x.v}</Fragment>;
          case "strong": return <strong key={i} className="font-semibold text-ink-1"><Inlines xs={x.c} /></strong>;
          case "em": return <em key={i}><Inlines xs={x.c} /></em>;
          case "code": return <code key={i} className="rounded bg-surface-2 px-1 py-px font-mono text-[0.85em] text-ink-1">{x.v}</code>;
          case "math": return <MathText key={i} text={`$${x.v}$`} />;
          case "link": return <a key={i} href={x.href} target="_blank" rel="noopener noreferrer" className="text-accent-hi underline underline-offset-4 hover:text-ink-1"><Inlines xs={x.c} /></a>;
        }
      })}
    </>
  );
}

function Item({ it }: { it: ListItem }) {
  return (
    <li className="pl-1">
      {it.checked !== null && <input type="checkbox" checked={it.checked} readOnly disabled className="mr-2 translate-y-px accent-[var(--color-accent)]" aria-hidden="true" />}
      <Inlines xs={it.c} />
      {it.children.length > 0 && <div className="mt-1.5 flex flex-col gap-1.5">{it.children.map((c, i) => <BlockView key={i} b={c} />)}</div>}
    </li>
  );
}

function BlockView({ b }: { b: Block }) {
  switch (b.t) {
    case "heading": {
      const cls = ["", "text-xl font-semibold text-ink-1", "mt-3 text-[1.05rem] font-semibold text-ink-1", "mt-2 text-[0.98rem] font-semibold text-ink-1", "mt-1 text-[0.94rem] font-medium text-ink-1"][b.level];
      const H = (["h2", "h2", "h3", "h4", "h5"] as const)[b.level];
      return <H className={`text-balance ${cls}`}><Inlines xs={b.c} /></H>;
    }
    case "para": return <p className="max-w-[72ch] text-pretty"><Inlines xs={b.c} /></p>;
    case "list": {
      const cls = `flex max-w-[72ch] flex-col gap-1.5 pl-5 ${b.ordered ? "list-decimal" : "list-disc"} marker:text-ink-4`;
      const items = b.items.map((it, i) => <Item key={i} it={it} />);
      return b.ordered ? <ol start={b.start} className={cls}>{items}</ol> : <ul className={cls}>{items}</ul>;
    }
    case "code": return <pre className="overflow-x-auto rounded-lg border border-line bg-surface-2/60 p-3 font-mono text-[0.82rem] leading-relaxed text-ink-1"><code>{b.v}</code></pre>;
    case "math": return <div className="overflow-x-auto py-1 text-center text-ink-1"><MathText text={`$$${b.v}$$`} /></div>;
    case "quote": return <blockquote className="rounded-lg bg-surface-2/50 px-4 py-3 text-ink-2"><div className="flex flex-col gap-2">{b.c.map((c, i) => <BlockView key={i} b={c} />)}</div></blockquote>;
    case "table":
      return (
        <div className="overflow-x-auto rounded-lg border border-line">
          <table className="w-full border-collapse text-left text-[0.86rem]">
            <thead className="bg-surface-2/60 text-ink-1">
              <tr>{b.head.map((c, i) => <th key={i} scope="col" className="px-3 py-2 font-semibold"><Inlines xs={c} /></th>)}</tr>
            </thead>
            <tbody>
              {b.rows.map((r, i) => <tr key={i} className="border-t border-line">{r.map((c, j) => <td key={j} className="px-3 py-2 align-top"><Inlines xs={c} /></td>)}</tr>)}
            </tbody>
          </table>
        </div>
      );
    case "hr": return <hr className="border-line" />;
  }
}
