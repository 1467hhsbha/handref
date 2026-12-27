import { MathUtils, Vector3 } from 'three';
import { SIDES, limbName, torsoJoint } from '../src/torso/skeleton';
import { INFLUENCES } from '../src/torso/skinning';
import { smoothMesh, type SkinnedMeshData } from './human';
import { loftEnds } from './loft';

/** 右手上量方向的几处关节 */
export interface Knuckles { wrist: Vector3; index: Vector3; middle: Vector3; little: Vector3 }

/** 右手上的坐标（米）：沿手的长轴离手腕多远、往食指一侧多远、往手背多远 */
type Point = readonly [along: number, across: number, back: number];
export type OnHand = (...at: Point) => Vector3;

export function handFrame({ wrist, index, middle, little }: Knuckles): { on: OnHand; axes: [Vector3, Vector3, Vector3] } {
  const along = middle.clone().sub(wrist).normalize();
  const across = index.clone().sub(little);
  across.addScaledVector(along, -across.dot(along)).normalize();
  const back = along.clone().cross(across);
  return {
    axes: [along, across, back],
    on: (x, y, z) => wrist.clone().addScaledVector(along, x).addScaledVector(across, y).addScaledVector(back, z),
  };
}

/** 切口离手腕多远（米） */
const CUT = 0.006;
/** 从手腕的截面渐变过来，离手腕这么远才完全是手掌的截面（米） */
const MERGE = 0.02;
/** 切口两边各磨平这么长（米） */
const SEAM = 0.025;
/**
 * 手掌与并拢微屈的四指是一整块，像连指手套：掌背是平面，过了指根朝掌心折下去，前端顺着指尖的长短收圆。
 * 每行是沿长轴的位置、靠小指与靠食指的边、掌面与手背（米），比例取自 MakeHuman 的手。
 * 没有指缝的一整块看着比真手大，长宽各收小一成多，手背再薄一些
 */
const PALM = [
  [0.0145, -0.025, 0.0245, -0.0195, 0.0165],
  [0.0235, -0.027, 0.0265, -0.0215, 0.0145],
  [0.0355, -0.0305, 0.0295, -0.023, 0.0115],
  [0.051, -0.034, 0.031, -0.024, 0.008],
  [0.0705, -0.036, 0.032, -0.0235, 0.0045],
  [0.086, -0.036, 0.0315, -0.0235, 0.0005],
  [0.101, -0.0345, 0.031, -0.0265, -0.005],
  [0.1155, -0.0315, 0.03, -0.031, -0.012],
  [0.1295, -0.027, 0.028, -0.036, -0.0185],
  [0.141, -0.021, 0.025, -0.039, -0.0235],
  [0.1495, -0.0145, 0.021, -0.0405, -0.0275],
  [0.1555, -0.008, 0.016, -0.0405, -0.0305],
  [0.159, -0.0015, 0.0105, -0.0385, -0.033],
] as const;
const PALM_TIP = [0.16, 0.0045, -0.0365] as const;
/** 截面的方正程度：2 为椭圆，越大越接近方块 */
const SQUARE = 2.8;

/** 拇指单独一块，根部埋在手掌里。每行是截面中心，与截面在手掌平面内、垂直手掌的半径（米） */
const THUMB = [
  [0.011, 0.005, -0.0055, 0.0055, 0.005],
  [0.0215, 0.011, -0.0085, 0.012, 0.01],
  [0.0345, 0.0185, -0.011, 0.016, 0.0135],
  [0.051, 0.0265, -0.0125, 0.015, 0.0125],
  [0.0705, 0.0335, -0.0135, 0.0115, 0.01],
  [0.088, 0.0385, -0.0135, 0.01, 0.009],
  [0.1, 0.0415, -0.013, 0.0085, 0.008],
  [0.108, 0.043, -0.0125, 0.006, 0.0055],
  [0.1115, 0.0435, -0.0125, 0.003, 0.003],
] as const;
const THUMB_ENDS: readonly Point[] = [[0.0075, 0.0035, -0.005], [0.1125, 0.044, -0.0125]];
const THUMB_SIDES = 20;

const superellipse = (u: number, v: number) => (Math.abs(u) ** SQUARE + Math.abs(v) ** SQUARE) ** (1 / SQUARE);
/** 右手上的点搬到 side 一侧（x 的正负） */
const mirrored = (p: Vector3, side: number) => p.setX(side < 0 ? p.x : -p.x);

