import { MathUtils, Vector3 } from 'three';
import { INFLUENCES } from '../src/torso/skinning';
import type { SkinnedMeshData } from './human';

interface Skinned extends Pick<SkinnedMeshData, 'joints' | 'weights'> { positions: ArrayLike<number> }

/** 把肢体末端切掉，从切口接一个概括的形体。左右两侧一起处理，以 x 的正负区分 */
export interface Loft {
  /** 肢体末端所在的关节，只切主要跟着它们的点 */
  joints: readonly number[];
  /** 这一点在切口外面多远（米），里面为负 */
  beyond(p: Vector3): number;
  /** 切口上的一点沿长度方向经过的各点 */
  column(ring: Vector3): Vector3[];
  /** 最前端收到的一点 */
  tip(side: number): Vector3;
  /** 切口的权重沿原来的边插值，关节弯曲时与里面接得上；不填则和接上去的部分一样，刚性地跟着末端的关节 */
  blended?: boolean;
  /** 接上去的部分跟着哪个关节 */
  follows(side: number): number;
}

/** 在四边形网格上切开，沿切口放样。切口上的点与原来的网格共用，接上去的部分刚性地跟着末端的关节 */
export function loftEnds(faces: number[][], mesh: Skinned, loft: Loft): Omit<SkinnedMeshData, 'normals'> {
  const xyz = Array.from(mesh.positions), joints = [...mesh.joints], weights = [...mesh.weights];
  const at = (v: number) => new Vector3().fromArray(xyz, 3 * v);
  const distance = Float64Array.from({ length: xyz.length / 3 }, (_, v) => (loft.joints.includes(joints[v * INFLUENCES]) ? loft.beyond(at(v)) : -Infinity));
  const outside = (v: number) => distance[v] > 0;
  const index: number[] = [];
  const add = (p: Vector3, influences: [number, number][]) => {
    for (let k = 0; k < INFLUENCES; k++) {
      joints.push(influences[k]?.[0] ?? 0);
      weights.push(influences[k]?.[1] ?? 0);
    }
    return xyz.push(...p) / 3 - 1;
  };
  const mixed = (a: number, b: number, t: number): [number, number][] => {
    const shares = new Map<number, number>();
    for (const [v, share] of [[a, 1 - t], [b, t]]) {
      for (let k = v * INFLUENCES; k < (v + 1) * INFLUENCES; k++) if (weights[k]) shares.set(joints[k], (shares.get(joints[k]) ?? 0) + weights[k] * share);
    }
    const kept = [...shares].sort((p, q) => q[1] - p[1]).slice(0, INFLUENCES);
    const sum = kept.reduce((s, [, w]) => s + w, 0);
    return kept.map(([joint, w]) => [joint, w / sum]);
  };
  const columns = new Map<string, number[]>(), tips = new Map<number, number>();
  /** 从里面的 a 到外面的 b 穿过切口的一列点 */
  const column = (a: number, b: number) => {
    const key = `${a},${b}`;
    if (columns.has(key)) return columns.get(key)!;
    const t = MathUtils.inverseLerp(distance[a], distance[b], 0);
    const ring = at(a).lerp(at(b), t), side = Math.sign(ring.x), rigid: [number, number][] = [[loft.follows(side), 1]];
    const row = [add(ring, loft.blended ? mixed(a, b, t) : rigid), ...loft.column(ring).map((p) => add(p, rigid))];
    if (!tips.has(side)) tips.set(side, add(loft.tip(side), rigid));
    row.push(tips.get(side)!);
    columns.set(key, row);
    return row;
  };
  for (const face of faces) {
    const polygon: number[] = [];
    let from: number[] | undefined, to: number[] | undefined;
    face.forEach((a, i) => {
      const b = face[(i + 1) % face.length];
      if (!outside(a)) polygon.push(a);
      if (outside(a) === outside(b)) return;
      const row = outside(a) ? column(b, a) : column(a, b);
      if (outside(a)) to = row;
      else from = row;
      polygon.push(row[0]);
    });
    for (let i = 2; i < polygon.length; i++) index.push(polygon[0], polygon[i - 1], polygon[i]);
    // 沿切口反向缝合相邻两列，最前端收成一个共用的尖点
    if (!from || !to) continue;
    for (let k = 0; k < from.length - 1; k++) {
      index.push(to[k], from[k], from[k + 1]);
      if (from[k + 1] !== to[k + 1]) index.push(to[k], from[k + 1], to[k + 1]);
    }
  }
  return { positions: Float32Array.from(xyz), joints: Uint16Array.from(joints), weights: Float32Array.from(weights), index: Uint32Array.from(index) };
}
