"use client";

import type { ReactNode } from "react";
import { docsSections } from "./nav";
import { useDocsSection } from "./shell";
import { CopyButton } from "./ui";

const pattern = /(\/\/.*)|("(?:[^"\\]|\\.)*")|\b(address|uint256|bytes32|bytes|const|await|import|from|true|false|null|GET|POST)\b|\b(\d+)\b/g;
const classes = ["tok-dim", "tok-str", "tok-key", "tok-num"];

/** Enough for the short samples on this page: comments, strings, types and numbers. */
function highlight(code: string): ReactNode[] {
  const parts: ReactNode[] = [];
  let end = 0;
  for (const match of code.matchAll(pattern)) {
    const kind = match.slice(1).findIndex((group) => group !== undefined);
    parts.push(code.slice(end, match.index), <span key={match.index} className={classes[kind]}>{match[0]}</span>);
    end = match.index + match[0].length;
  }
  return [...parts, code.slice(end)];
}

export const CodeBlock = ({ title, code }: { title: string; code: string }) => (
  <figure className="surface code">
    <figcaption>{title}<CopyButton value={code} label={title.toLowerCase()} /></figcaption>
    <pre tabIndex={0} aria-label={title}><code>{highlight(code)}</code></pre>
  </figure>
);

export type Toc = Record<string, (readonly [string, string])[]>;

/** Headings of the section being read. */
export function OnThisPage({ toc }: { toc: Toc }) {
  const section = useDocsSection(true) ?? docsSections[0][0];
  const items = toc[section] ?? [];
  const current = useDocsSection(items.length > 0, items.map(([id]) => id));
  const title = docsSections.find(([id]) => id === section)![1];
  return (
    <nav className="docs-toc" aria-label="On this page">
      <p className="mb-3 font-medium">On this page</p>
      <a href={`#${section}`} aria-current={current && items.some(([id]) => id === current) ? undefined : "location"}>{title}</a>
      {items.map(([id, label]) => <a key={id} href={`#${id}`} aria-current={current === id ? "location" : undefined}>{label}</a>)}
    </nav>
  );
}
