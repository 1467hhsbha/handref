import { MathUtils, SplineCurve, Vector2, Vector3 } from 'three';
import type { BodyShape } from '../torso/bodyShape';
import { limbName, torsoJoint, type TorsoFrames } from '../torso/skeleton';
import { stitch, type FlatPiece, type FlatSide, type XY } from './flatCut';
import type { RobeSpec } from './garments';
import type { Sewn } from './panelMesh';

/**
 * 二部式浴衣的上衣：身頃左右各一（前后连裁，肩上没有缝）、衽、袖、一条衿，另加作り帯（帯身、羽根、结）。
 * 全部是直线裁剪的平片，没有省道、袖窿弧线和袖山；多出的布由叠压、系帯和おはしょり处理。
 *
 * 身头、衽、衿的纸样共用一套坐标 (x, t)：x 离背缝多远，t 离肩山多深（前正后负）。
 * 裁片图上 u 向人的左侧为正（从外面看），v = −t，所以翻过肩山到后背仍是同一片连续的布。
 */

/** 叠在一起的两层布中面的距离（米） */
const LAYER = 0.007;
/** 初始位置离人台至少这么远（米） */
const EASE = 0.009;
/** 帯的上下沿以内这么宽（米）不压住布，布从帯里出来时能鼓起。再宽，叉腰时手臂会把这一截挤得翻过带沿 */
const OBI_MARGIN = 0.006;
/** 衿、帯的抗弯倍数：衿是两层布夹衿芯，与衬衫领座同一取值；帯是双层厚织物夹帯芯 */
const COLLAR_STIFFNESS = 6;
const OBI_STIFFNESS = 40;
/** 身八つ口两边各离脇线多远（米） */
const SLIT = 0.008;
/** 剣先离衿肩明き的水平距离（米） */
const TIP_INSET = 0.02;
/** 全长浴衣从肩山到裾（米）：衽付け线从剣先斜到那里的前幅处 */
const FULL_LENGTH = 1.36;
/** 下前（穿在里面的右片）的前端裁短多少（米），不从上前下面露出来 */
const UNDER_SHORTER = 0.03;
/** 外层从剣先往上这么远（米）开始离开里层 */
const UNDER_BLEND = 0.06;
/** 外层抬到里层外面的一段，按离背缝的弧长（米） */
const LIFT = [0.08, 0.16] as const;
/** 衣纹：衿的后中离开颈后多远（米），约一拳的厚度；那里的高度 */
const NAPE = { gap: 0.055, y: 1.425 };
/** 脇のタック从脇缝往两边各占多宽（米） */
const TUCK_REACH = 0.2;
/** 衿肩明き的两端在肩上离正中多远（米） */
const NECK_SIDE = 0.086;
/** 腰上的补正在帯以上多高收完（米） */
const PAD_TAPER = 0.1;
/** 离肩山多深处的布开始不随手臂走、到哪里完全不随（米） */
const CARRIED = [0.06, 0.25] as const;
/** 肩山上从离背缝多远的地方开始随手臂走、到哪里完全随（米） */
const SHOULDER = [0.1, 0.18] as const;
/** 袖子绕过手臂的半径（米） */
const ARM = 0.055;
/** 下摆处一圈比帯下外扩到的半宽、半深（米），盖住胯 */
const HEM_HALF: readonly [number, number] = [0.182, 0.132];
/** 羽根中间捏成并排的几道山褶（三つ山）：山数，捏住后的宽度比例，离正中多远以内被结勒住（比结的半宽略宽），从那里到完全展开的距离（米） */
const PINCH = { folds: 3, share: 0.5, held: 0.042, reach: 0.075 };
/** 羽根内外两层在结里隔开的距离，与羽根、结的网格边长（米）：褶一道只有 4 cm 宽 */
const BOW_GAP = 0.01;
const BOW_CELL = 0.011;
/** 羽根里层离正中多远以内压在帯上（米） */
const BOW_SEAT = 0.1;
/** 结：一条手先勒住褶，露出来的一段半宽 rise；离褶的山顶 gap，两侧的边再往褶上收 grip */
const KNOT = { width: 0.052, rise: 0.0455, gap: 0.0065, grip: 0.0025 };

