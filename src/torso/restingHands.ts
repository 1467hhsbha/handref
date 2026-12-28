import { Quaternion, Vector3 } from 'three';
import type { HandSide } from '../hand/skeleton';
import { solveLeastSquares } from '../math/leastSquares';
import { BodyShape, armCones, partsOf } from './bodyShape';
import { perFigure, type Figure } from './figures';
import { TORSO_LOWER, TORSO_UPPER, jointDofs, type TorsoAngles } from './joints';
import { CONTACT_MARGIN, HAND_ROOM, armClearance, armRoomSamples, jointFrames } from './limbRoom';
import { ARM_JOINTS, SIDES, limbName, torsoJoint, type TorsoFrames } from './skeleton';

/** 手搭在腿上：腿或躯干动时手留在腿上的原处，手臂跟着解；拖的是这条手臂时才会离开 */
export interface RestingHand {
  side: HandSide;
  /** 手搭着的那一段：大腿（髋）或小腿（膝） */
  segment: number;
  /** 手腕在这一段的局部坐标中的位置、朝向 */
  position: Vector3;
  rotation: Quaternion;
}

/** 手的表面离腿不超过所需空间再加这么多，就算搭在上面（米） */
const TOUCHING = 0.004;
/** 手在腿上挪开这么远（米）、转过这么多（弧度），与手臂各关节合计转过 1 弧度代价相当 */
const POSITION_SIGMA = 0.002;
const ROTATION_SIGMA = 0.05;
/** 一步只转几度，从上一步的手臂出发，几轮就收敛 */
const ITERATIONS = 5;
/** 手臂侵入身体这么多（米）的代价：手够不着原处时宁可在腿上滑开，也不碰进身体 */
const ROOM_SIGMA = 0.0002;

const bodyOf = perFigure((figure) => new BodyShape(figure));
const legSegments = perFigure((figure) => (figure.grounded ? SIDES.flatMap((side) => (['hip', 'knee'] as const).map((name) => {
  const joint = torsoJoint(limbName(name, side));
  return { joint, parts: partsOf(figure, (p) => p.joint === joint) };
})) : []));
const armDofs = Object.fromEntries(SIDES.map((side) => [side, ARM_JOINTS.flatMap((name) => jointDofs(torsoJoint(limbName(name, side))).map((d) => d.index))])) as Record<HandSide, number[]>;
const wristOf = (side: HandSide) => torsoJoint(limbName('wrist', side));

/** 姿势 angles 下搭在腿上、又不归这次转动的自由度 moving 管的手 */
export function restingHands(figure: Figure, angles: TorsoAngles, moving: readonly number[]): RestingHand[] {
  if (!figure.arms || !figure.grounded) return [];
  const frames = jointFrames(figure, angles), body = bodyOf(figure).setPose(frames);
  return SIDES.filter((side) => !moving.some((i) => armDofs[side].includes(i))).flatMap((side) => {
    const wrist = wristOf(side);
    const hand = armCones(figure).filter(({ joint }) => joint === wrist);
    const gaps = legSegments(figure).map(({ joint, parts }) => ({
      joint,
      gap: Math.min(...hand.map(({ shape: { b, r2 } }) => {
        at.copy(b).sub(figure.rest[wrist]).applyQuaternion(frames.q[wrist]).add(frames.p[wrist]);
        return body.distance(at.x, at.y, at.z, parts) - r2 - HAND_ROOM;
      })),
    }));
    const nearest = gaps.reduce((a, b) => (b.gap < a.gap ? b : a));
    if (nearest.gap > TOUCHING) return [];
    const inverse = frames.q[nearest.joint].clone().invert();
    return [{
      side,
      segment: nearest.joint,
      position: frames.p[wrist].clone().sub(frames.p[nearest.joint]).applyQuaternion(inverse),
      rotation: inverse.multiply(frames.q[wrist]),
    }];
  });
}

/** 腿、躯干摆成 angles 后，把手放回腿上的原处，返回连同手臂的角度。previous：上一步的姿势，手臂从它开始解，尽量少动 */
export function carryHand(figure: Figure, { side, segment, position, rotation }: RestingHand, previous: TorsoAngles, angles: TorsoAngles): TorsoAngles {
  const dofs = armDofs[side], wrist = wristOf(side), posed = [...angles];
  const samples = armRoomSamples(figure) / SIDES.length, arm = SIDES.indexOf(side);
  const write = (values: Float64Array) => dofs.forEach((i, k) => (posed[i] = values[k]));
  const start = Float64Array.from(dofs, (i) => previous[i]);
  const values = start.slice();
  solveLeastSquares({
    lower: Float64Array.from(dofs, (i) => TORSO_LOWER[i]),
    upper: Float64Array.from(dofs, (i) => TORSO_UPPER[i]),
    residualCount: 6 + samples + dofs.length,
    residuals(params, out) {
      write(params);
      const frames = jointFrames(figure, posed);
      at.copy(position).applyQuaternion(frames.q[segment]).add(frames.p[segment]).sub(frames.p[wrist]).divideScalar(POSITION_SIGMA).toArray(out);
      rotationError(frames, segment, wrist, rotation).divideScalar(ROTATION_SIGMA).toArray(out, 3);
      const room = out.subarray(6, 6 + samples);
      armClearance(bodyOf(figure).setPose(frames), frames, arm, room);
      room.forEach((d, k) => (room[k] = Math.min(d - CONTACT_MARGIN, 0) / ROOM_SIGMA));
      dofs.forEach((_, k) => (out[6 + samples + k] = params[k] - start[k]));
    },
  }, values, ITERATIONS);
  write(values);
  return posed;
}

/** 手的朝向与它搭在腿上时的朝向差多少（旋转向量，小角度近似） */
function rotationError({ q }: TorsoFrames, segment: number, wrist: number, rotation: Quaternion): Vector3 {
  turn.copy(q[segment]).multiply(rotation).multiply(inverse.copy(q[wrist]).invert());
  return error.set(turn.x, turn.y, turn.z).multiplyScalar(turn.w < 0 ? -2 : 2);
}

const at = new Vector3();
const error = new Vector3();
const turn = new Quaternion();
const inverse = new Quaternion();
