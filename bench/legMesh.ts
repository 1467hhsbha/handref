import type { Vector3 } from 'three';
import { RIB_CUT } from '../src/torso/figures';
import { limbName, torsoJoint, type LegJoint } from '../src/torso/skeleton';
import { roundForefeet } from './forefoot';
import { bendSpine, cutForm, loadHuman, poseHuman, sideOf, smoothForm, standLegs, type SkinnedMeshData } from './human';

/** 只取这个高度以下的躯干（米）：人台在肋骨下平切，多留一些由切面切掉 */
const TOP = 1.24;

export interface LegForm extends SkinnedMeshData {
  /** 右侧各关节的静止位置 */
  rest: Record<LegJoint, Vector3>;
}

/** MakeHuman 的骨骼 → 人台的骨架；手臂、头部的骨骼不要 */
export function legJoint(bone: string): number | null {
  if (/^(root|spine|pelvis)/.test(bone)) return torsoJoint('pelvis');
  if (bone.startsWith('upperleg')) return torsoJoint(limbName('hip', sideOf(bone)));
  if (bone.startsWith('lowerleg')) return torsoJoint(limbName('knee', sideOf(bone)));
  if (/^(foot|toe)/.test(bone)) return torsoJoint(limbName('ankle', sideOf(bone)));
  return null;
}

/** 下半身人台的网格，在肋骨下平切 */
export function bakeLegs(): LegForm {
  const human = loadHuman();
  const { moves, rest } = standLegs(human);
  const { faces, ...posed } = poseHuman(human, legJoint, moves, Object.values(rest));
  const mesh = roundForefeet(faces.filter((face) => face.some((v) => posed.positions[v * 3 + 1] < TOP)), posed);
  smoothForm(mesh, [torsoJoint('pelvis')], TOP - 0.03);
  const legs = cutForm(mesh, RIB_CUT, torsoJoint('pelvis'));
  bendSpine(legs);
  return { ...legs, rest };
}
