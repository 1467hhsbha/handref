import { Vector3 } from 'three';
import { LEG_SAMPLES, legClearance } from './legContact';
import { BodyShape, armCones, limbJoints } from './bodyShape';
import { FIGURES, perFigure, type Figure } from './figures';
import { without } from './partSet';
import { createTorsoPose, torsoPoseFromAngles, type TorsoAngles } from './joints';
import { SIDES, articulate, createFrames, type TorsoFrames } from './skeleton';

// 手臂通过前臂中轴（有手的连同各指的中轴）检查袖子所需空间，腿直接检查腿脚网格的表面间距。
const FOREARM = [0, 0.25, 0.5, 0.75, 1] as const;
/** 手露在袖子外面，手的表面与身体之间只隔着身上的衣服：离身体至少这么远（米） */
export const HAND_ROOM = 0.01;
/** 贴着身体滑动时求解用的余量（米）：求得的姿势总会差一丝，多让出这么多，沿路检查（approach.ts）就不会当成碰上而停住 */
export const CONTACT_MARGIN = 0.0005;
/** 前臂与手的中轴上要检查的点：所在关节、离关节的静止偏移，离身体、离另一只手臂至少多远。两只手可以相贴 */
const armSamples = perFigure((figure) => SIDES.map((side) => {
  const [, bend, end] = limbJoints(figure, side);
  const forearm = FOREARM.map((t) => ({ joint: bend, offset: figure.offsets[end].clone().multiplyScalar(t), room: figure.sleeveRoom, apart: figure.sleeveRoom }));
  // 手上各段的根部紧挨着手腕，只查远端
  const hand = armCones(figure).filter(({ joint }) => joint === end)
    .map(({ shape: { b, r2 } }) => ({ joint: end, offset: b.clone().sub(figure.rest[end]), room: HAND_ROOM + r2, apart: r2 }));
  return [...forearm, ...hand];
}));
/** 各条肢体上检查几处：先两条手臂，再两条腿，人台没有的不算 */
const limbSamples = perFigure((figure) => [
  ...(figure.arms ? armSamples(figure).map((samples) => samples.length) : []),
  ...(figure.grounded ? SIDES.map(() => LEG_SAMPLES) : []),
]);
const roomSamples = (figure: Figure) => limbSamples(figure).reduce((sum, n) => sum + n, 0);
/** 其中手臂上的几处，按 SIDES 的次序排在最前 */
export const armRoomSamples = (figure: Figure) => (figure.arms ? armSamples(figure).flat().length : 0);
/** 固定骨盆，肢体间隙与地面高度无关。返回值复用到下次调用。 */
export function jointFrames(figure: Figure, angles: TorsoAngles): TorsoFrames {
  return articulate(torsoPoseFromAngles(angles, pose), framesOf(figure));
}

/** 各处（limbSamples）扣除所需空间后的净间距（米）。负值表示空间不足。 */
export function limbClearance(frames: TorsoFrames, out: Float64Array): Float64Array {
  const { figure } = frames;
  if (figure.arms) armsClearance(frames, out);
  if (figure.grounded) legClearance(frames, out.subarray(armRoomSamples(figure)));
  return out;
}

/** 只算两条手臂的 */
export function armsClearance(frames: TorsoFrames, out: Float64Array): void {
  const { figure } = frames, body = bodyOf(figure).setPose(frames);
  SIDES.forEach((_, arm) => armClearance(body, frames, arm, out.subarray((arm * armRoomSamples(figure)) / SIDES.length)));
}

/** 第 arm 条（SIDES）手臂上各处的净间距。body 已摆成 frames */
export function armClearance(body: BodyShape, { figure, p, q }: TorsoFrames, arm: number, out: Float64Array): void {
  const { all, limb } = body.parts;
  const other = limb[SIDES[1 - arm]], trunk = without(without(all, limb[SIDES[arm]]), other);
  armSamples(figure)[arm].forEach(({ joint, offset, room, apart }, k) => {
    at.copy(offset).applyQuaternion(q[joint]).add(p[joint]);
    out[k] = Math.min(body.distance(at.x, at.y, at.z, trunk) - room, body.distance(at.x, at.y, at.z, other) - apart);
  });
}

/** 各条肢体（先前臂，后腿）离身体最近的一处的净间距（米） */
export function nearestClearance(frames: TorsoFrames): number[] {
  limbClearance(frames, room);
  let end = 0;
  return limbSamples(frames.figure).map((count) => Math.min(...room.subarray(end, (end += count))));
}

const bodyOf = perFigure((figure) => new BodyShape(figure));
const framesOf = perFigure(createFrames);
const pose = createTorsoPose();
const at = new Vector3();
const room = new Float64Array(Math.max(...[...Object.values(FIGURES.upper), FIGURES.lower, FIGURES.full].map(roomSamples)));
