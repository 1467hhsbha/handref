import { Vector3 } from 'three';
import { BodyShape } from '../torso/bodyShape';
import type { Figure } from '../torso/figures';
import { TORSO_JOINT_COUNT } from '../torso/skeleton';

/** 以 4 字节为单位，与 body.wgsl 的 Body 逐项对应 */
const PRIMITIVE = 20, MAX_PRIMITIVES = 31, SLOT = 12, SIDES = 2;
const PRESSES = 4, CREVICES = PRESSES + 3 * SIDES, PRIMITIVES = CREVICES + 3 * SIDES;
const POSES = PRIMITIVES + MAX_PRIMITIVES * PRIMITIVE;
const POSE = TORSO_JOINT_COUNT * 12 + SIDES * SLOT;
/** 没有平切的基本形：切面远在外面 */
const NO_CUT = 1e9;

/** 写给显卡的人台距离场（shaders/body.wgsl）：形体不变，帧初、帧末的姿态每帧更新 */
export class BodyField {
  readonly data = new ArrayBuffer(4 * (POSES + 2 * POSE));
  private readonly floats = new Float32Array(this.data);
  private readonly words = new Uint32Array(this.data);
  private readonly shape: BodyShape;

  constructor(figure: Figure, crevice: number) {
    this.shape = new BodyShape(figure, crevice);
    const { floats, words, shape: { parts, shins, crevices } } = this;
    words[0] = figure.primitives.length;
    words[1] = shins;
    floats[2] = crevice;
    parts.presses.forEach(({ one, other, joined }, i) => words.set([one, other, joined], PRESSES + 3 * i));
    crevices.forEach(({ proximal, distal, length }, i) => {
      words.set([proximal, distal], CREVICES + 3 * i);
      floats[CREVICES + 3 * i + 2] = length;
    });
    figure.primitives.forEach(({ shape, cut, center, radius, blend, joint }, i) => {
      const o = PRIMITIVES + i * PRIMITIVE;
      const ends = shape.kind === 'cone' ? [...shape.a, shape.r1, ...shape.b, shape.r2] : [...shape.c, 0, ...shape.r, 0];
      const plane = cut ? [...cut.normal, new Vector3().copy(cut.point).dot(cut.normal)] : [0, 0, 0, NO_CUT];
      floats.set([...ends, ...plane, ...center, radius, blend], o);
      words.set([joint, Number(shape.kind === 'cone')], o + 17);
    });
  }

  /** 人台这一帧从上一次 setPose 的姿态走到当前姿态。grip：抓取时为手的动作预留的行程（米） */
  move(body: BodyShape, grip: number): void {
    const { floats, shape } = this;
    floats[3] = grip;
    body.motion.forEach((moved, i) => (floats[PRIMITIVES + i * PRIMITIVE + 19] = moved));
    [body.last, body.pose].forEach((frames, s) => {
      shape.setPose(frames);
      let o = POSES + s * POSE;
      for (let j = 0; j < TORSO_JOINT_COUNT; j++) {
        for (let r = 0; r < 3; r++, o += 4) {
          for (let k = 0; k < 3; k++) floats[o + k] = shape.toRest[j * 12 + r * 3 + k];
          floats[o + 3] = shape.toRest[j * 12 + 9 + r];
        }
      }
      for (const { at, across, into, width } of shape.crevices) {
        floats.set([...at, width, ...across, 0, ...into, 0], o);
        o += SLOT;
      }
    });
  }
}
