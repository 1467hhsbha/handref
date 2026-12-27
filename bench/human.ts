import { readFileSync } from 'node:fs';
import { MathUtils, Matrix4, Quaternion, Vector3 } from 'three';
import { clipMesh, type Cut } from '../src/math/clip';
import { vertexNormals } from '../src/math/normals';
import type { HandSide } from '../src/hand/skeleton';
import { LOWER_SPINE, RIB_CUT } from '../src/torso/figures';
import { SIDES, limbName, torsoJoint, type LegJoint, type LimbJoint } from '../src/torso/skeleton';
import { INFLUENCES } from '../src/torso/skinning';

/**
 * MakeHuman 的人体（CC0，https://github.com/makehumancommunity/makehuman），各族裔青年女性的平均体型：
 * 下半身人台（legMesh.ts）与全身人台（bodyMesh.ts）的网格都取自这里。
 * 原始数据放在 bench/data/makehuman/（不入库）：data/3dobjs/base.obj、data/rigs/default.mhskel 与 default_weights.mhw、
 * data/targets/macrodetails/{caucasian,asian,african}-female-young.target 和同目录的 universal-female-young-averagemuscle-minweight.target
 */
const DATA = new URL('./data/makehuman/', import.meta.url);
const read = (name: string) => readFileSync(new URL(name, DATA), 'utf8');
const ORIGINS = ['caucasian', 'asian', 'african'];

/** 髋关节离地的高度（米）：与上半身人台的骨盆一致 */
const HIP_HEIGHT = 0.9;
/** 静姿的站距（米）：膝踝靠拢，仍给两脚之间留出空隙。 */
const STANCE = { knee: 0.13, ankle: 0.1 };
const TOE_OUT = 0.1;

export interface Human {
  /** 顶点（人体空间，米；髋关节在 z = 0、离地 HIP_HEIGHT） */
  points: Vector3[];
  /** 皮肤的四边形 */
  faces: number[][];
  /** 各顶点所随的 MakeHuman 骨骼与权重 */
  skin: Map<string, number>[];
  /** 骨骼一端的位置 */
  marker: (bone: string, end: 'head' | 'tail') => Vector3;
}

/** 绑定在骨骼上的网格 */
export interface SkinnedMeshData {
  positions: Float32Array;
  normals: Float32Array;
  index: Uint32Array;
  joints: Uint16Array;
  weights: Float32Array;
}

export function loadHuman(): Human {
  const { points, faces } = readMesh();
  const applyTarget = (file: string, weight: number) => {
    for (const line of read(file).split('\n')) {
      if (!line || line.startsWith('#')) continue;
      const [i, x, y, z] = line.trim().split(/\s+/).map(Number);
      points[i].addScaledVector(p.set(x, y, z), weight);
    }
  };
  for (const origin of ORIGINS) applyTarget(`${origin}-female-young.target`, 1 / ORIGINS.length);
  // 在定位关节前混入 MakeHuman 的成年女性纤细体型，保留原有肌肉量，骨架、蒙皮与碰撞体共用同一网格。
  applyTarget('universal-female-young-averagemuscle-minweight.target', 0.68);
  const { bones, joints: markers } = JSON.parse(read('default.mhskel')) as { bones: Record<string, { head: string; tail: string }>; joints: Record<string, number[]> };
  const marker = (bone: string, end: 'head' | 'tail') => {
    const ids = markers[bones[bone][end]];
    return ids.reduce((sum, i) => sum.add(points[i]), new Vector3()).divideScalar(ids.length);
  };
  const table = JSON.parse(read('default_weights.mhw')).weights as Record<string, [number, number][]>;
  const skin = points.map(() => new Map<string, number>());
  for (const [bone, list] of Object.entries(table)) for (const [i, w] of list) skin[i].set(bone, w);

  // 原始单位为分米
  const hip = marker('upperleg01.R', 'head');
  const scale = HIP_HEIGHT / (hip.y - faces.flat().reduce((low, i) => Math.min(low, points[i].y), Infinity));
  const place = new Matrix4().makeScale(scale, scale, scale).setPosition(0, HIP_HEIGHT - hip.y * scale, -hip.z * scale);
  for (const q of points) q.applyMatrix4(place);
  return { points, faces, skin, marker };
}

