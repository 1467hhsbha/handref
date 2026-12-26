import { MathUtils, Quaternion, Vector3 } from 'three';
import type { Cut } from '../src/math/clip';
import { solveLeastSquares } from '../src/math/leastSquares';
import { FIGURES, BODY_NECK_CUT } from '../src/torso/figures';
import { SIDES, limbName, torsoJoint } from '../src/torso/skeleton';
import { INFLUENCES } from '../src/torso/skinning';
import { roundForefeet } from './forefoot';
import { about, bendSpine, cutForm, loadHuman, moveBoth, poseHuman, sideOf, smoothForm, standLegs, type SkinnedMeshData } from './human';
import { legJoint } from './legMesh';

/** 右侧（及中线）各关节的静止位置。腿与下半身人台相同 */
export interface BodyForm extends SkinnedMeshData {
  rest: Record<'chest' | 'neck' | 'shoulder' | 'elbow' | 'wrist', Vector3>;
}

/** 头不要：只取这个高度以下（米），多留一些由颈部的切面切掉 */
const TOP = 1.62;
/** 躯干磨到颈根为止（米）：再往上靠近切口 */
const SMOOTH_TOP = 1.5;
/** 手从手腕往上这么远处平切（米） */
const WRIST_TRIM = 0.004;

/** 大腿内侧从高度 from 往上逐渐靠拢，到 to 时间隙只剩 1 - share，过了裆底（crotch）不再收；离正中 across 以外不动（米） */
const THIGHS = { from: 0.66, to: 0.785, crotch: [0.83, 0.86], share: 0.92, across: [0.014, 0.055] } as const;

/** 胸部在人体空间中的范围（米）：离正中、高度 */
const BUST = { across: [0.03, 0.14], height: [1.16, 1.34], front: 0.05 } as const;
/** 离胸点多远的一圈决定圆顺后的曲面；由里向外从新曲面过渡回原来的形状（米） */
const BUST_RING = [0.032, 0.07] as const;
const BUST_BLEND = [0.034, 0.062] as const;

/** 腿之外，脊柱、锁骨、颈都算躯干；手随前臂，随后切掉 */
function bodyJoint(bone: string): number {
  if (bone.startsWith('upperarm')) return torsoJoint(limbName('shoulder', sideOf(bone)));
  if (/^(lowerarm|wrist|metacarpal|finger)/.test(bone)) return torsoJoint(limbName('elbow', sideOf(bone)));
  return legJoint(bone) ?? torsoJoint('pelvis');
}

/** 全身人台的网格：双臂垂下、双腿站立，颈部与手腕平切 */
export function bakeBody(): BodyForm {
  const human = loadHuman();
  const { moves, rest: legs } = standLegs(human);
  const { marker } = human;
  const [shoulder, elbow, wrist] = [marker('upperarm01.R', 'head'), marker('lowerarm01.R', 'head'), marker('wrist.R', 'head')];
  // 手臂垂下的方向沿用上半身人台，两者共用一套姿势
  const { rest: hanging } = FIGURES.upper.female;
  const toward = (from: Vector3, to: Vector3, joints: readonly ['shoulder' | 'elbow', 'elbow' | 'wrist']) => {
    const [a, b] = joints.map((joint) => hanging[torsoJoint(limbName(joint, 'right'))]);
    return new Quaternion().setFromUnitVectors(to.clone().sub(from).normalize(), b.clone().sub(a).normalize());
  };
  const upper = about(shoulder, shoulder, toward(shoulder, elbow, ['shoulder', 'elbow']));
  const hung = elbow.clone().applyMatrix4(upper);
  const fore = about(elbow, hung, toward(elbow, wrist, ['elbow', 'wrist']));
  moveBoth(moves, 'shoulder', upper);
  moveBoth(moves, 'elbow', fore);
  const rest = { chest: marker('spine03', 'head'), neck: marker('neck01', 'head'), shoulder, elbow: hung, wrist: wrist.applyMatrix4(fore) };


  const { faces, ...posed } = poseHuman(human, bodyJoint, moves, [...Object.values(legs), ...Object.values(rest)]);
  const mesh = roundForefeet(faces.filter((face) => face.every((v) => posed.positions[v * 3 + 1] < TOP)), posed);
  smoothForm(mesh, [torsoJoint('pelvis'), ...SIDES.flatMap((side) => [torsoJoint(limbName('shoulder', side)), torsoJoint(limbName('elbow', side))])], SMOOTH_TOP);
  roundBust(mesh);
  closeThighs(mesh);
  let form = cutForm(mesh, BODY_NECK_CUT, torsoJoint('pelvis'));
  for (const side of SIDES) {
    const joint = torsoJoint(limbName('elbow', side));
    const { joints, weights } = form;
    const forearm = (v: number) => [0, 1, 2, 3].some((k) => joints[v * INFLUENCES + k] === joint && weights[v * INFLUENCES + k] > 0.9);
    form = cutForm(form, wristCut(rest, side === 'right' ? 1 : -1), joint, forearm);
  }
  bendSpine(form);
  return { ...form, rest };
}

