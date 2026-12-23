"use client";

import { useEffect, useRef, useState } from "react";
import { mountScene } from "./mount-scene";
import { Cartridge, Dots, OpenRing, SealedRing } from "./q-glyph";
import { SectionHeading } from "./ui";

/** Must match the media query that pins `.story` in globals.css. */
const PINNED =
  "(min-width: 1024px) and (min-height: 640px) and (prefers-reduced-motion: no-preference)";

const at = (x: number, scale = 0.95) => `translate(${x} 92) scale(${scale})`;
const teal = { stroke: "var(--color-teal)", fill: "none" } as const;

/* Flat scenes for phones, reduced motion and browsers without WebGL. */
const steps = [
  {
    title: "Scan your account",
    text: "List assets, known approvals and how the account signs. No transaction needed.",
    scene: (
      <>
        <g transform={at(52)}><SealedRing /><Dots /></g>
        <path d="M0 92h104" {...teal} strokeWidth="2" className="scan-beam" />
      </>
    ),
  },
  {
    title: "Create a smart account",
    text: "Choose a signing key and three guardians, then deploy the account from the factory.",
    scene: (
      <g transform={at(52)}>
        <OpenRing />
        <g transform="translate(12 -4)"><Cartridge /></g>
      </g>
    ),
  },
  {
    title: "Migrate your assets",
    text: "Sign direct transfers from your wallet. Native QMS goes last to keep gas available.",
    scene: (
      <>
        <g transform={at(52)}><SealedRing /></g>
        <g transform={at(222)}><OpenRing /><Cartridge /><Dots lit /></g>
        {[112, 128, 144, 160].map((x) => (
          <circle key={x} cx={x} cy="92" r="3" fill="var(--color-teal)" />
        ))}
      </>
    ),
  },
  {
    title: "Verify your migration",
    text: "Once the blocks are finalized, QGuard reconciles balances and builds your report.",
    scene: (
      <g transform={at(52)}>
        <OpenRing />
        <Cartridge />
        <path d="m-14 1 10 10 20-22" {...teal} strokeWidth="5" />
      </g>
    ),
  },
];

/**
 * On desktop the section pins and scrolling plays one continuous 3D take.
 * The same list is a vertical timeline on phones.
 */
export function HowItWorks() {
  const section = useRef<HTMLElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const list = useRef<HTMLOListElement>(null);
  const [active, setActive] = useState(0);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const [outer, host, surface, items] = [
      section.current, stage.current, canvas.current, list.current?.children,
    ];
    if (!outer || !host || !surface || !items) return;

    let unmount: (() => void) | undefined;
    const pinned = window.matchMedia(PINNED);
    const readScroll = () => {
      const travel = outer.offsetHeight - host.offsetHeight;
      const start = outer.getBoundingClientRect().top - host.offsetTop;
      const scrolled = host.getBoundingClientRect().top - outer.getBoundingClientRect().top;
      return travel > 0 && start < window.innerHeight
        ? Math.min(3.999, Math.max(0, (scrolled / travel) * 4))
        : 0;
    };
    const sync = () => {
      if (!pinned.matches) {
        unmount?.();
        unmount = undefined;
        return;
      }
      if (unmount) return;
      let progress = readScroll();
      unmount = mountScene({
        host,
        load: async () => (await import("./story-scene")).createStoryScene(surface),
        draw(scene, elapsed, dt) {
          const goal = readScroll();
          progress += (goal - progress) * (dt ? 1 - Math.exp(-dt * 7) : 1);
          scene.render(progress, elapsed);
          setActive(Math.floor(goal));
          Array.from(items).forEach((item, index) =>
            (item as HTMLElement).style.setProperty(
              "--fill",
              String(Math.min(1, Math.max(0, goal - index))),
            ),
          );
        },
        onFail: () => setFailed(true),
      });
    };
    sync();
    pinned.addEventListener("change", sync);
    return () => {
      pinned.removeEventListener("change", sync);
      unmount?.();
    };
  }, []);

  const goTo = (index: number) => {
    const outer = section.current;
    const host = stage.current;
    if (!outer || !host || !window.matchMedia(PINNED).matches) return;
    const travel = outer.offsetHeight - host.offsetHeight;
    const top = outer.getBoundingClientRect().top + window.scrollY;
    window.scrollTo({ top: top - 72 + (travel * (index + 0.62)) / 4 });
  };

  return (
    <section
      ref={section}
      id="how-it-works"
      aria-labelledby="how-title"
      className="band story"
      data-failed={failed || undefined}
    >
      <div ref={stage} className="story-stage">
        <canvas ref={canvas} className="story-canvas" aria-hidden />
        <div className="container-page story-layout">
          <SectionHeading
            id="how-title"
            title={
              <>
                From legacy accounts to{" "}
                <span className="whitespace-nowrap">future-ready</span>{" "}
                infrastructure.
              </>
            }
            className="[&_h2]:max-w-[22ch]"
          />
          <ol ref={list} className="steps">
            {steps.map(({ title, text, scene }, index) => (
              <li
                key={title}
                className="step"
                data-state={index === active ? "active" : index < active ? "done" : "next"}
              >
                <svg viewBox="0 0 280 150" className="step-scene" aria-hidden>
                  {scene}
                </svg>
                <div className="step-text">
                  <h3 className="heading-3">
                    <button type="button" className="step-button" onClick={() => goTo(index)}>
                      {title}
                    </button>
                  </h3>
                  <p className="mt-2 max-w-[34ch] text-muted">{text}</p>
                </div>
              </li>
            ))}
          </ol>
        </div>
      </div>
    </section>
  );
}
