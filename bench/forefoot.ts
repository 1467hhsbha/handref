import { MathUtils } from 'three';
import { limbName, torsoJoint } from '../src/torso/skeleton';
import { INFLUENCES } from '../src/torso/skinning';
import type { SkinnedMeshData } from './human';

/** 从跖骨处接到圆头，像穿着袜子的脚：内侧是一条直线，外侧顺着脚趾的长短，过了小脚趾再斜着收向大脚趾，不能前后一样宽。
 * 每行是前后位置、距中线、半宽、底高、顶高（米）。 */
const SECTIONS = [
  [0.104, 0.06975, 0.04225, 0.001, 0.0415],
  [0.126, 0.0695, 0.042, 0, 0.0335],
  [0.145, 0.06875, 0.04025, 0, 0.028],
  [0.16, 0.0665, 0.0365, 0, 0.0245],
  [0.173, 0.063, 0.0305, 0.0005, 0.022],
  [0.183, 0.0585, 0.0225, 0.0015, 0.0195],
  [0.1892, 0.05475, 0.01325, 0.0035, 0.0165],
  [0.1925, 0.05275, 0.00525, 0.006, 0.0135],
] as const;
const CUT_Z = 0.084;
/** 截面最宽处的高度，占脚背高度的比例。压得低，外侧才是一条贴着地面的边；放在半高处，两侧往上翻，像脚外侧翘着站不稳 */
const WIDEST = 0.3;
/** 脚背从内侧往外侧降低的程度 */
const SLOPE = 0.25;

/** MakeHuman 的脚腰外侧悬空这么高（米）。站着时脚的外侧从脚跟到小脚趾整条贴地，只有内侧足弓离地 */
const OUTER_GAP = 0.005;

/** 把脚腰外侧压到地面，越往上、越靠足弓动得越少；到前掌切口处不动，与截面接平 */
function plantOuterEdge(xyz: number[], ankle: (v: number) => boolean): void {
  for (let v = 0; v < xyz.length / 3; v++) {
    if (!ankle(v)) continue;
    const [x, y, z] = xyz.slice(3 * v, 3 * v + 3);
    const along = MathUtils.smoothstep(z, -0.01, 0.03) * (1 - MathUtils.smoothstep(z, 0.05, CUT_Z));
    const share = along * MathUtils.smoothstep(Math.abs(x), 0.05, 0.075) * (1 - MathUtils.smoothstep(y, 0.01, 0.06));
    xyz[3 * v + 1] = y - Math.min(y, OUTER_GAP * share);
  }
}

/** 在四边形网格上截取两脚各自的横截面。截面边和前掌共用顶点，随踝转动。 */
export function roundForefeet(faces: number[][], mesh: Pick<SkinnedMeshData, 'positions' | 'joints' | 'weights'>) {
  const xyz = [...mesh.positions];
  const ankles = new Set([torsoJoint('ankle-left'), torsoJoint('ankle-right')]);
  const ankle = (i: number) => ankles.has(mesh.joints[i * INFLUENCES]);
  const distal = (i: number) => xyz[3 * i + 2] > CUT_Z && ankle(i);
  plantOuterEdge(xyz, ankle);
  const index: number[] = [];
  const add = (x: number, y: number, z: number) => xyz.push(x, y, z) / 3 - 1;
  const edges = new Map<number, number[]>(), tips = new Map<number, number>();
  const rail = (a: number, b: number) => {
    const key = a * mesh.positions.length + b;
    if (edges.has(key)) return edges.get(key)!;
    const t = MathUtils.inverseLerp(xyz[3 * a + 2], xyz[3 * b + 2], CUT_Z);
    const x = MathUtils.lerp(xyz[3 * a], xyz[3 * b], t), y = MathUtils.lerp(xyz[3 * a + 1], xyz[3 * b + 1], t);
    const sign = Math.sign(x);
    const row = [add(x, y, CUT_Z)];
    // 沿切口的径向映射到各截面。最宽处以下是掌底，几乎是平的；以上是脚背，往外侧斜下去
    const [, mid, radius] = SECTIONS[0];
    const u = (Math.abs(x) - mid) / radius, v = (y - 0.022) / 0.022;
    const power = v < 0 ? 4 : 2.5;
    const r = (Math.abs(u) ** power + Math.abs(v) ** power) ** (1 / power);
    for (const [z, center, width, bottom, top] of SECTIONS) {
      const widest = MathUtils.lerp(bottom, top, WIDEST);
      const height = widest + (v < 0 ? widest - bottom : (top - widest) * (1 - SLOPE * u / r)) * v / r;
      row.push(add(sign * (center + width * u / r), height, z));
    }
    if (!tips.has(sign)) tips.set(sign, add(sign * 0.05275, 0.0095, 0.1932));
    row.push(tips.get(sign)!);
    edges.set(key, row);
    return row;
  };
  for (const face of faces) {
    const polygon: number[] = [];
    let from: number[] | undefined, to: number[] | undefined;
    for (let i = 0; i < face.length; i++) {
      const a = face[i], b = face[(i + 1) % face.length];
      const outside = distal(a);
      if (!outside) polygon.push(a);
      if (outside === distal(b)) continue;
      const row = outside ? rail(b, a) : rail(a, b);
      if (outside) to = row;
      else from = row;
      polygon.push(row[0]);
    }
    for (let i = 2; i < polygon.length; i++) index.push(polygon[0], polygon[i - 1], polygon[i]);
    // 沿切口反向缝合相邻两列，最前端收成一个共用的尖点。
    if (!from || !to) continue;
    for (let k = 0; k < from.length - 1; k++) {
      index.push(to[k], from[k], from[k + 1]);
      if (from[k + 1] !== to[k + 1]) index.push(to[k], from[k + 1], to[k + 1]);
    }
  }
  const joints = new Uint16Array(xyz.length / 3 * INFLUENCES), weights = new Float32Array(joints.length);
  joints.set(mesh.joints);
  weights.set(mesh.weights);
  for (let v = mesh.positions.length / 3; v < xyz.length / 3; v++) {
    joints[v * INFLUENCES] = torsoJoint(limbName('ankle', xyz[3 * v] < 0 ? 'right' : 'left'));
    weights[v * INFLUENCES] = 1;
  }
  return { positions: Float32Array.from(xyz), joints, weights, index: Uint32Array.from(index) };
}