export const sideOf = (bone: string): HandSide => (bone.endsWith('.R') ? 'right' : 'left');

/** 各关节的骨骼从原始姿态到静止姿态的移动 */
export type Moves = Map<number, Matrix4>;

/** 把右侧骨骼的移动连同左侧的镜像写入 moves */
export function moveBoth(moves: Moves, joint: LimbJoint, matrix: Matrix4): void {
  const mirror = new Matrix4().makeScale(-1, 1, 1);
  for (const side of SIDES) moves.set(torsoJoint(limbName(joint, side)), side === 'right' ? matrix : mirror.clone().multiply(matrix).multiply(mirror));
}

/** 绕 centre 转 q，再把 centre 移到 to */
export const about = (centre: Vector3, to: Vector3, q: Quaternion) => new Matrix4().makeRotationFromQuaternion(q).setPosition(to.clone().sub(centre.clone().applyQuaternion(q)));

/** 双腿对称承重、脚掌平踩的站姿：各段的移动，右侧各关节移到的位置 */
export function standLegs({ marker }: Human): { moves: Moves; rest: Record<LegJoint, Vector3> } {
  const at = { hip: marker('upperleg01.R', 'head'), knee: marker('lowerleg01.R', 'head'), ankle: marker('foot.R', 'head'), toe: marker('toe2-1.R', 'head') };
  // 分开摆大腿、小腿，保持两段骨长和膝盖的前后位置。脚只绕竖轴转，脚底始终平放。
  const heading = Math.atan2(-(at.toe.x - at.ankle.x), at.toe.z - at.ankle.z);
  const turn = new Quaternion().setFromAxisAngle(UP, heading - TOE_OUT);
  const placeBone = (root: Vector3, end: Vector3, origin: Vector3, spacing: number) => {
    const axis = end.clone().sub(root).applyQuaternion(turn);
    const x = -spacing / 2 - origin.x;
    const target = new Vector3(x, -Math.sqrt(axis.lengthSq() - x * x - axis.z ** 2), axis.z);
    const rotation = new Quaternion().setFromUnitVectors(axis.normalize(), target.normalize()).multiply(turn);
    const matrix = about(root, origin, rotation);
    return { matrix, end: end.clone().applyMatrix4(matrix) };
  };
  const thigh = placeBone(at.hip, at.knee, at.hip, STANCE.knee);
  const shin = placeBone(at.knee, at.ankle, thigh.end, STANCE.ankle);
  const foot = about(at.ankle, shin.end, turn);
  const moves: Moves = new Map([[torsoJoint('pelvis'), new Matrix4()]]);
  moveBoth(moves, 'hip', thigh.matrix);
  moveBoth(moves, 'knee', shin.matrix);
  moveBoth(moves, 'ankle', foot);
  return { moves, rest: { hip: at.hip, knee: thigh.end, ankle: shin.end, toe: at.toe.applyMatrix4(foot) } };
}

