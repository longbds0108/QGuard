"use client";

import { useState } from "react";
import { Rotate } from "./icons";
import { Cartridge, OpenRing } from "./q-glyph";

/** Hands-on version of the idea: the corner is replaced, the ring stays. */
export function RotationDemo() {
  const [epoch, setEpoch] = useState(1);
  return (
    <div className="flex w-full flex-col items-center">
      <div className="relative w-full max-w-56">
        <svg viewBox="-75 -56 150 122" className="w-full" aria-hidden>
          <OpenRing />
          <g key={epoch}>
            {epoch > 1 && <Cartridge className="key-out" />}
            <Cartridge className={epoch > 1 ? "key-in" : undefined} />
          </g>
        </svg>
        <p className="absolute inset-x-0 top-[46%] -translate-y-1/2 text-center text-sm leading-tight" aria-live="polite">
          <span className="block text-xs text-muted">Key epoch</span>
          <span className="font-mono text-lg text-text">{epoch}</span>
        </p>
      </div>
      <button
        type="button"
        onClick={() => setEpoch((value) => value + 1)}
        className="btn btn-secondary btn-sm mt-3"
      >
        <Rotate /> Replace the key
      </button>
    </div>
  );
}
