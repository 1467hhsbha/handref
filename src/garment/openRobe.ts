import { MathUtils, Vector3 } from 'three';
import type { BodyShape } from '../torso/bodyShape';
import type { TorsoFrames } from '../torso/skeleton';
import { stitch, type FlatPiece, type FlatSide, type XY } from './flatCut';
import type { OpenRobeSpec } from './garments';
import type { Sewn } from './panelMesh';
import { ShoulderRidge } from './ridge';

/**
 * 大袖衫：直领对襟的单层长衫，敞开披在肩上，没有扣子和系带。前短后长，后片拖在地上。
 * 左右身各一片，前后连裁，肩上没有缝，袖子的内段也在这一片上；外段是接袖。没有省道和袖山。
 * 领襟是一整条宽直布，从左前下摆绕过后颈到右前下摆；袖口、下摆都没有缘边。
 *
 * 纸样共用一套坐标 (x, t)：x 离后中缝多远，t 离肩线多深（前正后负）。裁片图上 u 向人的左侧为正（从外面看），v = −t。
 */

/** 初始位置离人台至少这么远（米） */
const EASE = 0.009;
/** 领襟的缝线搭在肩上离正中多远（米）：比纸样的领口半宽略大，两襟敞开披着；再窄，领口多出的布在后背中间挤成一道褶 */
const NECK_SIDE = 0.125;
/** 肩山伸到离正中多远（米），盖过抬平的袖口 */
const REACH = 1.05;
/** 布从肩山翻下时的半径（米）：躯干上绕过胸背，袖子上绕过手臂 */
const TRUNK_TURN = 0.125;
const ARM_TURN = 0.055;
/** 从躯干的半径过渡到手臂的半径，按离后中的距离（米） */
const TURN_CHANGE = [0.12, 0.3] as const;
/** 前后两层往侧缝、袖底缝合拢的宽度（米） */
const CLOSING = 0.14;
/** 侧衩两边各离侧线多远（米） */
const SLIT_GAP = 0.012;
/** 领襟从后颈的立着到前襟的平贴，沿缝线多长（米） */
const BAND_TURN = 0.12;
/** 领襟对折，是双层，抗弯为单层的倍数：两层可以相对滑动时为 2，缝住后为 8。这里只在两侧缝住，取 2 */
const BAND_STIFFNESS = 2;
/**
 * 挂在后颈和颈侧的领口一窄条：离肩线多深、离后中多远以内（米）。衣服靠它不从肩上滑脱。
 * 只取领口这一条：范围伸到肩胛，背上的布就不能顺着重力滑平，褶子会从它的边角上炸开。
 */
const RESTING = { depth: 0.08, reach: 0.105 };
/** 领口在颈后能滑开多远（米） */
export const NECK_SLIP = 0.015;
/** 平裁的领口贴着后颈，肩线因此落在肩山后面多远（米）；往袖子渐渐回到肩山上 */
const SET_BACK = 0.02;
/** 离肩山多深处的布开始不随手臂走、到哪里完全不随（米） */
const CARRIED = [0.06, 0.25] as const;
/** 肩山上从离后中多远的地方开始随手臂走、到哪里完全随（米） */
const SHOULDER = [0.12, 0.2] as const;

const { lerp, smoothstep } = MathUtils;

/** 点 (x, t) 到折线多远 */
function distanceTo(line: readonly XY[], x: number, t: number): number {
  return line.slice(1).reduce((nearest, [bx, bt], k) => {
    const [ax, at] = line[k], dx = bx - ax, dt = bt - at;
    const along = MathUtils.clamp(((x - ax) * dx + (t - at) * dt) / (dx * dx + dt * dt || 1), 0, 1);
    return Math.min(nearest, Math.hypot(x - ax - along * dx, t - at - along * dt));
  }, Infinity);
}

/** 从 a 经 corner 到 b 的折线，转角在离它 radius 处开始修圆 */
function rounded(a: XY, corner: XY, b: XY, radius: number): XY[] {
  const toward = ([x, t]: XY): XY => {
    const share = radius / Math.hypot(x - corner[0], t - corner[1]);
    return [lerp(corner[0], x, share), lerp(corner[1], t, share)];
  };
  const from = toward(a), to = toward(b);
  const arc = Array.from({ length: 7 }, (_, k): XY => {
    const u = k / 6, mix = (i: 0 | 1) => (1 - u) ** 2 * from[i] + 2 * u * (1 - u) * corner[i] + u ** 2 * to[i];
    return [mix(0), mix(1)];
  });
  return [a, ...arc, b];
}

/** 折线（x 递增）在 x 处截成两段 */
function splitAt(line: readonly XY[], x: number): [XY[], XY[]] {
  const k = line.findIndex(([at]) => at > x);
  const [[ax, at], [bx, bt]] = [line[k - 1], line[k]];
  const joint: XY = [x, lerp(at, bt, (x - ax) / (bx - ax))];
  return [[...line.slice(0, k), joint], [joint, ...line.slice(k)]];
}