/** 按 jointOf 把 MakeHuman 的骨骼并到人台的骨架上，摆成静止姿态并落到地面。jointOf 为 null 的部位不要。rest 随之落地 */
export function poseHuman({ points, faces, skin }: Human, jointOf: (bone: string) => number | null, moves: Moves, rest: Iterable<Vector3>) {
  const bound = skin.map((bones) => {
    const merged = new Map<number, number>();
    for (const [bone, w] of bones) {
      const joint = jointOf(bone);
      if (joint !== null) merged.set(joint, (merged.get(joint) ?? 0) + w);
    }
    return merged;
  });
  const part = faces.filter((face) => face.every((i) => [...bound[i].values()].reduce((a, b) => a + b, 0) > 0.5));
  const used = [...new Set(part.flat())];
  const id = new Map(used.map((i, k) => [i, k]));
  const positions = new Float32Array(used.length * 3), joints = new Uint16Array(used.length * INFLUENCES), weights = new Float32Array(used.length * INFLUENCES);
  used.forEach((i, k) => {
    const top = [...bound[i]].sort((a, b) => b[1] - a[1]).slice(0, INFLUENCES);
    const sum = top.reduce((s, [, w]) => s + w, 0);
    const moved = new Vector3();
    top.forEach(([joint, w], n) => {
      joints[k * INFLUENCES + n] = joint;
      weights[k * INFLUENCES + n] = w / sum;
      moved.addScaledVector(p.copy(points[i]).applyMatrix4(moves.get(joint)!), w / sum);
    });
    moved.toArray(positions, k * 3);
  });
  const lowest = positions.reduce((low, y, n) => (n % 3 === 1 ? Math.min(low, y) : low), Infinity);
  // 转动后脚底的高度略有变化：腿的长短不动，整体落回地面
  for (let n = 1; n < positions.length; n += 3) positions[n] -= lowest;
  for (const v of rest) v.y -= lowest;
  return { faces: part.map((face) => face.map((i) => id.get(i)!)), positions, joints, weights };
}

/** 用 Taubin 平滑脚部与随 smoothed 中各关节的部位，top 以上（米）不动 */
export function smoothForm({ positions, index, joints, weights }: Omit<SkinnedMeshData, 'normals'>, smoothed: readonly number[], top: number): void {
  /** 各点受影响的程度 */
  const share = (v: number): number => {
    const y = positions[3 * v + 1];
    // 平顺脚背与前掌接缝，在脚底和小腿处渐退，保留承重点；踝骨和脚跟保持原样，磨平了会显得站不稳。
    if (y < 0.14) return 0.35 * smoothstep(positions[3 * v + 2], 0.02, 0.06) * smoothstep(y, 0, 0.016) * (1 - smoothstep(y, 0.08, 0.14));
    return y <= top && smoothed.includes(joints[v * INFLUENCES]) ? weights[v * INFLUENCES] : 0;
  };
  smoothMesh({ positions, index }, share);
}

/** 用 Taubin 就地平滑网格，不缩小体积。share 为各点受影响的程度（0–1） */
export function smoothMesh({ positions, index }: Pick<SkinnedMeshData, 'positions' | 'index'>, share: (v: number) => number): void {
  const around = Array.from({ length: positions.length / 3 }, () => new Set<number>());
  for (let t = 0; t < index.length; t += 3) {
    for (const [a, b] of [[0, 1], [1, 2], [2, 0]]) {
      around[index[t + a]].add(index[t + b]);
      around[index[t + b]].add(index[t + a]);
    }
  }
  for (let round = 0; round < SMOOTHING.rounds * 2; round++) {
    const before = positions.slice(), step = SMOOTHING.steps[round % 2];
    around.forEach((ring, v) => {
      if (ring.size === 0) return;
      for (let k = 0; k < 3; k++) {
        const mean = [...ring].reduce((sum, u) => sum + before[u * 3 + k], 0) / ring.size;
        positions[v * 3 + k] += (mean - before[v * 3 + k]) * step * share(v);
      }
    });
  }
}
const SMOOTHING = { rounds: 150, steps: [0.6, -0.61] };

/** MakeHuman 的脊柱原先全部合并到骨盆。腰线上方把权重连续交给胸廓，前屈时腰带仍贴着髋部；大腿带不动腰线以上。 */
export function bendSpine({ positions, joints, weights }: SkinnedMeshData): void {
  const pelvis = torsoJoint('pelvis'), chest = torsoJoint('chest'), hips = SIDES.map((side) => torsoJoint(limbName('hip', side)));
  for (let v = 0; v < positions.length / 3; v++) {
    const y = positions[3 * v + 1];
    if (y <= LOWER_SPINE.y) continue;
    const bend = smoothstep(y, LOWER_SPINE.y, RIB_CUT.point.y);
    const o = v * INFLUENCES;
    const shares = new Map<number, number>();
    for (let k = o; k < o + INFLUENCES; k++) {
      if (joints[k] !== pelvis && !hips.includes(joints[k])) shares.set(joints[k], (shares.get(joints[k]) ?? 0) + weights[k]);
      else {
        shares.set(pelvis, (shares.get(pelvis) ?? 0) + weights[k] * (1 - bend));
        shares.set(chest, (shares.get(chest) ?? 0) + weights[k] * bend);
      }
    }
    const kept = [...shares];
    if (kept.length > INFLUENCES) kept.splice(kept.reduce((least, [, w], k) => (w < kept[least][1] ? k : least), 0), 1);
    const sum = kept.reduce((s, [, w]) => s + w, 0);
    for (let k = 0; k < INFLUENCES; k++) {
      joints[o + k] = kept[k]?.[0] ?? 0;
      weights[o + k] = (kept[k]?.[1] ?? 0) / sum;
    }
  }
}