const smooth = (t: number, from = 0, to = 1) => MathUtils.smoothstep(t, from, to);
const lerp = MathUtils.lerp;

/** 各布料顶点跟着哪里走：贴着躯干；随腰上的帯一起动；数字为搭在手臂上的一截随手臂走的比例，其余随躯干 */
export type Region = 'trunk' | 'waist' | number;

/** 腰上的椭圆筒：按离背缝的弧长取点 */
class WaistRing {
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
  at(s: number, half: readonly [number, number], y: number): Vector3 {
    const d = ((Math.abs(s) % this.girth) + this.girth) % this.girth;
    const k = Math.max(this.arc.findIndex((v) => v > d), 1);
    const angle = MathUtils.degToRad(k - 1 + (d - this.arc[k - 1]) / (this.arc[k] - this.arc[k - 1]));
    return new Vector3(Math.sign(s) * half[0] * Math.sin(angle), y, this.z - half[1] * Math.cos(angle));
  }
}

/** 绕竖轴的一层布，按角度与高度分格记下离轴最远的半径 */
class RadialSurface {
  /** 取样、分格的间距（米） */
  static readonly STEP = 0.01;
  private readonly radius = new Map<string, number>();

  constructor(private readonly z: number) {}

  /** 腰围大约合 80 格，一格与 STEP 相当 */
  private cell(p: Vector3): [number, number, number] {
    return [Math.atan2(p.x, p.z - this.z) * 40 / Math.PI, p.y / RadialSurface.STEP, Math.hypot(p.x, p.z - this.z)];
  }

  add(p: Vector3): void {
    const [a, y, r] = this.cell(p);
    // 相邻的格一起记，格与格之间不留空
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
      const key = `${Math.round(a) + i},${Math.round(y) + j}`;
      this.radius.set(key, Math.max(this.radius.get(key) ?? 0, r));
    }
  }

  /** 把点沿半径推到这层布外面至少 gap 远 */
  outside(p: Vector3, gap: number): Vector3 {
    const [a, y, r] = this.cell(p);
    const i = Math.floor(a), j = Math.floor(y), s = a - i, t = y - j;
    const at = (di: number, dj: number) => this.radius.get(`${i + di},${j + dj}`) ?? 0;
    const least = lerp(lerp(at(0, 0), at(1, 0), s), lerp(at(0, 1), at(1, 1), s), t) + gap;
    if (r < least) p.set(p.x * least / r, p.y, this.z + (p.z - this.z) * least / r);
    return p;
  }
}

