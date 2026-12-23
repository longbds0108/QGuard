interface Scene {
  resize(width: number, height: number): void;
  dispose(): void;
}

/**
 * Loads a 3D scene when its host nears the viewport and renders it only while
 * it is on screen. Returns a cleanup function.
 */
export function mountScene<S extends Scene>({
  host,
  load,
  draw,
  onReady,
  onFail,
  startAt = 0,
}: {
  host: HTMLElement;
  load: () => Promise<S>;
  draw: (scene: S, elapsed: number, dt: number) => void;
  onReady?: () => void;
  onFail?: () => void;
  startAt?: number;
}) {
  let scene: S | undefined;
  let raf = 0;
  let visible = false;
  let requested = false;
  let cancelled = false;
  let last = 0;
  let elapsed = startAt;

  const tick = (now: number) => {
    raf = 0;
    if (!scene || !visible || document.hidden) return;
    // Clamped, so returning to the tab resumes instead of jumping ahead. The
    // first frame can carry a timestamp from before start(), hence the zero.
    const dt = Math.max(0, Math.min(now - last, 50)) / 1000;
    last = now;
    elapsed += dt;
    draw(scene, elapsed, dt);
    raf = requestAnimationFrame(tick);
  };
  const start = () => {
    if (raf || !scene || !visible) return;
    last = performance.now();
    raf = requestAnimationFrame(tick);
  };
  const fit = () => {
    if (!scene || !host.clientWidth) return;
    scene.resize(host.clientWidth, host.clientHeight);
    draw(scene, elapsed, 0);
  };
  const request = () => {
    if (requested) return;
    requested = true;
    load()
      .then((loaded) => {
        if (cancelled) return loaded.dispose();
        scene = loaded;
        fit();
        onReady?.();
        start();
      })
      .catch(() => onFail?.());
  };

  const resizer = new ResizeObserver(fit);
  resizer.observe(host);
  const nearby = new IntersectionObserver(
    ([entry]) => entry.isIntersecting && request(),
    { rootMargin: "100% 0px" },
  );
  nearby.observe(host);
  const onScreen = new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    start();
  });
  onScreen.observe(host);
  document.addEventListener("visibilitychange", start);

  return () => {
    cancelled = true;
    cancelAnimationFrame(raf);
    resizer.disconnect();
    nearby.disconnect();
    onScreen.disconnect();
    document.removeEventListener("visibilitychange", start);
    scene?.dispose();
  };
}