/** 平切并封口，切口上新增的点只随 cap。只切三个顶点都符合 within 的三角形，其余原样保留 */
export function cutForm({ positions, index, joints, weights }: Omit<SkinnedMeshData, 'normals'>, plane: Cut, cap: number, within: (v: number) => boolean = () => true): SkinnedMeshData {
  const normals = new Float32Array(positions.length);
  vertexNormals(positions, index, normals);
  const cut: number[] = [], spared: number[] = [];
  for (let t = 0; t < index.length; t += 3) {
    const triangle = index.subarray(t, t + 3);
    (triangle.every(within) ? cut : spared).push(...triangle);
  }
  const clipped = clipMesh({ positions, normals, index: Uint32Array.from(cut) }, plane);
  // 留下的点坐标不变，按坐标找回原来的编号，两部分重新共用交界处的点
  const original = new Map<string, number>();
  for (let v = 0; v < positions.length / 3; v++) original.set(positions.subarray(v * 3, v * 3 + 3).join(), v);
  const from: (number | undefined)[] = [], placed = new Map<number, number>();
  for (let v = 0; v < clipped.positions.length / 3; v++) {
    const source = original.get(clipped.positions.subarray(v * 3, v * 3 + 3).join());
    from.push(source);
    if (source !== undefined) placed.set(source, v);
  }
  for (const v of spared) if (!placed.has(v)) placed.set(v, from.push(v) - 1);
  const out: SkinnedMeshData = {
    positions: new Float32Array(from.length * 3), normals: new Float32Array(from.length * 3),
    index: Uint32Array.from([...clipped.index, ...spared.map((v) => placed.get(v)!)]),
    joints: new Uint16Array(from.length * INFLUENCES), weights: new Float32Array(from.length * INFLUENCES),
  };
  out.positions.set(clipped.positions);
  out.normals.set(clipped.normals);
  from.forEach((v, i) => {
    if (v === undefined) {
      out.joints[i * INFLUENCES] = cap;
      out.weights[i * INFLUENCES] = 1;
      return;
    }
    out.joints.set(joints.subarray(v * INFLUENCES, (v + 1) * INFLUENCES), i * INFLUENCES);
    out.weights.set(weights.subarray(v * INFLUENCES, (v + 1) * INFLUENCES), i * INFLUENCES);
    if (i * 3 < clipped.positions.length) return;
    out.positions.set(positions.subarray(v * 3, v * 3 + 3), i * 3);
    out.normals.set(normals.subarray(v * 3, v * 3 + 3), i * 3);
  });
  return out;
}

function readMesh(): { points: Vector3[]; faces: number[][] } {
  const points: Vector3[] = [], faces: number[][] = [];
  let group = '';
  for (const line of read('base.obj').split('\n')) {
    const [kind, ...rest] = line.trim().split(/\s+/);
    if (kind === 'v') points.push(new Vector3(...rest.map(Number)));
    else if (kind === 'g') group = rest[0];
    else if (kind === 'f' && group === 'body') faces.push(rest.map((corner) => parseInt(corner) - 1));
  }
  return { points, faces };
}

const { smoothstep } = MathUtils;
const UP = new Vector3(0, 1, 0);
const p = new Vector3();
