import type { CutOutline } from '../garment/cut';
import { bindPoint } from '../garment/panelMesh';
import { buildGarment, patternId, type GarmentMesh } from '../garment/pattern';
import { garmentSpec } from '../garment/garments';
import type { ClothRecord } from '../garment/clothArchive';

type Point = [number, number];

/** 轮廓上的一条线：从第 start 个点起的各点（含终点），与各点沿线走过的比例 */
function runLine({ points, runs }: CutOutline, run: number) {
  const { start, segments } = runs[run], count = points.length / 2;
  const line = Array.from({ length: segments + 1 }, (_, i): Point => {
    const v = (start + i) % count;
    return [points[2 * v], points[2 * v + 1]];
  });
  const along = [0];
  for (let i = 1; i <= segments; i++) along.push(along[i - 1] + Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]));
  return { line, along: along.map((d) => d / along[segments]) };
}

/** 新轮廓的各点对应旧轮廓上的哪里：两版的线一一对应，同一条线上走过的比例相同就是同一点 */
function matchOutline(from: CutOutline, to: CutOutline): Point[] {
  return to.runs.flatMap((_, run) => {
    const old = runLine(from, run);
    let i = 0;
    return runLine(to, run).along.slice(0, -1).map((t): Point => {
      while (old.along[i + 1] < t) i++;
      const w = (t - old.along[i]) / (old.along[i + 1] - old.along[i]);
      const [a, b] = [old.line[i], old.line[i + 1]];
      return [a[0] + (b[0] - a[0]) * w, a[1] + (b[1] - a[1]) * w];
    });
  });
}

/** 轮廓从 outline 变成 target 时，片内一点跟着到哪里：均值坐标（Floater 2003），离轮廓越近越跟着附近的边走 */
function carry(outline: Float32Array, target: Point[], u: number, v: number): Point {
  const n = target.length;
  const x = (i: number) => outline[2 * (i % n)] - u, y = (i: number) => outline[2 * (i % n) + 1] - v;
  // 从这一点看，轮廓第 i 段所张角度的一半的正切
  const half = target.map((_, i) => {
    const [ax, ay, bx, by] = [x(i), y(i), x(i + 1), y(i + 1)];
    return (Math.hypot(ax, ay) * Math.hypot(bx, by) - ax * bx - ay * by) / (ax * by - ay * bx);
  });
  let sum = 0, pu = 0, pv = 0;
  target.forEach(([tu, tv], i) => {
    const w = (half[i] + half[(i + n - 1) % n]) / Math.hypot(x(i), y(i));
    sum += w;
    pu += w * tu;
    pv += w * tv;
  });
  return [pu / sum, pv / sum];
}

/** 各片版片的三角形（裁片顶点的下标） */
function panelTriangles({ cut, panel }: GarmentMesh): number[][] {
  const pieces: number[][] = [];
  panel.forEach((p, t) => (pieces[p] ??= []).push(...cut.index.subarray(3 * t, 3 * t + 3)));
  return pieces;
}

/**
 * 同一件衣服换了网格疏密：新网格的每个点找到旧裁片上的同一处，取那里的位置。
 * 曲面上的版片展平后，形状随疏密略有不同（腰头差两厘米多），不能直接拿纸样坐标去对
 */
function resampleCloth(from: GarmentMesh, to: GarmentMesh, particles: Float32Array): Float32Array {
  const old = panelTriangles(from), out = new Float32Array(to.positions.length);
  panelTriangles(to).forEach((triangles, p) => {
    const outline = to.sheet.outlines[p], rim = matchOutline(from.sheet.outlines[p], outline);
    const vertices = [...new Set(triangles)].sort((a, b) => a - b);
    vertices.forEach((c, i) => {
      // 每片的顶点先是轮廓一圈
      const [u, v] = rim[i] ?? carry(outline.points, rim, to.cut.uv[2 * c], to.cut.uv[2 * c + 1]);
      const at = bindPoint(old[p], from.cut.uv, u, v);
      for (let k = 0; k < 3; k++) {
        const x = (corner: number) => particles[3 * from.cut.vertex[corner] + k];
        out[3 * to.cut.vertex[c] + k] = at.wa * x(at.a) + at.wb * x(at.b) + at.wc * x(at.c);
      }
    });
  });
  return out;
}

/** 西裤的网格边长原来是这么多（米），布点多一倍 */
const OLD_TROUSERS_CELL = 0.012;
/** 那时网格的点数。转换过的存档凭它跳过，不必每次打开网页都做一遍网格 */
const OLD_TROUSERS_VERTICES = 6781;

/** 两种疏密的西裤网格。遇到旧存档才做，且只做一次 */
let trousers: ReturnType<typeof trousersMeshes> | undefined;
function trousersMeshes() {
  const spec = garmentSpec('trousers', 'regular', 'female');
  const from = buildGarment({ ...spec, cell: OLD_TROUSERS_CELL }), to = buildGarment(spec);
  return { from, to, old: patternId(from), current: patternId(to) };
}

/** 西裤的布点减半：旧布形换到新网格上，褶子的位置不变。返回是否有改动 */
export function coarserTrousers({ options, shape }: Pick<ClothRecord, 'options' | 'shape'>): boolean {
  if (options.kind !== 'trousers' || shape.particles.length !== 3 * OLD_TROUSERS_VERTICES) return false;
  const { from, to, old, current } = (trousers ??= trousersMeshes());
  if (shape.pattern !== old) return false;
  shape.particles = resampleCloth(from, to, shape.particles);
  shape.pattern = current;
  return true;
}
