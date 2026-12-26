import { Vector3 } from 'three';
import { triangulate, type PanelMesh, type Sewn } from './panelMesh';

/**
 * 平裁：每片裁片直接给出净样的平面轮廓，与它穿在身上时各处的位置。和服这类直线裁剪、没有省道的衣服，
 * 以及成幅的布卷成的裙子、带子都用它缝合。同名的缝线两边按长度比例逐点对上，布料顶点合成一个。
 */

export type XY = readonly [number, number];

/** 裁片的一条边（折线，沿逆时针方向的轮廓走）；没有 seam 的是自由边 */
export interface FlatSide {
  line: readonly XY[];
  /** 缝线名：同名的边缝在一起，可以在同一片上 */
  seam?: string;
  /** 沿缝线的反方向走 */
  reverse?: boolean;
  /** 一条布绕回来接成环的地方：真的衣服上布是连着的，或接头藏在里面，不画缝线 */
  hidden?: boolean;
}

export interface FlatPiece {
  name: string;
  /** 首尾相接，从布的正面看为逆时针 */
  sides: readonly FlatSide[];
  /** 裁片上一点穿在身上的位置 */
  place(u: number, v: number): Vector3;
  /** 系带压住、跟着人台走的点 */
  pinned?(u: number, v: number): boolean;
  /** 网格边长；不设时与整件衣服相同。小褶密的零件要更细，与别的片缝在一起的不能单设 */
  cell?: number;
  /** 抗弯刚度相对面料的倍数（衿芯、帯芯），默认 1 */
  stiffness?: number;
}

const lengthOf = (line: readonly XY[]) => line.slice(1).reduce((sum, [u, v], i) => sum + Math.hypot(u - line[i][0], v - line[i][1]), 0);

/** 把折线等分成 count 段，转角处的点只保留在两端 */
function divide(line: readonly XY[], count: number): XY[] {
  const total = lengthOf(line);
  const out: XY[] = [];
  let k = 1, walked = 0;
  for (let i = 0; i < count; i++) {
    const target = (total * i) / count;
    let step = Math.hypot(line[k][0] - line[k - 1][0], line[k][1] - line[k - 1][1]);
    while (k < line.length - 1 && walked + step < target) {
      walked += step;
      k++;
      step = Math.hypot(line[k][0] - line[k - 1][0], line[k][1] - line[k - 1][1]);
    }
    const t = (target - walked) / step;
    out.push([line[k - 1][0] + (line[k][0] - line[k - 1][0]) * t, line[k - 1][1] + (line[k][1] - line[k - 1][1]) * t]);
  }
  out.push(line[line.length - 1]);
  return out;
}

/** 各片按边长 cell 布点、缝合 */
export function stitch(pieces: readonly FlatPiece[], cell: number): Sewn {
  // 缝线两边取同样的段数，不等长的一边就是吃势或抽褶
  const longest = new Map<string, number>();
  for (const { sides } of pieces) {
    for (const { seam, line } of sides) if (seam) longest.set(seam, Math.max(longest.get(seam) ?? 0, lengthOf(line)));
  }
  const segments = ({ seam, line }: FlatSide, size: number) => Math.max(1, Math.round((seam ? longest.get(seam)! : lengthOf(line)) / size));

  // 先给各片的每个点单独编号，再把缝在一起的并成一个
  const spots: Vector3[] = [];
  const parent: number[] = [];
  const root = (i: number): number => (parent[i] === i ? i : (parent[i] = root(parent[i])));
  const seams = new Map<string, number[]>();
  const drafts = pieces.map((piece) => {
    const size = piece.cell ?? cell;
    const outline: number[] = [];
    const runs: PanelMesh['outline']['runs'] = [];
    for (const side of piece.sides) {
      const count = segments(side, size);
      runs.push({ start: outline.length / 2, segments: count, stitched: false, lapped: !side.seam, fold: side.hidden ?? false });
      for (const [u, v] of divide(side.line, count).slice(0, -1)) outline.push(u, v);
    }
    const rim = outline.length / 2;
    const { uv, triangles } = triangulate(outline, size, piece.name);
    const base = spots.length;
    for (let i = 0; i < uv.length; i += 2) {
      parent.push(spots.length);
      spots.push(piece.place(uv[i], uv[i + 1]));
    }
    piece.sides.forEach(({ seam, reverse }, s) => {
      if (!seam) return;
      const { start, segments: count } = runs[s];
      const line = Array.from({ length: count + 1 }, (_, i) => base + ((start + i) % rim));
      if (reverse) line.reverse();
      const mate = seams.get(seam);
      if (!mate) seams.set(seam, line);
      else line.forEach((v, i) => (parent[root(v)] = root(mate[i])));
    });
    return { piece, uv, triangles, base, rim, runs };
  });

  const ids = new Map<number, number>();
  const points: Vector3[] = [], merged: number[] = [];
  const vertexOf = spots.map((spot, i) => {
    const r = root(i);
    let id = ids.get(r);
    if (id === undefined) {
      ids.set(r, (id = points.length));
      points.push(new Vector3());
      merged.push(0);
    }
    points[id].add(spot);
    merged[id]++;
    return id;
  });
  points.forEach((p, i) => p.divideScalar(merged[i]));

  const pinned = new Set<number>();
  const panels = drafts.map(({ piece, uv, triangles, base, rim, runs }): PanelMesh => {
    const vertices = Array.from({ length: uv.length / 2 }, (_, i) => vertexOf[base + i]);
    if (piece.pinned) vertices.forEach((v, i) => { if (piece.pinned!(uv[2 * i], uv[2 * i + 1])) pinned.add(v); });
    return {
      buttonRows: [],
      vertices,
      triangles,
      uv: Float32Array.from(uv),
      gather: vertices.map(() => 1),
      stiffness: vertices.map(() => piece.stiffness ?? 1),
      outline: { points: Float32Array.from(uv.slice(0, rim * 2)), runs, quilt: null, holes: null, marks: [] },
    };
  });
  return { points, curves: new Map([...seams].map(([name, line]) => [name, line.map((i) => vertexOf[i])])), panels, folds: [], pinned, cuff: new Set() };
}
