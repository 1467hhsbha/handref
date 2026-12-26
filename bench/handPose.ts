import { Quaternion, Vector3 } from 'three';
import { SIDES } from '../src/torso/skeleton';
import type { Human } from './human';

/** 指尖之间的间距收到指根的这么多倍：四指并拢，略朝中指靠 */
const TIPS = 0.8;
/** 拇指在手掌平面内离手的长轴的角度（弧度）：自然垂手时贴在食指旁边，不朝掌心伸 */
const THUMB = 0.2;

/** MakeHuman 的五指是张开的。绕指根收成自然垂手的样子，指节原有的弯曲不变。就地改 points，骨骼的位置随之更新 */
export function relaxHands({ points, skin, marker }: Human): void {
  for (const side of SIDES) {
    const end = side === 'right' ? 'R' : 'L';
    const root = (finger: number) => marker(`finger${finger}-1.${end}`, 'head');
    const reach = (finger: number) => marker(`finger${finger}-3.${end}`, 'tail').sub(root(finger));
    /** 手的长轴，与从中指指向食指的横轴 */
    const along = root(3).sub(marker(`wrist.${end}`, 'head')).normalize();
    const across = root(2).sub(root(5));
    across.addScaledVector(along, -across.dot(along)).normalize();
    const palm = along.clone().cross(across), middle = root(3);
    const turns = [2, 3, 4, 5].map((finger) => {
      const direction = reach(finger), offset = root(finger).sub(middle).dot(across);
      const splay = Math.atan2(direction.dot(across), direction.dot(along));
      return { finger, turn: new Quaternion().setFromAxisAngle(palm, Math.atan2((TIPS - 1) * offset, direction.dot(along)) - splay) };
    });
    const thumb = along.clone().multiplyScalar(Math.cos(THUMB)).addScaledVector(across, Math.sin(THUMB));
    turns.push({ finger: 1, turn: new Quaternion().setFromUnitVectors(reach(1).normalize(), thumb) });
    for (const { finger, turn } of turns) {
      const centre = root(finger), bones = [1, 2, 3].map((n) => `finger${finger}-${n}.${end}`);
      skin.forEach((weights, i) => {
        const share = bones.reduce((sum, bone) => sum + (weights.get(bone) ?? 0), 0);
        if (share) points[i].lerp(moved.copy(points[i]).sub(centre).applyQuaternion(turn).add(centre), share);
      });
    }
  }
}

const moved = new Vector3();
