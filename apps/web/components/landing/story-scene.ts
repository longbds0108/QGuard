import * as THREE from "three";
import {
  clamp01, createCartridge, createLattice, createRing, createStage, fitCamera, ramp, swell, TEAL,
} from "./q-model";

/**
 * One take covering all four steps, driven by scroll. `progress` runs 0 to 4:
 * scan the sealed account, build the new one, move the points, light the seal.
 */
export interface StoryScene {
  render(progress: number, seconds: number): void;
  resize(width: number, height: number): void;
  dispose(): void;
}

const FOV = 24;

export function createStoryScene(canvas: HTMLCanvasElement): StoryScene {
  const { renderer, scene, dispose } = createStage(canvas);
  const camera = new THREE.PerspectiveCamera(FOV, 1, 1, 60);
  camera.position.set(0, 0.1, 17.8);
  // Sit slightly above center: the step captions own the bottom of the stage.
  camera.lookAt(0, -0.18, 0);

  const legacy = createRing({ sealed: true });
  const account = createRing();
  const cartridge = createCartridge();
  const home = new THREE.Group();
  home.add(account.group, cartridge.group);
  const inner = new THREE.PointLight(TEAL, 0, 5, 1.6);
  home.add(inner);
  const lattice = createLattice({ layers: 4, spacing: 0.165, size: 0.27 });
  scene.add(legacy.group, home, lattice.points);

  // Scan beam: a bright line with a fading curtain behind it.
  const beam = new THREE.Group();
  const line = new THREE.Mesh(
    new THREE.BoxGeometry(4.1, 0.018, 0.018),
    new THREE.MeshBasicMaterial({ color: TEAL, transparent: true, toneMapped: false }),
  );
  const curtainCanvas = document.createElement("canvas");
  curtainCanvas.width = 4;
  curtainCanvas.height = 64;
  const context = curtainCanvas.getContext("2d");
  if (context) {
    const gradient = context.createLinearGradient(0, 0, 0, 64);
    gradient.addColorStop(0, "rgba(64,221,182,0)");
    gradient.addColorStop(1, "rgba(64,221,182,0.5)");
    context.fillStyle = gradient;
    context.fillRect(0, 0, 4, 64);
  }
  const curtainTexture = new THREE.CanvasTexture(curtainCanvas);
  const curtain = new THREE.Mesh(
    new THREE.PlaneGeometry(4.1, 0.8),
    new THREE.MeshBasicMaterial({
      map: curtainTexture,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
    }),
  );
  curtain.position.y = 0.4;
  beam.add(line, curtain);
  beam.position.z = 0.75;
  scene.add(beam);

  const cold = new THREE.Color(0x7f95ab);
  const teal = new THREE.Color(0x35c9a6);
  const bright = new THREE.Color(0xa9ffe9);
  const start = new THREE.Vector3();
  const end = new THREE.Vector3();

  return {
    render(progress, seconds) {
      const arrive = ramp(0.85, 1.5, progress);
      const dock = ramp(1.4, 1.85, progress);
      const leave = ramp(2.95, 3.4, progress);
      const seal = ramp(3.2, 3.85, progress);

      legacy.group.position.set(-2.75 * arrive - 2.2 * leave, 0, -1.5 * leave);
      legacy.group.rotation.set(0.14, -0.34 + 0.7 * arrive, 0);
      legacy.setOpacity(1 - leave);
      legacy.light(() => 0);

      home.position.set(7.5 - 4.75 * arrive - 2.75 * leave, 0, 0.6 * leave);
      home.rotation.set(0.14 - 0.06 * leave, -1.5 + 1.08 * arrive + 0.24 * leave, 0);
      home.visible = arrive > 0.001;
      account.setExplode((1 - dock) * 0.6);
      cartridge.place((1 - dock) * 0.62, (1 - dock) * Math.PI, clamp01(arrive * 1.4));
      inner.intensity = 5 * ramp(2.1, 3, progress);
      account.light((position) =>
        Math.max(0.16 * dock, clamp01((seal * 1.1 - position) * 14)),
      );

      const scanning = 1 - ramp(0.75, 0.95, progress);
      const scanY = Math.sin(seconds * 1.15) * 1.75;
      beam.visible = scanning > 0.01;
      beam.position.y = scanY;
      beam.scale.y = Math.cos(seconds * 1.15) > 0 ? -1 : 1;
      line.material.opacity = scanning;
      curtain.material.opacity = scanning * 0.8;

      legacy.group.updateMatrixWorld();
      home.updateMatrixWorld();
      lattice.update((index, p, c) => {
        const height = swell(p.x, p.y, seconds);
        const { x, y } = p;
        p.z += height * 0.1 * (1 - leave * 0.6);
        // Points leave from the right edge first, each on its own small arc.
        const order = clamp01((0.98 - x) / 1.96) * 0.62 + ((index * 37) % 100) / 1000;
        const moved = ramp(order, order + 0.28, (progress - 2) / 0.94);
        start.copy(p).applyMatrix4(legacy.group.matrixWorld);
        end.copy(p).applyMatrix4(home.matrixWorld);
        p.lerpVectors(start, end, moved);
        const arc = Math.sin(moved * Math.PI);
        p.y += arc * (y * -0.55 + Math.sin(index * 1.7) * 0.16);
        p.z += arc * (0.5 + Math.cos(index * 2.3) * 0.3);

        const scanned = scanning * Math.max(0, 1 - Math.abs(p.y - scanY) / 0.35);
        c.lerpColors(cold, teal, moved)
          .multiplyScalar(0.62 + height * 0.3)
          .lerp(bright, clamp01(scanned + arc * 0.7 + seal * 0.16));
      });
      renderer.render(scene, camera);
    },
    resize(width, height) {
      fitCamera(camera, renderer, width, height, FOV, 1.3);
    },
    dispose() {
      curtainTexture.dispose();
      dispose();
    },
  };
}
