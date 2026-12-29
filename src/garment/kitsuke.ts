import { MathUtils, type Vector3 } from 'three';
import type { RobeSpec } from './garments';
import { WaistRing } from './waistRing';

/**
 * 着付け：一件比人长的浴衣怎么穿到裾刚好盖住脚踝。左右两片先一起裹好，在腰上系紧腰紐；长出来的布从腰紐上面翻下来，
 * 到おはしょり的下沿再翻上去，接着往上到肩。所以同一片布从肩往下依次经过：
 *   胸前 → おはしょり的外层 → 下沿 → 里层 → 腰紐上的折返 → 裾。
 * 两处折返和帯压住的一段都藏在帯里，那里的布跟着腰走。
 *
 * 纸样坐标见 robe.ts：x 离背缝多远，front 在前身还是后身，depth 离肩山多深。
 */

/** 布叠在一起时两层中面的距离（米）：散开的地方，与帯勒紧的地方 */
export const LAYER = 0.007;
const LAYER_TIED = 0.003;
/** 左右两片从背缝往前，在这一段里分成里外两层，按离背缝的弧长（米） */
const PART = [0.08, 0.16] as const;
/**
 * 下前（右片）的おはしょり往上折进帯里：离背缝多远开始往上斜、斜过多长一段完全折进去（米）。斜得太陡，跨在折线上的格子会穿过自己；
 * 折线在一格里的弯折按边长的平方变大，格子粗时按 spread（1/米）乘边长的平方放长
 */
const FOLD_AWAY = { from: 0.1, run: 0.36, spread: 990 };
/** 脇のタック从脇缝往两边各占多宽（米） */
const TUCK_REACH = 0.2;
/** 腰上收进去的布，在帯下这么长的一段里放开（米） */
const RELEASE = 0.15;

/** 布从帯的下沿出来，先直着往下这么长（米） */
const STRAIGHT = 0.012;

const { lerp, smoothstep } = MathUtils;

/**
 * 从里到外的次序，1 为一层，帯里背缝处最外的一层为 0。两片是叠着一起翻折的，翻下来那一段里外次序相反，
 * 任何一处都不互相穿过：右裾、左裾、左里、右里、右外、左外。每项为背缝处的层次，与分成两层后左片、右片各往外挪几层
 */
const ORDER = { outer: { back: 0, left: 3, right: 2 }, inner: { back: -1, left: 1, right: 2 }, skirt: { back: -2, left: 1, right: 0 } };
/** 最里层比 spec.waist 靠里多少（米） */
export const INSET = -ORDER.skirt.back * LAYER_TIED;

/** 帯与它压住的最外一层布之间隔开的距离，从 spec.waist 算起（米） */
export const OBI_OUTSIDE = ORDER.outer.left * LAYER_TIED + LAYER;

export class Kitsuke {
  private readonly ring: WaistRing;
  /** 从帯的上沿往下，绕身一圈的截面：高度、左右半宽、前后半深、前后位置 */
  private readonly tube: readonly (readonly [number, number, number, number])[];

  constructor(private readonly spec: RobeSpec) {
    const { waist: { half, high, z }, obi, skirt } = spec;
    this.ring = new WaistRing(half, z);
    // 刚出帯时先直着往下，不把帯的下沿撑开
    this.tube = [[obi.top, ...high, z], [obi.bottom - STRAIGHT, ...half, z], ...skirt];
  }

  /** 从肩山到腰的裁片长度：前片胸前要多一些布 */
  waistDepth(x: number, front: boolean): number {
    const { fall, body: { back, front: width } } = this.spec;
    return front ? lerp(fall.side, fall.front, (back - x) / width) : lerp(fall.back, fall.side, x / back);
  }

  /** 从背缝沿布绕到这一点有多远 */
  around(x: number, front: boolean): number {
    return front ? 2 * this.spec.body.back - x : x;
  }

  /** 这一点的高度，与它在哪一段。只用于帯的上沿以下 */
  fold(half: 1 | -1, x: number, front: boolean, depth: number): { y: number; run: keyof typeof ORDER } {
    const { cell, waist, hem, ohashori, body: { back, front: width, gore, length } } = this.spec;
    const { from, run, spread } = FOLD_AWAY;
    const bottom = half > 0 ? ohashori.bottom : lerp(ohashori.bottom, ohashori.under, smoothstep(this.around(x, front), from, from + Math.max(run, spread * cell ** 2)));
    // 上前、下前的褄先往上提，裾向下收窄（裾すぼまり）
    const edge = front ? Math.max(back - x, 0) / (width + gore.hem) : 0;
    const floor = hem.height + (half > 0 ? hem.rise.outer : hem.rise.inner) * edge;
    const top = this.waistDepth(x, front);
    // 裾是平的，肩到腰、裾到地面各处不一，差的量都由腰紐上折返的高度吸收
    const crest = (length - top - waist.height + 2 * bottom + floor) / 2;
    const down = depth - top - (waist.height - bottom);
    if (down <= 0) return { y: bottom - down, run: 'outer' };
    if (down <= crest - bottom) return { y: bottom + down, run: 'inner' };
    return { y: floor + length - depth, run: 'skirt' };
  }

  /** 这一段布比帯里背缝处最外的一层（spec.waist）靠外多少（米） */
  lift(half: 1 | -1, around: number, run: keyof typeof ORDER, y = Infinity): number {
    const { back, left, right } = ORDER[run];
    const spacing = lerp(LAYER_TIED, LAYER, smoothstep(this.spec.obi.bottom - y, STRAIGHT, 0.05));
    return (back - ORDER.skirt.back + (half > 0 ? left : right) * smoothstep(around, ...PART)) * spacing - INSET;
  }

  /** 帯勒住时离背缝的弧长：脇的两侧收进 tuck，多出的布挤成细褶（脇のタック） */
  tucked(around: number): number {
    const { waist, body: { back } } = this.spec;
    return around - waist.tuck * smoothstep(around, back - TUCK_REACH, back + TUCK_REACH);
  }

  /** 高度 y 处绕身一圈的左右半宽、前后半深、前后位置 */
  section(y: number): [number, number, number] {
    const { tube } = this;
    const below = tube.findIndex(([height]) => height < y);
    const k = below < 0 ? tube.length - 1 : Math.max(below, 1);
    const [upper, lower] = [tube[k - 1], tube[k]];
    const t = MathUtils.clamp((upper[0] - y) / (upper[0] - lower[0]), 0, 1);
    return [lerp(upper[1], lower[1], t), lerp(upper[2], lower[2], t), lerp(upper[3], lower[3], t)];
  }

  /** 帯的上沿以下，绕腰 around 处、比截面靠外 lift 的一点。往下从帯里的圆筒过渡到盖住胯和腿的裙筒 */
  at(half: 1 | -1, around: number, y: number, lift: number): Vector3 {
    const { girth } = this.ring;
    const [a, b, z] = this.section(y);
    // 腰上按收了褶的布量分布，放开后按原来的布量；裙筒往下收，前端随之往前绕
    const tied = this.tucked(around) / girth, loose = around / (2 * Math.PI * Math.sqrt((a * a + b * b) / 2));
    const turn = lerp(tied, loose, smoothstep(this.spec.obi.bottom - y, 0, RELEASE));
    return this.ring.at(half * turn * girth, [a + lift, b + lift], y, z);
  }
}