/** 前片上的点到后片上的同一处 */
const behind = ([x, t]: XY): XY => [x, -t];

/** 各布料顶点怎么跟着人台：搭在肩上不滑走；数字为随手臂走的比例，其余随躯干 */
export type OpenRobeRegion = 'resting' | number;

export function draftOpenRobe(spec: OpenRobeSpec, body: BodyShape, frames: TorsoFrames): { sewn: Sewn; regions: OpenRobeRegion[] } {
  const { length, neck, side, sleeve, slit, band } = spec;
  const ridge = new ShoulderRidge(body, frames, { neckSide: NECK_SIDE, from: neck.width, reach: REACH, ease: EASE });

  /** 袖底缝：从袖根沿身侧斜着落下，转过一个小圆角，再平着到袖口 */
  const underarm = rounded([side.waist, sleeve.root], [sleeve.corner, sleeve.deepest], [sleeve.span, sleeve.opening], sleeve.round);
  const [bodyUnder, sleeveUnder] = splitAt(underarm, sleeve.join);
  /** 侧缝离后中的距离；前片下摆以下，后片等宽 */
  const sideAt = (depth: number) => lerp(side.waist, side.hem, Math.min((depth - sleeve.root) / (length.front - sleeve.root), 1));
  const slitTop = length.front - slit;
  /** 前后两层合拢的线：侧缝、侧衩，接着袖底缝 */
  const closed: readonly XY[] = [[side.hem, length.back], [side.hem, length.front], ...underarm];

  const clear = (p: Vector3): Vector3 => {
    const h = 1e-3, normal = new Vector3();
    for (let k = 0; k < 10; k++) {
      const gap = EASE - body.distance(p.x, p.y, p.z);
      if (gap < 1e-4) break;
      normal.set(
        body.distance(p.x + h, p.y, p.z) - body.distance(p.x - h, p.y, p.z),
        body.distance(p.x, p.y + h, p.z) - body.distance(p.x, p.y - h, p.z),
        body.distance(p.x, p.y, p.z + h) - body.distance(p.x, p.y, p.z - h),
      ).normalize();
      p.addScaledVector(normal, gap);
    }
    return p;
  };

  /** 左半身上一点抬平双臂穿着时的位置：从肩山翻下，前后两层各自垂直落下，到侧缝、袖底缝合拢 */
  const hang = (x: number, t: number): Vector3 => {
    const back = SET_BACK * (1 - smoothstep(x, ...TURN_CHANGE));
    const depth = Math.abs(t - back), face = Math.sign(t - back) || 1;
    const p = x >= neck.width ? ridge.at(x) : ridge.start.clone();
    if (x < neck.width) p.x *= x / neck.width;
    const open = Math.sqrt(1 - (1 - Math.min(distanceTo(closed, x, depth) / CLOSING, 1)) ** 2);
    const radius = lerp(TRUNK_TURN, ARM_TURN, smoothstep(x, ...TURN_CHANGE));
    const turn = Math.min(depth / radius, Math.PI / 2);
    p.y -= radius * (1 - Math.cos(turn)) + depth - turn * radius;
    const apart = SLIT_GAP * smoothstep(depth, slitTop, slitTop + 0.05);
    p.z += face * Math.max(radius * Math.sin(turn) * open, apart);
    // 后片比肩高还长，多出来的一段往后铺在地上
    if (p.y < EASE) {
      p.z += face * (EASE - p.y);
      p.y = EASE;
    }
    return p;
  };
  const wear = (half: 1 | -1, x: number, t: number): Vector3 => {
    const p = hang(x, t);
    p.x *= half;
    return clear(p);
  };

  /** 领圈后半：从后中到颈侧的抛物线。弯得平缓，按网格取成折线后仍与领襟的直条等长 */
  const nape = Array.from({ length: 9 }, (_, k): XY => [neck.width * (k / 8), -neck.drop * (1 - (k / 8) ** 2)]);
  const napeLength = nape.slice(1).reduce((sum, [x, t], k) => sum + Math.hypot(x - nape[k][0], t - nape[k][1]), 0);

  /** 前襟的缝线从颈侧往下略往外斜，到下摆 */
  const frontHem: XY = [neck.hem, length.front];
  const frontLength = Math.hypot(neck.hem - neck.width, length.front);

  const pieces: FlatPiece[] = [];
  const regionOf: ((u: number, v: number) => OpenRobeRegion)[] = [];
  const add = (piece: FlatPiece, region: (u: number, v: number) => OpenRobeRegion) => {
    pieces.push(piece);
    regionOf.push(region);
  };
  /** (x, t) 的边 → 裁片图上的边；右片镜像后轮廓反向走 */
  const lay = (half: 1 | -1, sides: FlatSide[]): FlatSide[] => {
    const flat = sides.map(({ line, ...rest }) => ({ ...rest, line: line.map(([x, t]): XY => [half * x, -t]) }));
    // 右片镜像后，轮廓反过来走才仍是逆时针
    return half > 0 ? flat : [...flat].reverse().map(({ line, reverse, ...rest }) => ({ ...rest, line: [...line].reverse(), reverse: !reverse }));
  };
  const follow = (x: number, t: number): OpenRobeRegion => {
    const depth = Math.abs(t);
    if (x < RESTING.reach && depth < RESTING.depth) return 'resting';
    return (1 - smoothstep(depth, ...CARRIED)) * smoothstep(x, ...SHOULDER);
  };

  for (const [s, half] of [['L', 1], ['R', -1]] as const) {
    const place = (u: number, v: number) => wear(half, half * u, -v);
    const region = (u: number, v: number) => follow(half * u, -v);
    const armpit = bodyUnder[0], join = sleeveUnder[0], cuff = sleeveUnder[sleeveUnder.length - 1];
    const slitEnd: XY = [sideAt(slitTop), slitTop];
    add({
      name: `body-${s}`, place,
      sides: lay(half, [
        { line: [[0, -length.back], nape[0]], seam: 'center-back' },
        { line: nape, seam: `neck-back-${s}` },
        { line: [[neck.width, 0], frontHem], seam: `front-edge-${s}` },
        { line: [frontHem, [side.hem, length.front]] },
        { line: [[side.hem, length.front], slitEnd] },
        { line: [slitEnd, armpit], seam: `side-${s}` },
        { line: bodyUnder, seam: `under-body-${s}` },
        { line: [join, behind(join)], seam: `join-${s}` },
        { line: bodyUnder.map(behind).reverse(), seam: `under-body-${s}`, reverse: true },
        { line: [behind(armpit), behind(slitEnd)], seam: `side-${s}`, reverse: true },
        { line: [behind(slitEnd), [side.hem, -length.front]] },
        { line: [[side.hem, -length.front], [side.hem, -length.back]] },
        { line: [[side.hem, -length.back], [0, -length.back]] },
      ]),
    }, region);
    add({
      name: `sleeve-${s}`, place,
      sides: lay(half, [
        { line: [behind(join), join], seam: `join-${s}`, reverse: true },
        { line: sleeveUnder, seam: `under-sleeve-${s}` },
        { line: [cuff, behind(cuff)] },
        { line: sleeveUnder.map(behind).reverse(), seam: `under-sleeve-${s}`, reverse: true },
      ]),
    }, region);
  }

  // 领襟：一条直布，从左前下摆绕过后颈到右前下摆；u 沿缝线，v 向前中
  const middle = frontLength + napeLength;
  /** 离后中 d 处的缝线 */
  const onEdge = (d: number): XY => {
    if (d >= napeLength) {
      const down = (d - napeLength) / frontLength;
      return [lerp(neck.width, neck.hem, down), down * length.front];
    }
    const at = (d / napeLength) * (nape.length - 1), k = Math.min(Math.floor(at), nape.length - 2);
    return [lerp(nape[k][0], nape[k + 1][0], at - k), lerp(nape[k][1], nape[k + 1][1], at - k)];
  };
  add({
    name: 'band', stiffness: BAND_STIFFNESS,
    place: (u, v) => {
      const half = u < middle ? 1 : -1, d = Math.abs(u - middle);
      const [x, t] = onEdge(d);
      const seam = wear(half, x, t);
      const lying = smoothstep(d, napeLength, napeLength + BAND_TURN);
      const up = new Vector3(-half * 0.3 * (x / neck.width), 0.95, -0.2 * (1 - x / neck.width)).normalize();
      return clear(seam.addScaledVector(up.lerp(new Vector3(-half, 0, 0), lying).normalize(), v));
    },
    sides: [
      { line: [[0, 0], [frontLength, 0]], seam: 'front-edge-L', reverse: true },
      { line: [[frontLength, 0], [middle, 0]], seam: 'neck-back-L', reverse: true },
      { line: [[middle, 0], [middle + napeLength, 0]], seam: 'neck-back-R' },
      { line: [[middle + napeLength, 0], [2 * middle, 0]], seam: 'front-edge-R' },
      { line: [[2 * middle, 0], [2 * middle, band]] },
      { line: [[2 * middle, band], [0, band]] },
      { line: [[0, band], [0, 0]] },
    ],
  }, (u) => follow(...onEdge(Math.abs(u - middle))));

  const sewn = stitch(pieces, spec.cell);
  const regions = new Array<OpenRobeRegion>(sewn.points.length).fill(0);
  sewn.panels.forEach(({ vertices, uv }, i) => vertices.forEach((v, k) => {
    if (regions[v] === 0) regions[v] = regionOf[i](uv[2 * k], uv[2 * k + 1]);
  }));
  return { sewn, regions };
}