/** 人台的胸部是一整片圆顺的弧面。用胸点外圈拟合的二次曲面替换中间，去掉尖点 */
function roundBust({ positions, joints }: Pick<SkinnedMeshData, 'positions' | 'joints'>): void {
  const within = (value: number, [low, high]: readonly [number, number]) => value > low && value < high;
  for (const side of [-1, 1]) {
    const bust: number[] = [];
    for (let v = 0; v < positions.length / 3; v++) {
      const [x, y, z] = positions.subarray(3 * v, 3 * v + 3);
      if (joints[v * INFLUENCES] === torsoJoint('pelvis') && within(x * side, BUST.across) && within(y, BUST.height) && z > BUST.front) bust.push(v);
    }
    const [cx, cy] = positions.subarray(3 * bust.reduce((a, b) => (positions[3 * b + 2] > positions[3 * a + 2] ? b : a)));
    /** 胸点为原点，以外圈半径为单位 */
    const local = (v: number) => [(positions[3 * v] - cx) / BUST_RING[1], (positions[3 * v + 1] - cy) / BUST_RING[1]];
    const away = (v: number) => Math.hypot(...local(v)) * BUST_RING[1];
    const surface = (v: number, c: Float64Array) => {
      const [x, y] = local(v);
      return c[0] + c[1] * x + c[2] * y + c[3] * x * x + c[4] * x * y + c[5] * y * y;
    };
    const ring = bust.filter((v) => within(away(v), BUST_RING));
    const fitted = new Float64Array(6);
    solveLeastSquares({
      lower: new Float64Array(6).fill(-1), upper: new Float64Array(6).fill(1), residualCount: ring.length,
      residuals: (c, out) => ring.forEach((v, i) => (out[i] = surface(v, c) - positions[3 * v + 2])),
    }, fitted, 20);
    for (const v of bust) positions[3 * v + 2] = MathUtils.lerp(surface(v, fitted), positions[3 * v + 2], MathUtils.smoothstep(away(v), ...BUST_BLEND));
  }
}

/** 两腿之间的缝往上收成尖角：磨平表面时缝的顶端会撑圆，正面看像一个孔 */
function closeThighs({ positions }: Pick<SkinnedMeshData, 'positions'>): void {
  const { smoothstep } = MathUtils;
  for (let o = 0; o < positions.length; o += 3) {
    const [x, y] = positions.subarray(o, o + 2);
    positions[o] -= x * THIGHS.share * smoothstep(y, THIGHS.from, THIGHS.to) * (1 - smoothstep(y, ...THIGHS.crotch)) * (1 - smoothstep(Math.abs(x), ...THIGHS.across));
  }
}

function wristCut({ elbow, wrist }: BodyForm['rest'], mirror: 1 | -1): Cut {
  const normal = wrist.clone().sub(elbow).normalize();
  const point = wrist.clone().addScaledVector(normal, -WRIST_TRIM);
  for (const v of [normal, point]) v.x *= mirror;
  return { point, normal };
}
