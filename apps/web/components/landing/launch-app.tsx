import Link from "next/link";
import type { ReactNode } from "react";

export function LaunchApp({ children = "Launch App", className = "" }: { children?: ReactNode; className?: string }) {
  return (
    <Link href="/app" className={`btn btn-primary ${className}`}>
      {children}
    </Link>
  );
}
