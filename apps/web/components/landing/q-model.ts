import * as THREE from "three";

/**
 * The QGuard mark as a machined object, shared by every 3D scene:
 *  - the ring is the account address, one piece that never changes,
 *  - the teal corner is the validator and slides out to be replaced,
 *  - the point lattice inside is what the account holds.
 * It lies in the XY plane facing +Z, about 3.2 units across.
 */

export const TEAL = 0x40ddb6;
const OUTER = 1.6;
const INNER = 1.1;
const GAP = 0.5;

export const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
/** Eased 0 to 1 as x travels from a to b. */
export const ramp = (a: number, b: number, x: number) => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};

function octagon(half: number, chamfer: number): Array<[number, number]> {
  const c = half - chamfer;
  return [
    [half, c], [c, half], [-c, half], [-half, c],
    [-half, -c], [-c, -half], [c, -half], [half, -c],
  ];
}

function polygon(points: Array<[number, number]>) {
  return new THREE.Shape(points.map(([x, y]) => new THREE.Vector2(x, y)));
}

/** Corner cut of the ring outline at a given half width. */
const chamferAt = (half: number) => 0.32 + (half - INNER) * 0.56;

function ringShape(outer: number, inner: number, inset: number, sealed: boolean) {
  const o = octagon(outer - inset, chamferAt(outer) - inset * 0.4);
  const i = octagon(inner + inset, chamferAt(inner) + inset * 0.4);
  if (sealed) {
    const shape = polygon(o);
    shape.holes.push(polygon([...i].reverse()));
    return shape;
  }
  // Open at the lower right, where the validator sits.
  const g = GAP - inset;
  return polygon([
    [o[0][0], -g], ...o.slice(0, 6), [g, o[5][1]],
    [g, i[5][1]], ...i.slice(0, 6).reverse(), [i[0][0], -g],
  ]);
}

function extrude(shape: THREE.Shape, depth: number, bevel: number) {
  const geometry = new THREE.ExtrudeGeometry(shape, {
    depth: depth - bevel * 2,
    bevelEnabled: bevel > 0,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelOffset: -bevel,
    bevelSegments: 3,
  });
  geometry.translate(0, 0, -depth / 2 + bevel);
  return geometry;
}

export function createEnvironment(renderer: THREE.WebGLRenderer) {
  const room = new THREE.Scene();
  room.background = new THREE.Color(0x070b11);
  const panel = (
    color: number,
    intensity: number,
    size: [number, number],
    position: [number, number, number],
  ) => {
    const mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(...size),
      new THREE.MeshBasicMaterial({
        color: new THREE.Color(color).multiplyScalar(intensity),
        side: THREE.DoubleSide,
      }),
    );
    mesh.position.set(...position);
    mesh.lookAt(0, 0, 0);
    room.add(mesh);
  };
  panel(0xe6f0fa, 4.5, [10, 3], [-2, 9, 3]);
  panel(0xa9cdf0, 3.4, [2, 10], [-10, 1, 3]);
  panel(0x86b4de, 2.4, [2.4, 9], [10, 0, 2]);
  // Strips behind the camera: they sweep across the front face as it turns.
  panel(0xc9d8e6, 2.9, [3, 12], [-6, 2, 10]);
  panel(0xb9cbdc, 1.1, [1.6, 12], [-1.6, 1, 12]);
  panel(0x8ba3ba, 0.45, [16, 5], [0, 5.5, 11]);
  panel(0x86a9c9, 1.25, [3, 10], [7, -1, 9]);
  panel(0xd9e9f8, 2.6, [5, 4], [5, 5, -9]);
  panel(TEAL, 1.6, [7, 3], [-4, -7, -4]);
  panel(0x4f7fab, 0.9, [12, 4], [2, -9, 5]);

  const generator = new THREE.PMREMGenerator(renderer);
  const target = generator.fromScene(room, 0.025);
  generator.dispose();
  room.traverse((object) => {
    if (object instanceof THREE.Mesh) {
      object.geometry.dispose();
      object.material.dispose();
    }
  });
  return target;
}

