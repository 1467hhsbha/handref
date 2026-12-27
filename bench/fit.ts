import { Vector3 } from 'three';
import { solveLeastSquares } from '../src/math/leastSquares';
import { BodyShape } from '../src/torso/bodyShape';
import type { Figure, FittedShape } from '../src/torso/figures';
import { createTorsoPose, torsoPoseFromAngles, type TorsoAngles } from '../src/torso/joints';
import { LinearBlendSkin } from '../src/torso/skinning';
import { createFrames, restFrames, torsoForwardKinematics } from '../src/torso/skeleton';
import type { SkinnedMeshData } from './human';

/** 基本形的初值 */
export const ellipsoid = (joint: FittedShape['joint'], central: boolean, blend: number, c: Vector3, r: Vector3, cut = false): FittedShape => ({ joint, central, blend, cut, kind: 'ellipsoid', numbers: [...c, ...r] });
export const cone = (joint: FittedShape['joint'], central: boolean, blend: number, a: Vector3, b: Vector3, r1: number, r2: number, cut = false): FittedShape => ({ joint, central, blend, cut, kind: 'cone', numbers: [...a, ...b, r1, r2] });

/** 取样的间距（米）；拟合的轮数 */
const SAMPLE = 0.022;
const ROUNDS = 30;
/** 各基本形离初值最多移动多远（米）、粗细变到几倍，与留在初值附近的力度：放得太开，个别基本形会缩成薄片藏在别的里面 */
const SHIFT = 0.05;
/** 腿段圆锥台沿前后方向允许的偏移（米）。两段自由错开时，端球会从交叠区顶出大腿前侧或小腿后侧。 */
const LEG_DEPTH_SHIFT = 0.016;
export const RADIUS = [0.78, 1.35];
const HOLD = 0.5;
/** 网格露在基本形外面比陷在里面更糟：布贴着基本形，露出来的人台会穿出衣服 */
const OUTSIDE = 5;

/**
 * 用基本形拟合网格：各个姿势下网格（蒙皮后）的顶点都落在基本形合并的表面上。布料的碰撞、衣服的版型用的是这组基本形。
 * layout 为初值；figureOf 由基本形得到人台；fits 选出参与拟合的顶点，spacing 为它们取样的间距，cover 给出各顶点要埋进基本形多深（米），
 * standing 为第一个姿势（站立）里基本形鼓出网格的权重。
 * errors 给出一组基本形在各姿势下，取样点离表面的距离（米，正的在外面），由小到大
 */
export function fitShapes({ positions, joints, weights }: SkinnedMeshData, poses: TorsoAngles[], layout: FittedShape[], figureOf: (shapes: FittedShape[]) => Figure, fits: (v: number) => boolean, { spacing = SAMPLE, cover = (_: number): number => 0, standing = 1 } = {}) {
  const shapesOf = (values: ArrayLike<number>): FittedShape[] => {
    let o = 0;
    return layout.map((shape) => ({ ...shape, numbers: shape.numbers.map(() => values[o++]) }));
  };

  // 均匀取样。坐下时两腿的屈曲和外展角度不同，左右都取
  const taken = new Set<string>(), samples: number[] = [];
  for (let i = 0; i < positions.length / 3; i++) {
    const cell = [...positions.subarray(i * 3, i * 3 + 3)].map((c) => Math.floor(c / spacing)).join();
    if (!fits(i) || taken.has(cell)) continue;
    taken.add(cell);
    samples.push(i);
  }
  const covers = samples.map(cover);
  const start = Float64Array.from(layout.flatMap((shape) => shape.numbers));
  const first = figureOf(shapesOf(start));
  const skin = new LinearBlendSkin(restFrames(first), joints, weights);
  const posed = poses.map((angles) => {
    const frames = torsoForwardKinematics(torsoPoseFromAngles(angles, createTorsoPose()), createFrames(first));
    skin.setPose(frames);
    const x = new Float32Array(samples.length * 3);
    samples.forEach((i, k) => skin.apply(i, positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2], false, x, k * 3));
    return { frames, x };
  });
  const distances = (shapes: FittedShape[], out: Float64Array | number[]) => {
    const body = new BodyShape(figureOf(shapes));
    let n = 0;
    for (const { frames, x } of posed) {
      body.setPose(frames);
      for (let k = 0; k < x.length; k += 3) out[n++] = body.distance(x[k], x[k + 1], x[k + 2]);
    }
  };

  const count = samples.length * posed.length;
  const fitted = start.slice();
  const shift = layout.flatMap(({ kind, central, numbers, joint }) => {
    const legAxis = kind === 'cone' && (joint === 'hip' || joint === 'knee');
    return numbers.map((_, k) => {
      const axis = k < (kind === 'cone' ? 6 : 3);
      if (!axis) return null; // 半径按比例约束
      if (central && k % 3 === 0) return 0;
      return legAxis && k % 3 === 2 ? LEG_DEPTH_SHIFT : SHIFT;
    });
  });
  solveLeastSquares(
    {
      lower: start.map((s, k) => (shift[k] === null ? s * RADIUS[0] : s - shift[k])),
      upper: start.map((s, k) => (shift[k] === null ? s * RADIUS[1] : s + shift[k])),
      residualCount: count + start.length,
      residuals(values, out) {
        distances(shapesOf(values), out);
        for (let k = 0; k < count; k++) {
          out[k] += covers[k % samples.length];
          out[k] *= out[k] > 0 ? OUTSIDE : k < samples.length ? standing : 1;
        }
        // 看不出差别的方向上留在初值附近
        values.forEach((value, k) => (out[count + k] = (value - start[k]) * HOLD));
      },
    },
    fitted,
    ROUNDS,
  );
  return {
    shapes: shapesOf(fitted),
    errors(shapes: FittedShape[]): number[] {
      const out: number[] = [];
      distances(shapes, out);
      return out.sort((a, b) => a - b);
    },
  };
}
