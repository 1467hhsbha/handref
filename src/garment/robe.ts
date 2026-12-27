import { MathUtils, Vector3 } from 'three';
import type { BodyShape } from '../torso/bodyShape';
import type { TorsoFrames } from '../torso/skeleton';
import { stitch, type FlatPiece, type FlatSide, type XY } from './flatCut';
import type { RobeSpec } from './garments';
import { INSET, Kitsuke, LAYER } from './kitsuke';
import { draftObi } from './obi';
import type { Sewn } from './panelMesh';
import { ShoulderRidge } from './ridge';

/**
 * 全长的单层浴衣：身頃左右各一（前后连裁，肩上没有缝）、衽、袖、一条衿，另加作り帯（obi.ts）。
 * 全部是直线裁剪的平片，没有省道、袖窿弧线和袖山；身丈与身高相当，多出的长度在腰上折成おはしょり（kitsuke.ts）。
 *
 * 身头、衽、衿的纸样共用一套坐标 (x, t)：x 离背缝多远，t 离肩山多深（前正后负）。
 * 裁片图上 u 向人的左侧为正（从外面看），v = −t，所以翻过肩山到后背仍是同一片连续的布。
 */

/** 初始位置离人台至少这么远（米） */
const EASE = 0.009;
/** 帯下面最里层的布离人台至少这么远（米）：再松，胯会把几层布顶到帯的外面去 */
const SKIRT_EASE = 0.006;
/** 帯的上下沿以内这么宽（米）不压住布，布从帯里出来时能鼓起。再宽，叉腰时手臂会把这一截挤得翻过带沿 */
const OBI_MARGIN = 0.006;
/** 衿的抗弯倍数：两层布夹衿芯，与衬衫领座同一取值 */
const COLLAR_STIFFNESS = 6;
/** 身八つ口两边各离脇线多远（米） */
const SLIT = 0.008;
/** 剣先离衿肩明き的水平距离（米） */
const TIP_INSET = 0.02;
/** 外层从剣先往上这么远（米）开始离开里层 */
const UNDER_BLEND = 0.06;
/** 衣纹：衿的后中离开颈后多远（米），约一拳的厚度；那里的高度 */
const NAPE = { gap: 0.055, y: 1.425 };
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
const smooth = (t: number, from = 0, to = 1) => MathUtils.smoothstep(t, from, to);
const lerp = MathUtils.lerp;

