import type { ReactNode } from "react";
import { site } from "@/lib/site";
import { External } from "./icons";

export function DocsLink({
  children,
  className = "btn btn-secondary",
  icon = true,
}: {
  children: ReactNode;
  className?: string;
  icon?: boolean;
}) {
  return (
    <a href={site.docsUrl} target="_blank" rel="noreferrer" className={className}>
      {children}
      {icon && <External className="size-4 opacity-70" />}
      <span className="sr-only">(QMS developer docs, opens in a new tab)</span>
    </a>
  );
}

export function SectionHeading({
  id,
  title,
  children,
  className = "",
}: {
  id: string;
  title: ReactNode;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <div className={`reveal ${className}`}>
      <h2 id={id} className="heading-2 max-w-[18ch] text-balance">
        {title}
      </h2>
      {children && <p className="lead mt-5 max-w-[54ch]">{children}</p>}
    </div>
  );
}

const statusCopy = {
  live: "Live on testnet",
  building: "In development",
  planned: "Planned",
} as const;

export type StatusKind = keyof typeof statusCopy;

export function Status({ kind }: { kind: StatusKind }) {
  return (
    <span className={`status status-${kind}`}>
      <span className="status-mark" aria-hidden />
      {statusCopy[kind]}
    </span>
  );
}
