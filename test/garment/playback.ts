import { Vector3 } from 'three';
import { ClothSimulation } from '../../src/garment/ClothSimulation';
import type { Standing } from '../../src/garment/ClothSolver';
import type { Fabric } from '../../src/garment/garments';
import { patternId } from '../../src/garment/pattern';
import { CALM, type WindState } from '../../src/garment/Wind';
import { createTorsoPose, torsoPoseFromAngles, type TorsoAngles } from '../../src/torso/joints';
import { presetSeat, torsoAnglesById } from '../../src/torso/presets';
import { TORSO_JOINT_COUNT, createFrames, torsoForwardKinematics, type TorsoFrames } from '../../src/torso/skeleton';
import { framesOf } from './fixtures';

/**
 * 人台从 from 向各段目标姿势平滑过渡（每段：目标、速率 1/秒、帧数），每帧推进一次模拟（帧率 fps），
 * 返回最后一段中模拟停止时的帧号
 */
export async function simulate(
  cloth: ClothSimulation,
  from: TorsoAngles,
  segments: [TorsoAngles, number, number][],
  fps = 60,
  wind: WindState = CALM,
): Promise<{ frames: TorsoFrames; asleepAt: number }> {
  const current = torsoPoseFromAngles(from, createTorsoPose());
  const frames = createFrames(cloth.pose.figure);
  const gravity = new Vector3(0, -9.8, 0);
  let asleepAt = -1;
  for (const [index, [angles, rate, count]] of segments.entries()) {
    const target = torsoPoseFromAngles(angles, createTorsoPose());
    const seated = cloth.pose.board ? 'board' : torsoForwardKinematics(target, frames).stool > 0;
    for (let f = 1; f <= count; f++) {
      for (let j = 0; j < TORSO_JOINT_COUNT; j++) current[j].slerp(target[j], 1 - Math.exp(-rate / fps));
      torsoForwardKinematics(current, frames, seated);
      cloth.head(frames);
      const simulated = await cloth.step(gravity, 1 / fps, wind);
      if (index === segments.length - 1 && !simulated && asleepAt < 0) asleepAt = f;
    }
  }
  return { frames, asleepAt };
}

/** 与控制器一致，侧坐把落座目标一次交给求解器，其他预设从站姿逐帧跟进。 */
export function playPreset(cloth: ClothSimulation, restart: (seat?: TorsoFrames) => void, id: string, fps: number, frames = 240) {
  const target = torsoAnglesById(id), { figure } = cloth.mesh;
  const seat = presetSeat(id)?.board ? framesOf(target, figure, 'board') : undefined;
  restart(seat);
  return simulate(cloth, seat ? target : cloth.mesh.stand, [[target, 5, frames]], fps);
}

const stood = new Map<Fabric, Map<number, Standing>>();

/**
 * 穿到站好。同样的裁片和面料只从裁片模拟一次，之后沿用那次站好的布形：浴衣、大袖衫走一遍要好几秒。
 * 网站再穿同一件时也走这条路，之后的运动与重新穿一遍完全相同（见 archive.test.ts）
 */
export async function standUp(cloth: ClothSimulation, fabric: Fabric): Promise<(seat?: TorsoFrames) => void> {
  if (!stood.has(fabric)) stood.set(fabric, new Map());
  const shapes = stood.get(fabric)!, pattern = patternId(cloth.mesh);
  const restart = await cloth.prepareStanding(new Vector3(0, -9.8, 0), shapes.get(pattern));
  if (!shapes.has(pattern)) shapes.set(pattern, cloth.standing);
  return restart;
}