export function createStage(canvas: HTMLCanvasElement) {
  const renderer = new THREE.WebGLRenderer({
    canvas,
    alpha: true,
    antialias: true,
    powerPreference: "high-performance",
  });
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.1;
  renderer.shadowMap.enabled = true;
  const scene = new THREE.Scene();
  const environment = createEnvironment(renderer);
  scene.environment = environment.texture;

  const key = new THREE.DirectionalLight(0xe8f1fa, 1.6);
  key.position.set(-3, 6, 7);
  key.castShadow = true;
  key.shadow.mapSize.set(1024, 1024);
  key.shadow.radius = 6;
  key.shadow.normalBias = 0.03;
  Object.assign(key.shadow.camera, { left: -6, right: 6, top: 4, bottom: -4 });
  scene.add(key);
  const rim = new THREE.DirectionalLight(0x9fd0ff, 1.4);
  rim.position.set(6, 4, -6);
  scene.add(rim);

  return {
    renderer,
    scene,
    dispose() {
      scene.traverse((object) => {
        if (object instanceof THREE.Mesh || object instanceof THREE.Points) {
          object.geometry.dispose();
          [object.material].flat().forEach((material) => material.dispose());
        }
      });
      environment.dispose();
      renderer.dispose();
    },
  };
}

/** Fits the scene like `object-fit: contain`, so stills line up at any size. */
export function fitCamera(
  camera: THREE.PerspectiveCamera,
  renderer: THREE.WebGLRenderer,
  width: number,
  height: number,
  fov: number,
  minAspect = 1,
) {
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.75));
  renderer.setSize(width, height, false);
  const aspect = width / height;
  const half = Math.tan(THREE.MathUtils.degToRad(fov / 2));
  camera.fov = THREE.MathUtils.radToDeg(
    2 * Math.atan(half * Math.max(1, minAspect / aspect)),
  );
  camera.aspect = aspect;
  camera.updateProjectionMatrix();
}

const DASHES = 104;

/** Marks set into the front face. Each can be lit on its own. */
function createDashes(sealed: boolean) {
  const points = octagon(1.35, 0.47);
  const path = sealed
    ? [...points, points[0]]
    : [[1.35, -0.4] as [number, number], ...points.slice(0, 6), [0.4, -1.35] as [number, number]];
  const lengths = path.slice(1).map((p, i) => Math.hypot(p[0] - path[i][0], p[1] - path[i][1]));
  const total = lengths.reduce((sum, length) => sum + length, 0);
  const mesh = new THREE.InstancedMesh(
    new THREE.BoxGeometry(0.042, 0.02, 0.012),
    new THREE.MeshBasicMaterial({ toneMapped: false, transparent: true }),
    DASHES,
  );
  const matrix = new THREE.Matrix4();
  for (let i = 0; i < DASHES; i++) {
    let distance = ((i + 0.5) / DASHES) * total;
    let side = 0;
    while (distance > lengths[side]) distance -= lengths[side++];
    const [ax, ay] = path[side];
    const [bx, by] = path[side + 1];
    const t = distance / lengths[side];
    matrix.makeRotationZ(Math.atan2(by - ay, bx - ax));
    matrix.setPosition(ax + (bx - ax) * t, ay + (by - ay) * t, 0);
    mesh.setMatrixAt(i, matrix);
    mesh.setColorAt(i, new THREE.Color(0x000000));
  }
  const dim = new THREE.Color(0x2a4a5c);
  const lit = new THREE.Color(TEAL).multiplyScalar(1.15);
  const color = new THREE.Color();
  return {
    mesh,
    /** `level` maps a position along the ring (0 to 1) to a brightness. */
    light(level: (position: number) => number) {
      for (let i = 0; i < DASHES; i++) {
        mesh.setColorAt(i, color.lerpColors(dim, lit, clamp01(level(i / DASHES))));
      }
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    },
  };
}