export function draftRobe(spec: RobeSpec, body: BodyShape, frames: TorsoFrames): { sewn: Sewn; regions: Region[]; sash: number } {
  const { body: cut, sleeve, fall, waist, obi, collar } = spec;
  const { attach, drop, round } = sleeve;
  const ring = new WaistRing(waist.half, waist.z);
  /** 脇止まり离肩山的距离：以下前后身头缝在一起，以上开着（身八つ口） */
  const gapEnd = attach + cut.gap;
  const shoulder = frames.p[torsoJoint(limbName('shoulder', 'left'))], wrist = frames.p[torsoJoint(limbName('wrist', 'left'))];

  /** 补正过的人台：腰上垫成圆筒，帯的上沿以上渐渐收回身体里 */
  const padded = (x: number, y: number, z: number): number => {
    const taper = 1 - 0.4 * smooth(y, obi.top, obi.top + PAD_TAPER);
    const [a, b] = waist.half.map((r) => r * taper - EASE);
    const r = Math.hypot(x, z - waist.z), k = Math.hypot(x / a, (z - waist.z) / b);
    return Math.min(body.distance(x, y, z), k > 0 ? r * (1 - 1 / k) : -b);
  };
  /**
   * 把点移到离补正过的人台 gap 以外。hug 为 1 时连外面的点也拉到 gap 上：前身左右两片从各自的肩往对侧的腰走，
   * 不贴到同一个面上就会互相穿过
   */
  const clear = (p: Vector3, gap: number, hug = 0): Vector3 => {
    const h = 1e-3, normal = new Vector3();
    for (let k = 0; k < 10; k++) {
      const d = padded(p.x, p.y, p.z);
      const move = d < gap ? gap - d : (gap - d) * hug;
      if (Math.abs(move) < 1e-4) break;
      normal.set(
        padded(p.x + h, p.y, p.z) - padded(p.x - h, p.y, p.z),
        padded(p.x, p.y + h, p.z) - padded(p.x, p.y - h, p.z),
        padded(p.x, p.y, p.z + h) - padded(p.x, p.y, p.z - h),
      ).normalize();
      p.addScaledVector(normal, move);
    }
    return p;
  };

  // 肩山：从颈侧沿肩、手臂的上缘往外，按弧长取点
  const crest: Vector3[] = [];
  const along = [cut.neck];
  for (let x = NECK_SIDE; x < 0.8; x += 0.01) {
    const t = Math.max((x - shoulder.x) / (wrist.x - shoulder.x), 0);
    const p = new Vector3(x, 1.7, lerp(shoulder.z, wrist.z, t));
    if (t <= 0.9) {
      for (let k = 0; k < 60; k++) p.y -= body.distance(p.x, p.y, p.z) - EASE;
    } else p.y = crest[crest.length - 1].y + (wrist.y - shoulder.y) / (wrist.x - shoulder.x) * 0.01;
    if (crest.length) along.push(along[along.length - 1] + p.distanceTo(crest[crest.length - 1]));
    crest.push(p);
  }
  const ridge = (x: number): Vector3 => {
    const k = Math.max(along.findIndex((v) => v > x), 1);
    return crest[k - 1].clone().lerp(crest[k], (x - along[k - 1]) / (along[k] - along[k - 1]));
  };
  const neckBack = (() => {
    const p = new Vector3(0, NAPE.y, -0.3);
    for (let k = 0; k < 60; k++) p.z += body.distance(p.x, p.y, p.z);
    return p.z - NAPE.gap;
  })();

  /** 从肩山到腰紐的裁片长度 */
  const waistDepth = (x: number, front: boolean) =>
    front ? lerp(fall.side, fall.front, (cut.back - x) / cut.front) : lerp(fall.back, fall.side, x / cut.back);
  /** 离背缝 s 的布绕在腰上的弧长：脇的两侧收进 tuck，腰上多出的布在帯里挤成细褶（脇のタック） */
  const tucked = (s: number) => s - waist.tuck * smooth(s, cut.back - TUCK_REACH, cut.back + TUCK_REACH);
  const below = waist.height - spec.hem;
  const obiAbove = obi.top - waist.height;

  /** 身头、衽、衿上的一点单独贴着人台时的位置；half：1 为左片（外），−1 为右片（里） */
  const wearAlone = (half: 1 | -1, x: number, t: number): Vector3 => {
    const front = t > 0;
    const depth = Math.abs(t);
    const waistAt = waistDepth(Math.min(x, cut.back), front);
    // 前片从脇缝继续往前裹
    // 袖付比脇宽出的一点布在腋下，跟着脇走
    // 脇止まり以上前后两片不缝，边与边隔开
    const slit = SLIT * smooth(gapEnd - depth, 0, 2 * SLIT) * smooth(x, cut.back / 2, cut.back);
    const s = tucked(front ? 2 * cut.back - Math.min(x, cut.back) + slit : Math.min(x, cut.back) - slit);
    const lift = half > 0 ? LAYER * smooth(s, ...LIFT) : 0;
    const top = waistAt - obiAbove;
    if (depth >= top) {
      const y = waist.height + waistAt - depth;
      const spread = smooth(obi.bottom - y, 0, obi.bottom - spec.hem);
      const at = (k: 0 | 1) => lerp(waist.half[k], HEM_HALF[k], spread) + lift;
      return ring.at(half * s, [at(0), at(1)], y);
    }
    const onWaist = ring.at(half * s, [waist.half[0] + lift, waist.half[1] + lift], obi.top);
    let from: Vector3, start = 0;
    if (x >= cut.neck) from = ridge(x);
    else if (front) from = new Vector3(crest[0].x * x / cut.neck, crest[0].y, lerp(crest[0].z, 0.02, smooth(cut.neck - x, 0, TIP_INSET)));
    else {
      // 衿肩明き：从颈侧绕到离开颈后的后中
      const angle = (x / cut.neck) * Math.PI / 2;
      from = new Vector3(crest[0].x * Math.sin(angle), lerp(NAPE.y, crest[0].y, Math.sin(angle)), lerp(crest[0].z, neckBack, Math.cos(angle)));
      start = cut.setBack * Math.cos(angle);
    }
    from.x *= half;
    const w = Math.max(depth - start, 0) / (top - start);
    // 靠肩的布先顺着手臂垂下，再往腰里收，袖子因此离帯有一段距离
    const outboard = smooth(x, cut.neck, cut.shoulder);
    const across = lerp(from.x, onWaist.x, w ** (1 + 1.4 * outboard));
    const p = from.lerp(onWaist, w).setX(across);
    p.z += (front ? 1 : -1) * ARM * Math.sqrt(Math.sin(Math.PI * Math.min(w, 1)));
    // 腋下前面的布从手臂搭到腰，不往腋窝里贴
    return clear(p, EASE + lift, front ? smooth(t, 0.06, 0.18) * (1 - smooth(Math.abs(p.x), 0.1, 0.15)) : 0);
  };

  // 纸样上的几条线
  const goreLine = (t: number) => {
    const tip = cut.neck - TIP_INSET;
    return tip - (tip - (cut.back - cut.front)) * (t - cut.gore.tip) / (FULL_LENGTH - cut.gore.tip);
  };
  const collarLine = (t: number) => {
    const from = goreLine(cut.gore.tip), to = goreLine(cut.gore.depth) - cut.gore.width;
    return from + (to - from) * (t - cut.gore.tip) / (cut.gore.depth - cut.gore.tip);
  };
  /** 里层（右片连同衿）的前面，左片穿在它外面 */
  const inner = new RadialSurface(waist.z);
  for (let t = cut.gore.tip; t < fall.front - obiAbove; t += RadialSurface.STEP) {
    for (let x = collarLine(t) - collar; x < cut.back; x += RadialSurface.STEP) inner.add(wearAlone(-1, x, t));
  }
  const wear = (half: 1 | -1, x: number, t: number): Vector3 => {
    const p = wearAlone(half, x, t);
    // 帯里的两层已按腰上的圆筒叠好
    const free = waistDepth(Math.min(x, cut.back), true) - obiAbove - t;
    if (half < 0 || t < cut.gore.tip - UNDER_BLEND || free < 0) return p;
    const outer = inner.outside(p.clone(), LAYER * smooth(t, cut.gore.tip - UNDER_BLEND, cut.gore.tip));
    return p.lerp(outer, smooth(free, 0, UNDER_BLEND));
  };

  /** 袖子：绕过手臂垂下的平口袋，前后两层往下收到袖下缝。face：1 为前，−1 为后 */
  const hang = (half: 1 | -1, face: number, x: number, depth: number): Vector3 => {
    const p = ridge(x);
    const turn = Math.min(depth / ARM, Math.PI / 2), rest = depth - turn * ARM;
    const open = Math.max(1 - (rest / (drop - ARM * Math.PI / 2)) ** 4, 0);
    return p.set(half * p.x, p.y - ARM * (1 - Math.cos(turn)) - rest, p.z + face * ARM * Math.sin(turn) * open);
  };
  /** 袖付上深 depth 处，身头把袖子往腰里带多远 */
  const pullAt = (half: 1 | -1, face: number, depth: number) =>
    wear(half, cut.shoulder, face * depth).sub(hang(half, face, cut.shoulder, depth));
  const wearSleeve = (half: 1 | -1, x: number, t: number): Vector3 => {
    const depth = Math.abs(t), face = Math.sign(t) || 1;
    const seam = Math.min(depth, attach);
    // 袖付以下前后两层分开垂着，到袖下缝合到一处；往袖口渐渐不受身头牵扯
    const pull = pullAt(half, face, seam).lerp(pullAt(half, -face, seam), 0.5 * smooth(depth, attach, drop));
    return clear(hang(half, face, x, depth).addScaledVector(pull, 1 - smooth(x - cut.shoulder, 0, 0.25)), EASE);
  };

  // 裁片的下摆与斜线
  const hemDepth = (half: 1 | -1, x: number, front: boolean) =>
    waistDepth(x, front) + below - (front && half < 0 ? UNDER_SHORTER * smooth(cut.back - x, 0, cut.front) : 0);
  /** 斜线与下摆的交点 */
  const meetHem = (half: 1 | -1, line: (t: number) => number): XY => {
    let t = hemDepth(half, 0, true);
    for (let k = 0; k < 20; k++) t = hemDepth(half, line(t), true);
    return [line(t), t];
  };

  const pieces: FlatPiece[] = [];
  /** 只有搭在手臂上的一截被手臂带着走，垂下的部分靠缝线和接触跟过去 */
  const onArm = (v: number) => 1 - smooth(Math.abs(v), ...CARRIED);
  const regionOf: ((u: number, v: number) => Region)[] = [];
  const add = (piece: FlatPiece, region: (u: number, v: number) => Region) => {
    pieces.push(piece);
    regionOf.push(region);
  };
  /** (x, t) 的边 → 裁片图上的边；右片镜像后轮廓反向走 */
  const lay = (half: 1 | -1, sides: FlatSide[]): FlatSide[] => {
    const flat = sides.map(({ line, ...side }) => ({ ...side, line: line.map(([x, t]): XY => [half * x, -t]) }));
    return half > 0 ? flat : flat.reverse().map(({ line, seam, reverse }) => ({ line: [...line].reverse(), seam, reverse: !reverse }));
  };
  /** 身八つ口从肩幅斜到後幅，到帯的上沿收完，帯里前后两片才能沿脇对齐 */
  const gapTied = fall.side - obiAbove - OBI_MARGIN;
  const cuffX = cut.shoulder + sleeve.width;
  /** 衿付け从后中到下摆的各段长度 */
  const neckline: Record<string, number[]> = {};

  for (const [s, half] of [['L', 1], ['R', -1]] as const) {
    const place = (u: number, v: number) => wear(half, half * u, -v);
    const held = (u: number, v: number) => {
      const y = waist.height + waistDepth(half * u, v < 0) - Math.abs(v);
      return y < obi.top - OBI_MARGIN && y > obi.bottom + OBI_MARGIN;
    };
    const region = (u: number, v: number): Region => held(u, v) ? 'waist' : half * u > SHOULDER[0] && Math.abs(v) < CARRIED[1] ? onArm(v) * smooth(half * u, ...SHOULDER) : 'trunk';
    const tip: XY = [goreLine(cut.gore.tip), cut.gore.tip];
    const goreHem = meetHem(half, goreLine), collarHem = meetHem(half, collarLine);
    const nape: XY = [0, -cut.setBack], side: XY = [cut.neck, -cut.setBack];
    const across = (from: XY, to: XY, front: boolean): XY[] => Array.from({ length: 13 }, (_, k) => {
      const x = lerp(from[0], to[0], k / 12);
      return [x, (front ? 1 : -1) * hemDepth(half, x, front)];
    });
    const sideHem = hemDepth(half, cut.back, true);
    add({
      name: `body-${s}`, place, pinned: held,
      sides: lay(half, [
        { line: [[0, -hemDepth(half, 0, false)], nape], seam: 'center-back' },
        { line: [nape, side], seam: `neck-back-${s}` },
        { line: [side, tip], seam: `neck-front-${s}` },
        { line: [tip, goreHem], seam: `gore-${s}` },
        { line: across(goreHem, [cut.back, sideHem], true) },
        { line: [[cut.back, sideHem], [cut.back, gapEnd]], seam: `side-${s}` },
        { line: [[cut.back, gapEnd], [cut.back, gapTied], [cut.shoulder, attach]] },
        { line: [[cut.shoulder, attach], [cut.shoulder, 0]], seam: `attach-front-${s}` },
        { line: [[cut.shoulder, 0], [cut.shoulder, -attach]], seam: `attach-back-${s}` },
        { line: [[cut.shoulder, -attach], [cut.back, -gapTied], [cut.back, -gapEnd]] },
        { line: [[cut.back, -gapEnd], [cut.back, -sideHem]], seam: `side-${s}`, reverse: true },
        { line: across([cut.back, -sideHem], [0, 0], false) },
      ]),
    }, region);
    add({
      name: `gore-${s}`, place, pinned: held,
      sides: lay(half, [
        { line: [tip, collarHem], seam: `neck-gore-${s}` },
        { line: across(collarHem, goreHem, true) },
        { line: [goreHem, tip], seam: `gore-${s}`, reverse: true },
      ]),
    }, region);
    neckline[s] = [cut.neck, Math.hypot(side[0] - tip[0], side[1] - tip[1]), Math.hypot(tip[0] - collarHem[0], tip[1] - collarHem[1])];

    // 袖下缝：袖下、丸み、袖口下连成一条，前后两层对称
    const corner = Array.from({ length: 9 }, (_, k): XY => {
      const angle = (k / 8) * Math.PI / 2;
      return [cuffX - round * (1 - Math.sin(angle)), drop - round * (1 - Math.cos(angle))];
    });
    const under = (face: 1 | -1): XY[] => [[cut.shoulder, face * drop], ...corner.map(([x, t]): XY => [x, face * t]), [cuffX, face * sleeve.opening]];
    add({
      name: `sleeve-${s}`, place: (u, v) => wearSleeve(half, half * u, -v),
      sides: lay(half, [
        { line: [[cut.shoulder, -drop], [cut.shoulder, -attach]] },
        { line: [[cut.shoulder, -attach], [cut.shoulder, 0]], seam: `attach-back-${s}`, reverse: true },
        { line: [[cut.shoulder, 0], [cut.shoulder, attach]], seam: `attach-front-${s}`, reverse: true },
        { line: [[cut.shoulder, attach], [cut.shoulder, drop]] },
        { line: under(1), seam: `under-${s}` },
        { line: [[cuffX, sleeve.opening], [cuffX, -sleeve.opening]] },
        { line: under(-1).reverse(), seam: `under-${s}`, reverse: true },
      ]),
    }, (_, v) => onArm(v));
  }

  // 衿：一条直布，从左前下摆绕过颈后到右前下摆；u 沿衿付け，v 向衿外沿
  const lengthOf = (s: string) => neckline[s].reduce((a, b) => a + b, 0);
  const middle = lengthOf('L');
  const onNeckline = (half: 1 | -1, d: number): { x: number; t: number; flat: number } => {
    const [back, front] = neckline[half > 0 ? 'L' : 'R'];
    if (d <= back) return { x: d, t: -cut.setBack, flat: 0 };
    const tipX = goreLine(cut.gore.tip);
    if (d <= back + front) {
      const k = (d - back) / front;
      return { x: lerp(cut.neck, tipX, k), t: lerp(-cut.setBack, cut.gore.tip, k), flat: smooth(k, 0.1, 0.75) };
    }
    const t = cut.gore.tip + (d - back - front) * (cut.gore.depth - cut.gore.tip) / Math.hypot(cut.gore.depth - cut.gore.tip, collarLine(cut.gore.depth) - tipX);
    return { x: collarLine(t), t, flat: 1 };
  };
  const wearCollar = (u: number, v: number): Vector3 => {
    const half = u < middle ? 1 : -1;
    const { x, t, flat } = onNeckline(half, Math.abs(u - middle));
    const seam = wear(half, x, t);
    // 颈后立着、略向后倒；到胸前贴着身体，接着前片的纸样往前中铺
    const standing = seam.clone().add(new Vector3(-half * 0.1 * Math.min(x / cut.neck, 1), 0.97, -0.2 * (1 - x / cut.neck)).normalize().multiplyScalar(v));
    if (flat === 0) return clear(standing, EASE);
    const slope = Math.atan2(goreLine(cut.gore.tip) - collarLine(cut.gore.depth), cut.gore.depth - cut.gore.tip);
    const lying = wear(half, x - v * Math.cos(slope), Math.max(t - v * Math.sin(slope), 1e-3));
    return standing.lerp(lying, flat);
  };
  const collarHeld = (u: number, v: number) => {
    const half = u < middle ? 1 : -1;
    const { x, t } = onNeckline(half, Math.abs(u - middle));
    if (t <= 0) return false;
    const y = waist.height + waistDepth(x - v, true) - t;
    return y < obi.top - OBI_MARGIN && y > obi.bottom + OBI_MARGIN;
  };
  const end = middle + lengthOf('R');
  const names = ['neck-back', 'neck-front', 'neck-gore'];
  let u = 0;
  const bottom = [
    ...[2, 1, 0].map((k) => ({ s: 'L', k, reverse: true })),
    ...[0, 1, 2].map((k) => ({ s: 'R', k, reverse: false })),
  ].map(({ s, k, reverse }): FlatSide => ({ line: [[u, 0], [(u += neckline[s][k]), 0]], seam: `${names[k]}-${s}`, reverse }));
  add({
    name: 'collar', place: wearCollar, pinned: collarHeld, stiffness: COLLAR_STIFFNESS,
    sides: [...bottom, { line: [[end, 0], [end, collar]] }, { line: [[end, collar], [0, collar]] }, { line: [[0, collar], [0, 0]] }],
  }, (a, b) => collarHeld(a, b) ? 'waist' : 'trunk');

  /** 从这一片起是作り帯 */
  const sash = pieces.length;
  addObi();
  const sewn = stitch(pieces, spec.cell);
  const regions = new Array<Region>(sewn.points.length).fill('trunk');
  sewn.panels.forEach(({ vertices, uv }, i) => vertices.forEach((v, k) => {
    const region = regionOf[i](uv[2 * k], uv[2 * k + 1]);
    if (regions[v] === 'trunk') regions[v] = region;
  }));
  return { sewn, regions, sash };

  /** 作り帯：绕腰的一圈、后面的文庫（一条布折成环，中间捏褶）、包住褶的结。帯身和结扣死在腰上，羽根自己垂着 */
  function addObi(): void {
    const waistRegion = () => 'waist' as const;
    const outside = 2.6 * LAYER;
    const half: [number, number] = [waist.half[0] + outside, waist.half[1] + outside];
    const around = new WaistRing(half, waist.z);
    const { girth } = around;
    // 从后中经人的右侧绕到左侧：正面看 u 向人的左侧增加
    add({
      name: 'obi', stiffness: OBI_STIFFNESS, pinned: () => true,
      place: (a, v) => around.at(a - girth, half, v),
      sides: [
        { line: [[0, obi.top], [0, obi.bottom]], seam: 'obi-end', hidden: true },
        { line: [[0, obi.bottom], [girth, obi.bottom]] },
        { line: [[girth, obi.bottom], [girth, obi.top]], seam: 'obi-end', reverse: true, hidden: true },
        { line: [[girth, obi.top], [0, obi.top]] },
      ],
    }, waistRegion);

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
    add({
      name: 'bow', cell: BOW_CELL, stiffness: OBI_STIFFNESS, pinned: bowHeld,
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
    }, (a) => bowHeld(a) ? 'waist' : 'trunk');
    // 结的截面比椭圆方：上下两道山也在里面，不会顶穿它。按弧长取点，布不被拉长
    const proud = LAYER + BOW_GAP + ridge(PINCH.share) + KNOT.gap;
    const section = new SplineCurve(Array.from({ length: 33 }, (_, k) => {
      const angle = (k / 32 - 0.5) * Math.PI, c = Math.cos(angle), t = Math.sin(angle);
      return new Vector2(Math.max(proud * Math.sqrt(c), LAYER / 2), KNOT.rise * Math.sign(t) * Math.sqrt(Math.abs(t)));
    }));
    const strip = section.getLength();
    add({
      name: 'knot', cell: BOW_CELL, stiffness: OBI_STIFFNESS, pinned: () => true,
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
    }, waistRegion);
  }
}
