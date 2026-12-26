import { TORSO_ANGLE_COUNT, TORSO_DOFS, type TorsoAngles } from '../torso/joints';
import { baseName } from '../torso/skeleton';

const WRISTS = TORSO_DOFS.filter(({ joint }) => baseName(joint) === 'wrist').map(({ index }) => index);

/** 手腕原来不能弯，微调过的姿势里没有它的角度：在它的位置上补 0，手照旧顺着前臂。返回是否有改动 */
export function wristAngles(angles: TorsoAngles): boolean {
  if (angles.length !== TORSO_ANGLE_COUNT - WRISTS.length) return false;
  for (const index of WRISTS) angles.splice(index, 0, 0);
  return true;
}
