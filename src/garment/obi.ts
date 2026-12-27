import { MathUtils, SplineCurve, Vector2, Vector3 } from 'three';
import type { FlatPiece } from './flatCut';
import type { RobeSpec } from './garments';
import { LAYER, OBI_OUTSIDE, type Kitsuke } from './kitsuke';
import { WaistRing } from './waistRing';

/** 抗弯倍数：帯是双层厚织物夹帯芯 */
const OBI_STIFFNESS = 40;
/** 羽根中间捏成并排的几道山褶（三つ山）：山数，捏住后的宽度比例，离正中多远以内被结勒住（比结的半宽略宽），从那里到完全展开的距离（米） */
const PINCH = { folds: 3, share: 0.5, held: 0.042, reach: 0.075 };
/** 羽根内外两层在结里隔开的距离（米） */
const BOW_GAP = 0.01;
/** 羽根里层离正中多远以内压在帯上（米） */
const BOW_SEAT = 0.1;
/** 结：一条手先勒住褶，露出来的一段半宽 rise；离褶的山顶 gap，两侧的边再往褶上收 grip */
const KNOT = { width: 0.052, rise: 0.0455, gap: 0.0065, grip: 0.0025 };

const { lerp, smoothstep: smooth } = MathUtils;

/** 作り帯：绕腰的一圈、后面的文庫（一条布折成环，中间捏褶）、包住褶的结。帯身和结扣死在腰上，羽根自己垂着 */
export function draftObi({ waist, obi }: RobeSpec, kitsuke: Kitsuke): FlatPiece[] {
  const pieces: FlatPiece[] = [];
  const half: [number, number] = [waist.half[0] + OBI_OUTSIDE, waist.half[1] + OBI_OUTSIDE];
  const around = new WaistRing(half, waist.z);
  const { girth } = around;
  // 从后中经人的右侧绕到左侧：正面看 u 向人的左侧增加
  pieces.push({
    name: 'obi', stiffness: OBI_STIFFNESS, pinned: () => true,
    place: (a, v) => {
      const [across, deep] = kitsuke.section(v);
      return around.at(a - girth, [across + OBI_OUTSIDE, deep + OBI_OUTSIDE], v);
    },
    sides: [
      { line: [[0, obi.top], [0, obi.bottom]], seam: 'obi-end', hidden: true },
      { line: [[0, obi.bottom], [girth, obi.bottom]] },
      { line: [[girth, obi.bottom], [girth, obi.top]], seam: 'obi-end', reverse: true, hidden: true },
      { line: [[girth, obi.top], [0, obi.top]] },
    ],
  });

  const { span, width } = obi.bow;
  const y0 = obi.top - 0.035, back = waist.z - half[1];
  /** 帯在后中的曲率半径 */
  const bend = half[0] ** 2 / half[1];
  /** 褶山的高度：布在竖直方向缩到 share 时，在前后方向鼓出的量 */
  const ridge = (share: number) => Math.sqrt(1 - share * share) * width / (2 * PINCH.folds);
  /** 捏出的褶：几道山从上到下排开，上下两边落在谷底 */
  const pleat = (v: number, open: number) => {
    const share = lerp(PINCH.share, 1, open);
    const phase = (v / width + 0.5) * Math.PI * PINCH.folds;
    return { y: v * share, out: ridge(share) * Math.sin(phase) ** 2 };
  };
  const total = 2 * span;
  /** 结勒住的中间，加上里层贴着帯的一段：作り帯的羽根有帯芯，定了型压在帯上，不会自己弹平 */
  const bowHeld = (a: number) => Math.min(a, total - a) < BOW_SEAT || Math.abs(a - span) < PINCH.held;
  // 面向后背看，环从内层中间出发，绕过一侧到外层，再绕回来
  pieces.push({
    name: 'bow', stiffness: OBI_STIFFNESS, pinned: bowHeld,
    place: (a, v) => {
      const outer = a > span / 2 && a < 1.5 * span;
      const lateral = a <= span / 2 ? a : a < 1.5 * span ? span - a : a - total;
      const edge = Math.abs(lateral) / (span / 2);
      const { y, out } = pleat(v, smooth(Math.abs(lateral), PINCH.held, PINCH.held + PINCH.reach));
      // 两层在两端合到一起；整片羽根贴着帯的弧面往两侧弯，往下微垂
      const gap = BOW_GAP * (outer ? 1 - 0.5 * smooth(edge, 0.85, 1) : 0.5 * smooth(edge, 0.85, 1));
      const off = LAYER + gap + out;
      // 越往外的一层绕的弯越大，同样长的布转过的角度越小
      return around.at(-lateral * bend / (bend + off), [half[0] + off, half[1] + off], y0 + y - 0.12 * Math.abs(lateral));
    },
    sides: [
      { line: [[0, width / 2], [0, -width / 2]], seam: 'bow-end', hidden: true },
      { line: [[0, -width / 2], [total, -width / 2]] },
      { line: [[total, -width / 2], [total, width / 2]], seam: 'bow-end', reverse: true, hidden: true },
      { line: [[total, width / 2], [0, width / 2]] },
    ],
  });
  // 结的截面比椭圆方：上下两道山也在里面，不会顶穿它。按弧长取点，布不被拉长
  const proud = LAYER + BOW_GAP + ridge(PINCH.share) + KNOT.gap;
  const section = new SplineCurve(Array.from({ length: 33 }, (_, k) => {
    const angle = (k / 32 - 0.5) * Math.PI, c = Math.cos(angle), t = Math.sin(angle);
    return new Vector2(Math.max(proud * Math.sqrt(c), LAYER / 2), KNOT.rise * Math.sign(t) * Math.sqrt(Math.abs(t)));
  }));
  const strip = section.getLength();
  pieces.push({
    name: 'knot', stiffness: OBI_STIFFNESS, pinned: () => true,
    place: (a, v) => {
      const { x: out, y } = section.getPointAt(MathUtils.clamp(v / strip + 0.5, 0, 1));
      const grip = 1 - KNOT.grip * (2 * a / KNOT.width) ** 4 / proud;
      return new Vector3(-a, y0 + y * grip, back - out * grip);
    },
    sides: [
      { line: [[-KNOT.width / 2, strip / 2], [-KNOT.width / 2, -strip / 2]] },
      { line: [[-KNOT.width / 2, -strip / 2], [KNOT.width / 2, -strip / 2]] },
      { line: [[KNOT.width / 2, -strip / 2], [KNOT.width / 2, strip / 2]] },
      { line: [[KNOT.width / 2, strip / 2], [-KNOT.width / 2, strip / 2]] },
    ],
  });
  return pieces;
}