/** 截去手指，从手腕接上概括的手，整只随手腕转动 */
export function shapeMittens(faces: number[][], mesh: Pick<SkinnedMeshData, 'positions' | 'joints' | 'weights'>, knuckles: Knuckles) {
  const { on, axes: [along, across, back] } = handFrame(knuckles);
  const wristOf = (side: number) => torsoJoint(limbName('wrist', side < 0 ? 'right' : 'left'));
  const local = (p: Vector3) => mirrored(p.clone(), p.x).sub(knuckles.wrist);
  const ends = SIDES.flatMap((side) => [torsoJoint(limbName('elbow', side)), torsoJoint(limbName('wrist', side))]);
  const lofted = loftEnds(faces, mesh, {
    joints: ends,
    beyond: (p) => local(p).dot(along) - CUT,
    column: (ring) => {
      const p = local(ring), u = p.dot(across) / RING[0], v = p.dot(back) / RING[1], r = superellipse(u, v);
      return PALM.map(([x, little, index, palm, top]) => {
        const shaped = on(x, (little + index + (index - little) * u / r) / 2, (palm + top + (top - palm) * v / r) / 2);
        const straight = p.clone().addScaledVector(along, x - CUT).add(knuckles.wrist);
        return mirrored(straight.lerp(shaped, MathUtils.smoothstep(x, CUT, MERGE)), ring.x);
      });
    },
    tip: (side) => mirrored(on(...PALM_TIP), side),
    blended: true,
    follows: wristOf,
  });
  // 原来的网格疏，切口两边各磨平一段，看不出接缝
  const wrists = Float64Array.from({ length: lofted.positions.length / 3 }, (_, v) => {
    if (!ends.includes(lofted.joints[v * INFLUENCES])) return 0;
    return 1 - MathUtils.smoothstep(Math.abs(local(at.fromArray(lofted.positions, 3 * v)).dot(along) - CUT), 0, SEAM);
  });
  smoothMesh(lofted, (v) => wrists[v]);
  return [-1, 1].reduce((hands, side) => addThumb(hands, on, side, wristOf(side)), lofted);
}
const at = new Vector3();
/** 手腕切口的半宽、半厚（米），只用来定切口上各点的方位 */
const RING = [0.024, 0.0175] as const;

function addThumb(mesh: ReturnType<typeof loftEnds>, on: OnHand, side: number, wrist: number): typeof mesh {
  const points = THUMB_ENDS.map((end) => on(...end));
  for (const [x, y, z, wide, thick] of THUMB) {
    for (let k = 0; k < THUMB_SIDES; k++) {
      const angle = (2 * Math.PI * k) / THUMB_SIDES, u = Math.cos(angle), v = Math.sin(angle), r = superellipse(u, v);
      points.push(on(x, y + wide * u / r, z + thick * v / r));
    }
  }
  const at = (row: number, k: number) => 2 + row * THUMB_SIDES + (k % THUMB_SIDES), last = THUMB.length - 1;
  const triangles = Array.from({ length: THUMB_SIDES }, (_, k) => [
    [0, at(0, k + 1), at(0, k)],
    ...THUMB.slice(1).flatMap((_row, row) => [[at(row, k), at(row, k + 1), at(row + 1, k)], [at(row, k + 1), at(row + 1, k + 1), at(row + 1, k)]]),
    [1, at(last, k), at(last, k + 1)],
  ]).flat();
  const first = mesh.positions.length / 3;
  const influences = points.flatMap(() => [wrist, ...Array<number>(INFLUENCES - 1).fill(0)]);
  return {
    positions: Float32Array.from([...mesh.positions, ...points.flatMap((p) => [...mirrored(p, side)])]),
    joints: Uint16Array.from([...mesh.joints, ...influences]),
    weights: Float32Array.from([...mesh.weights, ...influences.map((_, i) => (i % INFLUENCES ? 0 : 1))]),
    // 镜像后三角形的朝向相反
    index: Uint32Array.from([...mesh.index, ...triangles.flatMap(([a, b, c]) => (side < 0 ? [a, b, c] : [a, c, b]).map((v) => first + v))]),
  };
}