/** 各布料顶点跟着哪里走：贴着躯干；帯和它压住的布；从帯下自己垂着；数字为搭在手臂上的一截随手臂走的比例，其余随躯干 */
export type Region = 'trunk' | 'obi' | 'hanging' | number;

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
  const kitsuke = new Kitsuke(spec);
  const { attach, drop, round } = sleeve;
  /** 脇止まり离肩山的距离：以下前后身头缝在一起，以上开着（身八つ口） */
  const gapEnd = attach + cut.gap;

  /** 补正过的人台：腰上垫成圆筒，帯的上沿以上渐渐收回身体里 */
  const padded = (x: number, y: number, z: number): number => {
    const taper = 1 - 0.4 * smooth(y, obi.top, obi.top + PAD_TAPER);
    const [a, b] = kitsuke.section(y).map((r) => r * taper - EASE);
    const r = Math.hypot(x, z - waist.z), k = Math.hypot(x / a, (z - waist.z) / b);
    return Math.min(body.distance(x, y, z), k > 0 ? r * (1 - 1 / k) : -b);
  };
  const bare = (x: number, y: number, z: number) => body.distance(x, y, z);
  /**
   * 把点移到离人台 gap 以外，不特别说明时算上补正。hug 为 1 时连外面的点也拉到 gap 上：前身左右两片从各自的肩往对侧的腰走，
   * 不贴到同一个面上就会互相穿过
   */
  const clear = (p: Vector3, gap: number, hug = 0, distance = padded): Vector3 => {
    const h = 1e-3, normal = new Vector3();
    for (let k = 0; k < 10; k++) {
      const d = distance(p.x, p.y, p.z);
      const move = d < gap ? gap - d : (gap - d) * hug;
      if (Math.abs(move) < 1e-4) break;
      normal.set(
        distance(p.x + h, p.y, p.z) - distance(p.x - h, p.y, p.z),
        distance(p.x, p.y + h, p.z) - distance(p.x, p.y - h, p.z),
        distance(p.x, p.y, p.z + h) - distance(p.x, p.y, p.z - h),
      ).normalize();
      p.addScaledVector(normal, move);
    }
    return p;
  };

  const ridge = new ShoulderRidge(body, frames, { neckSide: NECK_SIDE, from: cut.neck, reach: 0.8, ease: EASE });
  const neckBack = (() => {
    const p = new Vector3(0, NAPE.y, -0.3);
    for (let k = 0; k < 60; k++) p.z += body.distance(p.x, p.y, p.z);
    return p.z - NAPE.gap;
  })();

  const obiAbove = obi.top - waist.height;

  /** 身头、衽、衿上的一点单独贴着人台时的位置；half：1 为左片（外），−1 为右片（里） */
  const wearAlone = (half: 1 | -1, x: number, t: number): Vector3 => {
    const front = t > 0;
    const depth = Math.abs(t);
    const top = kitsuke.waistDepth(Math.min(x, cut.back), front) - obiAbove;
    // 前片从脇缝继续往前裹
    // 袖付比脇宽出的一点布在腋下，跟着脇走
    // 脇止まり以上前后两片不缝，边与边隔开
    const slit = SLIT * smooth(gapEnd - depth, 0, 2 * SLIT) * smooth(x, cut.back / 2, cut.back);
    const around = kitsuke.around(Math.min(x, cut.back), front) + (front ? slit : -slit);
    if (depth >= top) {
      const { y, run } = kitsuke.fold(half, Math.min(x, cut.back), front, depth);
      const lift = kitsuke.lift(half, around, run, y), p = kitsuke.at(half, around, y, lift);
      return y < obi.bottom ? clear(p, SKIRT_EASE + INSET + lift, 0, bare) : p;
    }
    const lift = kitsuke.lift(half, around, 'outer');
    const onWaist = kitsuke.at(half, around, obi.top, lift);
    let from: Vector3, start = 0;
    if (x >= cut.neck) from = ridge.at(x);
    else if (front) from = new Vector3(ridge.start.x * x / cut.neck, ridge.start.y, lerp(ridge.start.z, 0.02, smooth(cut.neck - x, 0, TIP_INSET)));
    else {
      // 衿肩明き：从颈侧绕到离开颈后的后中
      const angle = (x / cut.neck) * Math.PI / 2;
      from = new Vector3(ridge.start.x * Math.sin(angle), lerp(NAPE.y, ridge.start.y, Math.sin(angle)), lerp(ridge.start.z, neckBack, Math.cos(angle)));
      start = cut.setBack * Math.cos(angle);
    }
    from.x *= half;
    const w = Math.max(depth - start, 0) / (top - start);
    // 靠肩的布先顺着手臂垂下，再往腰里收，袖子因此离帯有一段距离
    const outboard = smooth(x, cut.neck, cut.shoulder);
    const across = lerp(from.x, onWaist.x, w ** (1 + 1.4 * outboard));
    const p = from.lerp(onWaist, w).setX(across);
    // 从肩上翻下来先鼓出去，到帯的上沿之前贴回来，免得从带沿上穿出去
    p.z += (front ? 1 : -1) * ARM * Math.sqrt(Math.sin(Math.PI * Math.min(w, 1))) * smooth(1 - w, 0, 0.3);
    // 腋下前面的布从手臂搭到腰，不往腋窝里贴
    return clear(p, EASE + lift, front ? smooth(t, 0.06, 0.18) * (1 - smooth(Math.abs(p.x), 0.1, 0.15)) : 0);
  };

  // 纸样上的几条线
  const goreLine = (t: number) => {
    const tip = cut.neck - TIP_INSET;
    return tip - (tip - (cut.back - cut.front)) * (t - cut.gore.tip) / (cut.length - cut.gore.tip);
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
    const free = kitsuke.waistDepth(Math.min(x, cut.back), true) - obiAbove - t;
    if (half < 0 || t < cut.gore.tip - UNDER_BLEND || free < 0) return p;
    const outer = inner.outside(p.clone(), LAYER * smooth(t, cut.gore.tip - UNDER_BLEND, cut.gore.tip));
    return p.lerp(outer, smooth(free, 0, UNDER_BLEND));
  };

  /** 袖子：绕过手臂垂下的平口袋，前后两层往下收到袖下缝。face：1 为前，−1 为后 */
  const hang = (half: 1 | -1, face: number, x: number, depth: number): Vector3 => {
    const p = ridge.at(x);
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

  const pieces: FlatPiece[] = [];
  /** 身头、衽、衿上的一点在帯的上面、里面还是下面 */
  const beside = (half: 1 | -1, x: number, t: number): Exclude<Region, number> => {
    const inside = Math.min(x, cut.back), front = t > 0, depth = Math.abs(t);
    if (depth <= kitsuke.waistDepth(inside, front) - obiAbove + OBI_MARGIN) return 'trunk';
    return kitsuke.fold(half, inside, front, depth).y > obi.bottom + OBI_MARGIN ? 'obi' : 'hanging';
  };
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
    const region = (u: number, v: number): Region => {
      const where = beside(half, half * u, -v);
      if (where !== 'trunk') return where;
      return half * u > SHOULDER[0] && Math.abs(v) < CARRIED[1] ? onArm(v) * smooth(half * u, ...SHOULDER) : 'trunk';
    };
    const pinned = (u: number, v: number) => region(u, v) === 'obi';
    const tip: XY = [goreLine(cut.gore.tip), cut.gore.tip], goreHem: XY = [goreLine(cut.length), cut.length];
    const collarEnd: XY = [collarLine(cut.gore.depth), cut.gore.depth], corner: XY = [goreHem[0] - cut.gore.hem, cut.length];
    const nape: XY = [0, -cut.setBack], side: XY = [cut.neck, -cut.setBack];
    add({
      name: `body-${s}`, place, pinned,
      sides: lay(half, [
        { line: [[0, -cut.length], nape], seam: 'center-back' },
        { line: [nape, side], seam: `neck-back-${s}` },
        { line: [side, tip], seam: `neck-front-${s}` },
        { line: [tip, goreHem], seam: `gore-${s}` },
        { line: [goreHem, [cut.back, cut.length]] },
        { line: [[cut.back, cut.length], [cut.back, gapEnd]], seam: `side-${s}` },
        { line: [[cut.back, gapEnd], [cut.back, gapTied], [cut.shoulder, attach]] },
        { line: [[cut.shoulder, attach], [cut.shoulder, 0]], seam: `attach-front-${s}` },
        { line: [[cut.shoulder, 0], [cut.shoulder, -attach]], seam: `attach-back-${s}` },
        { line: [[cut.shoulder, -attach], [cut.back, -gapTied], [cut.back, -gapEnd]] },
        { line: [[cut.back, -gapEnd], [cut.back, -cut.length]], seam: `side-${s}`, reverse: true },
        { line: [[cut.back, -cut.length], [0, -cut.length]] },
      ]),
    }, region);
    add({
      name: `gore-${s}`, place, pinned,
      sides: lay(half, [
        { line: [tip, collarEnd], seam: `neck-gore-${s}` },
        // 衿先以下没有衿，是衽自己的边（衿下）
        { line: [collarEnd, corner] },
        { line: [corner, goreHem] },
        { line: [goreHem, tip], seam: `gore-${s}`, reverse: true },
      ]),
    }, region);
    neckline[s] = [cut.neck, Math.hypot(side[0] - tip[0], side[1] - tip[1]), Math.hypot(tip[0] - collarEnd[0], tip[1] - collarEnd[1])];

    // 袖下缝：袖下、丸み、袖口下连成一条，前后两层对称
    const curve = Array.from({ length: 9 }, (_, k): XY => {
      const angle = (k / 8) * Math.PI / 2;
      return [cuffX - round * (1 - Math.sin(angle)), drop - round * (1 - Math.cos(angle))];
    });
    const under = (face: 1 | -1): XY[] => [[cut.shoulder, face * drop], ...curve.map(([x, t]): XY => [x, face * t]), [cuffX, face * sleeve.opening]];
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
  const collarRegion = (u: number, v: number) => {
    const half = u < middle ? 1 : -1;
    const { x, t } = onNeckline(half, Math.abs(u - middle));
    return t <= 0 ? 'trunk' : beside(half, x - v, t);
  };
  const end = middle + lengthOf('R');
  const names = ['neck-back', 'neck-front', 'neck-gore'];
  let u = 0;
  const bottom = [
    ...[2, 1, 0].map((k) => ({ s: 'L', k, reverse: true })),
    ...[0, 1, 2].map((k) => ({ s: 'R', k, reverse: false })),
  ].map(({ s, k, reverse }): FlatSide => ({ line: [[u, 0], [(u += neckline[s][k]), 0]], seam: `${names[k]}-${s}`, reverse }));
  add({
    name: 'collar', place: wearCollar, pinned: (a, b) => collarRegion(a, b) === 'obi', stiffness: COLLAR_STIFFNESS,
    sides: [...bottom, { line: [[end, 0], [end, collar]] }, { line: [[end, collar], [0, collar]] }, { line: [[0, collar], [0, 0]] }],
  }, collarRegion);

  /** 从这一片起是作り帯 */
  const sash = pieces.length;
  for (const piece of draftObi(spec, kitsuke)) add(piece, (u, v) => piece.pinned!(u, v) ? 'obi' : 'trunk');
  const sewn = stitch(pieces, spec.cell);
  const regions = new Array<Region>(sewn.points.length).fill('trunk');
  sewn.panels.forEach(({ vertices, uv }, i) => vertices.forEach((v, k) => {
    const region = regionOf[i](uv[2 * k], uv[2 * k + 1]);
    if (regions[v] === 'trunk') regions[v] = region;
  }));
  return { sewn, regions, sash };
}
