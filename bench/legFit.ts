import { Vector3 } from 'three';
import { RIB_CUT, lowerFigure, type FittedShape, type LegData } from '../src/torso/figures';
import type { TorsoAngles } from '../src/torso/joints';
import { baseName } from '../src/torso/skeleton';
import { INFLUENCES } from '../src/torso/skinning';
import { cone, ellipsoid, fitShapes } from './fit';
import type { LegForm } from './legMesh';

/** 站立时基本形鼓出网格外面的部分加重这么多倍：弯曲姿势里腿根的折缝埋着许多点，会把整圈胯都拉鼓，而站着时布正贴着胯垂下 */
const STANDING = 5;

/** 脚露在外面，显示的网格不往里收（formFile.ts），基本形要包住它：衣摆扫过时脚跟、脚踝不会穿出来（米） */
const FOOT_COVER = 0.003;
const isFoot = ({ joints }: LegForm, i: number) => baseName(joints[i * INFLUENCES]) === 'ankle';

const v = (x: number, y: number, z: number) => new Vector3(x, y, z);

/** 基本形的排法：躯干四个，每侧十一个。rest 为右腿各关节的位置 */
const templates = ({ hip, knee, ankle }: LegForm['rest']): FittedShape[] => {
  const from = (joint: Vector3, x: number, y: number, z: number) => v(x, y, z).add(joint);
  return [
    ellipsoid('pelvis', true, 0, v(0, 0.9, 0), v(0.16, 0.12, 0.1)),
    ellipsoid('pelvis', true, 0.05, v(0, 0.98, 0), v(0.15, 0.12, 0.1)),
    ellipsoid('pelvis', true, 0.05, v(0, 1.07, 0), v(0.13, 0.12, 0.09)),
    ellipsoid('chest', true, 0.06, v(0, 1.22, 0), v(0.13, 0.15, 0.095), true),
    // 臀
    ellipsoid('pelvis', false, 0.04, v(-0.07, 0.88, -0.05), v(0.08, 0.09, 0.08)),
    // 大腿、小腿各是一整根圆台：分成两段的话，平滑合并会在接头处鼓出一圈，布搭上去像多了个骨节。
    // 大腿的上端埋进胯里，不露出端球；股四头肌、腘绳肌、胯外侧顺着它各补一块，腿肚补一块
    cone('hip', false, 0.03, from(hip, 0.014, -0.03, 0), from(knee, 0, 0.02, 0.005), 0.08, 0.052),
    ellipsoid('hip', false, 0.03, from(hip, 0, -0.14, 0.04), v(0.07, 0.17, 0.065)),
    ellipsoid('hip', false, 0.03, from(hip, 0.01, -0.14, -0.02), v(0.065, 0.17, 0.055)),
    ellipsoid('hip', false, 0.03, from(hip, -0.01, -0.05, 0.01), v(0.055, 0.09, 0.07)),
    cone('knee', false, 0.03, from(knee, 0, -0.02, 0), from(ankle, 0, 0.02, 0), 0.05, 0.034),
    ellipsoid('knee', false, 0.03, from(knee, 0, -0.13, -0.025), v(0.05, 0.1, 0.045)),
    // 脚：脚跟、脚底、脚背、脚掌与脚趾
    ellipsoid('ankle', false, 0.03, v(ankle.x, 0.037, ankle.z - 0.025), v(0.032, 0.037, 0.042)),
    cone('ankle', false, 0.03, v(ankle.x, 0.029, ankle.z - 0.02), v(ankle.x - 0.01, 0.026, ankle.z + 0.09), 0.029, 0.026),
    cone('ankle', false, 0.03, from(ankle, 0, 0, 0), v(ankle.x - 0.008, 0.034, ankle.z + 0.1), 0.034, 0.026),
    ellipsoid('ankle', false, 0.025, v(ankle.x - 0.012, 0.022, ankle.z + 0.13), v(0.045, 0.022, 0.06)),
  ];
};

/** 用基本形拟合下半身人台的网格。errors：各姿势下取样点离表面的距离（米，正的在外面），由小到大 */
export function fitLegs(form: LegForm, poses: TorsoAngles[]): { data: LegData; errors: number[] } {
  const { hip, knee, ankle, toe } = form.rest;
  const joints: LegData['joints'] = { hip: [...hip], knee: [...knee], ankle: [...ankle], toe: [...toe] };
  const layout = templates(form.rest);
  const { shapes, errors } = fitShapes(form, poses, layout, (shapes) => lowerFigure({ joints, shapes }), (i) => form.positions[3 * i + 1] <= RIB_CUT.point.y - 0.005, { standing: STANDING, cover: (i) => (isFoot(form, i) ? FOOT_COVER : 0) });
  // 跪坐时脚底朝上，会顶住裙摆。脚部网格没有内收，前掌要包住采样点之间的脚尖。
  // 由模板确定前掌，拟合后的脚跟中心也可能越过踝关节。
  const toes = layout.findIndex(({ joint, kind, numbers }) => joint === 'ankle' && kind === 'ellipsoid' && numbers[2] > ankle.z);
  encloseToes(shapes[toes], form.positions);
  return { data: { joints, shapes }, errors: errors(shapes) };
}

/** 固定脚背高度，求出能包住前脚掌底面所有顶点的最小扩张量。左右脚共用镜像的碰撞体。 */
function encloseToes(toes: FittedShape, positions: Float32Array): void {
  const [x, y, z, rx, ry, rz] = toes.numbers;
  let margin = 0;
  for (let i = 0; i < positions.length; i += 3) {
    const [px, py, pz] = positions.subarray(i, i + 3);
    if (pz < z || py > y) continue;
    const outside = (m: number) => Math.hypot(
      (Math.abs(px) + x) / (rx + m), (py - y + m / 2) / (ry + m / 2), (pz - z) / (rz + m / 2),
    ) > 1;
    if (!outside(margin)) continue;
    let lo = margin, hi = Math.hypot(px, py, pz) * 2;
    while (hi - lo > 0.00001) {
      const mid = (lo + hi) / 2;
      if (outside(mid)) lo = mid;
      else hi = mid;
    }
    margin = hi;
  }
  toes.numbers = [x, y - margin / 2, z, rx + margin, ry + margin / 2, rz + margin / 2];
}