export function createRing({ sealed = false } = {}) {
  const group = new THREE.Group();
  const face = new THREE.MeshPhysicalMaterial(
    sealed
      ? { color: 0x8d9aa6, metalness: 0.6, roughness: 0.6 }
      : { color: 0xf3f7fa, metalness: 0.5, roughness: 0.36, clearcoat: 0.5, clearcoatRoughness: 0.25 },
  );
  const body = new THREE.MeshStandardMaterial({
    color: sealed ? 0x2c343d : 0x1b2734,
    metalness: 0.9,
    roughness: 0.5,
  });
  // Dark channel for the marks and dark glass behind the lattice, so both
  // light up against the pale metal.
  const well = new THREE.MeshStandardMaterial({ color: 0x103a50, metalness: 0, roughness: 1 });
  const materials: THREE.Material[] = [face, body, well];
  const add = (geometry: THREE.BufferGeometry, material: THREE.Material) => {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.castShadow = mesh.receiveShadow = true;
    group.add(mesh);
    return mesh;
  };
  const front = new THREE.Group();
  group.add(front);
  const plate = new THREE.Mesh(extrude(ringShape(OUTER, INNER, 0, sealed), 0.3, 0.045), face);
  plate.castShadow = plate.receiveShadow = true;
  const dashes = createDashes(sealed);
  dashes.mesh.position.z = 0.155;
  materials.push(dashes.mesh.material as THREE.Material);
  const channel = new THREE.Mesh(extrude(ringShape(1.42, 1.28, 0, sealed), 0.01, 0), well);
  channel.position.z = 0.148;
  channel.receiveShadow = true;
  front.add(plate, channel, dashes.mesh);
  const middle = add(extrude(ringShape(OUTER, INNER, 0.07, sealed), 0.36, 0.02), body);
  const back = add(extrude(ringShape(OUTER, INNER, 0, sealed), 0.3, 0.045), face);

  const glass = new THREE.Mesh(
    extrude(polygon(octagon(INNER + 0.02, chamferAt(INNER))), 0.02, 0),
    well,
  );
  glass.position.z = -0.1;
  glass.receiveShadow = true;
  back.add(glass);

  const seams: THREE.Mesh[] = [];
  if (!sealed) {
    for (let i = 0; i < 2; i++) {
      const glow = new THREE.MeshBasicMaterial({ color: TEAL, toneMapped: false });
      materials.push(glow);
      const seam = add(extrude(ringShape(OUTER, INNER, 0.045, false), 0.03, 0), glow);
      seam.castShadow = seam.receiveShadow = false;
      seams.push(seam);
    }
  }
  const bolt = new THREE.CylinderGeometry(0.055, 0.055, 0.03, 6).rotateX(Math.PI / 2);
  for (const [x, y] of [[-1.13, 1.13], [1.13, 1.13], [-1.13, -1.13], ...(sealed ? [[1.13, -1.13]] : [])]) {
    const mesh = new THREE.Mesh(bolt, body);
    mesh.position.set(x * 1.09, y * 1.09, 0.155);
    front.add(mesh);
  }

  const setExplode = (amount: number) => {
    front.position.z = 0.33 + amount * 0.75;
    back.position.z = -0.33 - amount * 0.75;
    middle.position.z = 0;
    seams.forEach((seam, i) => {
      seam.position.z = (i ? -1 : 1) * (0.18 + amount * 0.4);
    });
  };
  setExplode(0);

  return {
    group,
    light: dashes.light,
    setExplode,
    setOpacity(opacity: number) {
      group.visible = opacity > 0.01;
      for (const material of materials) {
        material.transparent = opacity < 1 || material === dashes.mesh.material;
        material.opacity = opacity;
      }
    },
  };
}

