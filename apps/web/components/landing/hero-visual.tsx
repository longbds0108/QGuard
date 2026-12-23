"use client";

import Image from "next/image";
import { useEffect, useRef, useState } from "react";
import type { LabelId } from "./hero-scene";
import still from "./hero-still.webp";
import { mountScene } from "./mount-scene";

/**
 * The still image paints first and stays for visitors who prefer reduced
 * motion, save data, or have no WebGL. Everyone else gets the live model.
 */
export function HeroVisual() {
  const frame = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const labels = useRef<Partial<Record<LabelId, HTMLDivElement | null>>>({});
  const [ready, setReady] = useState(false);
  const [epoch, setEpoch] = useState(1);

  useEffect(() => {
    const host = frame.current;
    const surface = canvas.current;
    if (!host || !surface) return;
    const connection = (navigator as { connection?: { saveData?: boolean } }).connection;
    if (
      window.matchMedia("(prefers-reduced-motion: reduce)").matches ||
      connection?.saveData
    ) {
      return;
    }

    const pose = { explode: 0, yaw: 0, pitch: 0 };
    const goal = { yaw: 0, pitch: 0 };
    const onPointer = (event: PointerEvent) => {
      if (event.pointerType !== "mouse") return;
      goal.yaw = (event.clientX / window.innerWidth - 0.5) * 0.45;
      goal.pitch = (event.clientY / window.innerHeight - 0.5) * 0.22;
    };
    window.addEventListener("pointermove", onPointer, { passive: true });

    const unmount = mountScene({
      host,
      startAt: 1.02,
      load: async () => {
        const { createHeroScene } = await import("./hero-scene");
        return createHeroScene(surface, {
          onEpoch: setEpoch,
          onLabels(positions) {
            for (const id of Object.keys(positions) as LabelId[]) {
              const label = labels.current[id];
              if (!label) continue;
              const { x, y, opacity } = positions[id];
              label.style.left = `${x * 100}%`;
              label.style.top = `${y * 100}%`;
              label.style.opacity = String(opacity);
            }
          },
        });
      },
      draw(scene, elapsed, dt) {
        // Scrolling away separates the layers.
        const away = window.scrollY / Math.max(host.clientHeight, 1);
        const follow = 1 - Math.exp(-dt * 5);
        pose.explode += (Math.min(1, away * 1.15) - pose.explode) * follow;
        pose.yaw += (goal.yaw - pose.yaw) * follow;
        pose.pitch += (goal.pitch - pose.pitch) * follow;
        scene.render(elapsed, pose);
      },
      onReady: () => setReady(true),
    });
    return () => {
      window.removeEventListener("pointermove", onPointer);
      unmount();
    };
  }, []);

  const label = (id: LabelId, title: string, detail: string) => (
    <div
      ref={(node) => {
        labels.current[id] = node;
      }}
      className={`hero-label hero-label-${id}`}
    >
      <span className="hero-label-text">
        <span className="hero-label-title">{title}</span>
        <span className="hero-label-detail">{detail}</span>
      </span>
    </div>
  );

  return (
    <div
      ref={frame}
      role="img"
      aria-label="The QGuard mark as a machined metal ring with a lattice of light inside. Its teal corner, the validator, slides out and is replaced while the ring, the account address, stays the same."
      className="hero-visual"
      data-ready={ready}
    >
      <Image
        src={still}
        alt=""
        preload
        sizes="(min-width: 1024px) 860px, 100vw"
        className="hero-still"
      />
      <canvas ref={canvas} className="hero-canvas" />
      {label("address", "Account address", "Never changes")}
      {label("validator", "Validator", `Key epoch ${epoch}`)}
    </div>
  );
}
