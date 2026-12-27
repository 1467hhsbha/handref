import { MathUtils, Vector3 } from 'three';

/** 腰上的椭圆筒：按离背缝的弧长取点 */
export class WaistRing {
  readonly girth: number;
  private readonly arc = [0];

  constructor([a, b]: readonly [number, number], private readonly z: number) {
    for (let k = 1; k <= 360; k++) {
      const p = MathUtils.degToRad(k), q = MathUtils.degToRad(k - 1);
      this.arc.push(this.arc[k - 1] + Math.hypot(a * (Math.sin(p) - Math.sin(q)), b * (Math.cos(p) - Math.cos(q))));
    }
    this.girth = this.arc[360];
  }

  /** 离背缝弧长 s（向人的左侧为正）、椭圆半轴为 half 时的点 */
  at(s: number, half: readonly [number, number], y: number, z = this.z): Vector3 {
    const d = ((Math.abs(s) % this.girth) + this.girth) % this.girth;
    const k = Math.max(this.arc.findIndex((v) => v > d), 1);
    const angle = MathUtils.degToRad(k - 1 + (d - this.arc[k - 1]) / (this.arc[k] - this.arc[k - 1]));
    return new Vector3(Math.sign(s) * half[0] * Math.sin(angle), y, z - half[1] * Math.cos(angle));
  }
}