export function createCartridge() {
  const group = new THREE.Group();
  const [a, b, c] = [0.57, 1.76, 0.4];
  const outline = (i: number) =>
    polygon([
      [a + i, -a - i], [b - c, -a - i], [b - i, -a - c], [b - i, -b + i],
      [a + c, -b + i], [a + i, -b + c],
    ]);
  const teal = new THREE.MeshPhysicalMaterial({
    color: 0x35d3aa,
    metalness: 0.72,
    roughness: 0.3,
    clearcoat: 0.6,
    clearcoatRoughness: 0.2,
    emissive: TEAL,
    emissiveIntensity: 0.2,
  });
  const dark = new THREE.MeshStandardMaterial({ color: 0x0b3b34, metalness: 0.35, roughness: 0.5 });
  const lit = new THREE.MeshBasicMaterial({ color: 0xc9fff0, toneMapped: false });
  const shell = new THREE.Mesh(extrude(outline(0), 1.0, 0.05), teal);
  shell.castShadow = shell.receiveShadow = true;
  // Both faces are dressed alike, so a half turn lands on an identical part.
  const body = new THREE.Group();
  body.add(shell);
  for (const side of [1, -1]) {
    const recess = new THREE.Mesh(extrude(outline(0.16), 0.02, 0), dark);
    recess.position.z = side * 0.5;
    body.add(recess);
  }
  group.add(body);
  const dots = new THREE.InstancedMesh(
    new THREE.CylinderGeometry(0.035, 0.035, 0.03, 16).rotateX(Math.PI / 2),
    lit,
    18,
  );
  const matrix = new THREE.Matrix4();
  for (let i = 0; i < 18; i++) {
    const u = (i % 3) - 1;
    const v = (Math.floor(i / 3) % 3) - 1;
    // Skewed along the free diagonal so the corner dots clear the chamfers.
    matrix.setPosition(1.165 + u * 0.21 - v * 0.05, -1.165 + v * 0.21 - u * 0.05, i < 9 ? 0.515 : -0.515);
    dots.setMatrixAt(i, matrix);
  }
  body.add(dots);
  const materials = [teal, dark, lit];
  const axis = new THREE.Vector3(1, -1, 0).normalize();
  return {
    group,
    /** Slides along the free diagonal, 0 being seated, and turns about it. */
    place(distance: number, turn = 0, opacity = 1) {
      body.quaternion.setFromAxisAngle(axis, turn);
      group.position.set(distance * Math.SQRT1_2, -distance * Math.SQRT1_2, 0);
      group.visible = opacity > 0.01;
      for (const material of materials) {
        material.transparent = opacity < 1;
        material.opacity = opacity;
      }
    },
  };
}

let sprite: THREE.CanvasTexture | undefined;
function dotSprite() {
  if (sprite) return sprite;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 64;
  const context = canvas.getContext("2d");
  if (context) {
    const gradient = context.createRadialGradient(32, 32, 0, 32, 32, 32);
    gradient.addColorStop(0, "rgba(255,255,255,1)");
    gradient.addColorStop(0.32, "rgba(255,255,255,0.85)");
    gradient.addColorStop(0.5, "rgba(255,255,255,0.2)");
    gradient.addColorStop(1, "rgba(255,255,255,0)");
    context.fillStyle = gradient;
    context.fillRect(0, 0, 64, 64);
  }
  sprite = new THREE.CanvasTexture(canvas);
  return sprite;
}

/** Hexagonal point lattice filling the inside of the ring. */
export function createLattice({ layers = 5, spacing = 0.155, size = 0.2 } = {}) {
  const home: number[] = [];
  const rowHeight = spacing * 0.866;
  for (let layer = 0; layer < layers; layer++) {
    const z = (layer - (layers - 1) / 2) * 0.17;
    for (let row = -8; row <= 8; row++) {
      for (let col = -8; col <= 8; col++) {
        const x = (col + (row % 2 ? 0.5 : 0) + (layer % 2 ? 0.25 : 0)) * spacing;
        const y = (row + (layer % 2 ? 0.33 : 0)) * rowHeight;
        if (Math.max(Math.abs(x), Math.abs(y)) > 0.98) continue;
        if (Math.abs(x) + Math.abs(y) > 1.66) continue;
        home.push(x, y, z);
      }
    }
  }
  const count = home.length / 3;
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute([...home], 3));
  geometry.setAttribute("color", new THREE.Float32BufferAttribute(new Array(home.length).fill(1), 3));
  const points = new THREE.Points(
    geometry,
    new THREE.PointsMaterial({
      size,
      map: dotSprite(),
      vertexColors: true,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    }),
  );
  points.frustumCulled = false;
  return {
    points,
    count,
    home,
    update(write: (index: number, position: THREE.Vector3, color: THREE.Color) => void) {
      const position = geometry.getAttribute("position");
      const color = geometry.getAttribute("color");
      const p = new THREE.Vector3();
      const c = new THREE.Color();
      for (let i = 0; i < count; i++) {
        p.set(home[i * 3], home[i * 3 + 1], home[i * 3 + 2]);
        write(i, p, c);
        position.setXYZ(i, p.x, p.y, p.z);
        color.setXYZ(i, c.r, c.g, c.b);
      }
      position.needsUpdate = color.needsUpdate = true;
    },
  };
}

/** Slow swell running through the lattice; returns its height at a point. */
export const swell = (x: number, y: number, t: number) =>
  Math.sin(x * 2.6 + t * 0.9) * 0.5 + Math.sin(y * 3.1 - t * 0.7 + x) * 0.5;
