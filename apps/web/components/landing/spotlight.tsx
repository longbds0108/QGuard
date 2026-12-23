"use client";

import type { PointerEvent, ReactNode } from "react";

/** Lets each card light up around the pointer. Styling lives in `.card`. */
export function Spotlight({
  className,
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  const onPointerMove = (event: PointerEvent<HTMLUListElement>) => {
    if (event.pointerType !== "mouse") return;
    for (const card of event.currentTarget.children) {
      if (!(card instanceof HTMLElement)) continue;
      const box = card.getBoundingClientRect();
      card.style.setProperty("--mx", `${event.clientX - box.left}px`);
      card.style.setProperty("--my", `${event.clientY - box.top}px`);
    }
  };
  return (
    <ul className={`spotlight ${className ?? ""}`} onPointerMove={onPointerMove}>
      {children}
    </ul>
  );
}
