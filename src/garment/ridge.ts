import { MathUtils, Vector3 } from 'three';
import type { BodyShape } from '../torso/bodyShape';
import { limbName, torsoJoint, type TorsoFrames } from '../torso/skeleton';

/** 取点的间距（米） */
const STEP = 0.01;

/**
 * 肩山：连肩裁的衣服对折挂在人台上的那条线。从颈侧沿肩、手臂的上缘往外，越过手腕后顺着手臂的方向伸直。
 * 双臂要侧抬到接近水平（打版姿态）。只算人的左侧。
 */
export class ShoulderRidge {
  /** 颈侧的起点 */
  readonly start: Vector3;
  private readonly crest: Vector3[] = [];
  private readonly along: number[];

  /**
   * neckSide：起点离正中多远；from：起点在纸样上离后中多远；reach：伸到离正中多远；ease：离人台多远（米）
   */
  constructor(body: BodyShape, frames: TorsoFrames, { neckSide, from, reach, ease }: { neckSide: number; from: number; reach: number; ease: number }) {
    const { crest } = this;
    const shoulder = frames.p[torsoJoint(limbName('shoulder', 'left'))], wrist = frames.p[torsoJoint(limbName('wrist', 'left'))];
    this.along = [from];
    for (let x = neckSide; x < reach; x += STEP) {
      const t = Math.max((x - shoulder.x) / (wrist.x - shoulder.x), 0);
      const p = new Vector3(x, 1.7, MathUtils.lerp(shoulder.z, wrist.z, t));
      if (t <= 0.9) for (let k = 0; k < 60; k++) p.y -= body.distance(p.x, p.y, p.z) - ease;
      else p.y = crest[crest.length - 1].y + (wrist.y - shoulder.y) / (wrist.x - shoulder.x) * STEP;
      if (crest.length) this.along.push(this.along[this.along.length - 1] + p.distanceTo(crest[crest.length - 1]));
      crest.push(p);
    }
    this.start = crest[0];
  }

  /** 纸样上离后中 x 处的肩山 */
  at(x: number): Vector3 {
    const { crest, along } = this;
    const k = Math.max(along.findIndex((v) => v > x), 1);
    return crest[k - 1].clone().lerp(crest[k], (x - along[k - 1]) / (along[k] - along[k - 1]));
  }
}
