import * as THREE from "three";
import {
  clamp01, createCartridge, createLattice, createRing, createStage, fitCamera, ramp, swell, TEAL,
} from "./q-model";

const LOOP = 11; // seconds between validator swaps
/** Loop position of the still image, and the frame the animation starts from. */
export const STILL_TIME = 1.02;

export type LabelId = "address" | "validator";
export type LabelPositions = Record<LabelId, { x: number; y: number; opacity: number }>;

/** How the visitor is looking at the model. All zero is the still. */
export interface Pose {
  /** 0 assembled, 1 layers fully separated. */
  explode: number;
  yaw: number;
  pitch: number;
}
const REST: Pose = { explode: 0, yaw: 0, pitch: 0 };

export interface HeroScene {
  render(seconds: number, pose?: Pose): void;
  resize(width: number, height: number): void;
  dispose(): void;
}

const FOV = 24;

export function createHeroScene(
  canvas: HTMLCanvasElement,
  options: { onLabels(positions: LabelPositions): void; onEpoch(epoch: number): void },
): HeroScene {
  const { renderer, scene, dispose } = createStage(canvas);
  const camera = new THREE.PerspectiveCamera(FOV, 1, 1, 40);
  camera.position.set(0, 0, 12.1);

  const model = new THREE.Group();
  scene.add(model);
  const ring = createRing();
  const cartridge = createCartridge();
  const lattice = createLattice();
  const inner = new THREE.PointLight(TEAL, 5, 5, 1.6);
  model.add(ring.group, cartridge.group, lattice.points, inner);

  const near = new THREE.Color(0xb4ffec);
  const far = new THREE.Color(0x1a7d78);
  let epoch = 0;

  return {
    render(seconds, { explode, yaw, pitch } = REST) {
      const phase = seconds % LOOP;
      // Slide out, turn over to the next key, slide back in.
      const out = ramp(0.2, 1.8, phase) * (1 - ramp(3.3, 4.7, phase));
      const travel = out * 0.5;
      cartridge.place(travel + explode * 0.4, ramp(1.5, 3.6, phase) * Math.PI);

      const nextEpoch = Math.floor(seconds / LOOP) + (phase > 2.55 ? 2 : 1);
      if (nextEpoch !== epoch) {
        epoch = nextEpoch;
        options.onEpoch(epoch);
      }

      ring.setExplode(explode);
      // Once the validator seats, one pulse runs around the ring.
      const pulse = (phase - 4.4) / 2.2;
      ring.light((position) => {
        const behind = pulse - position;
        const wake = behind > 0 && behind < 0.35 ? 1 - behind / 0.35 : 0;
        return 0.5 + wake * 0.5 - out * 0.15;
      });
      lattice.update((_, p, c) => {
        const height = swell(p.x, p.y, seconds);
        const lift = 1 + explode * 1.6;
        p.z = p.z * lift + height * 0.13;
        c.lerpColors(far, near, clamp01(0.42 + height * 0.42 + p.z * 0.5));
      });

      model.rotation.set(
        0.2 + pitch + Math.sin(seconds * 0.35) * 0.02,
        -0.55 + yaw + Math.sin(seconds * 0.22) * 0.07,
        0,
      );
      model.position.set(-0.08, 0.19 + Math.sin(seconds * 0.5) * 0.04 + explode * 0.35, 0);
      renderer.render(scene, camera);

      const project = (x: number, y: number, z: number, alpha = 1) => {
        const v = model.localToWorld(new THREE.Vector3(x, y, z)).project(camera);
        return { x: (v.x + 1) / 2, y: (1 - v.y) / 2, opacity: alpha };
      };
      const shift = (travel + explode * 0.4) * Math.SQRT1_2;
      options.onLabels({
        address: project(-1.05, 1.6, 0.3, 1 - clamp01(explode * 2)),
        validator: project(0.75 + shift, -1.56 - shift, 0.5, 1 - clamp01(explode * 2)),
      });
    },
    resize(width, height) {
      fitCamera(camera, renderer, width, height, FOV);
    },
    dispose,
  };
}
